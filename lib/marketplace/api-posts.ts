import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/db/prisma';
import type { ApiOutcome } from '@/lib/api';
import { API_POSTS_PER_DAY, DEFAULT_PRICE_MODES, LISTING_TYPES } from '@/lib/constants';
import { fromShopDateTime, startOfShopDay, toShopDateTime } from '@/lib/event-date';
import { getEnabledLocales, getShopLocale } from '@/lib/i18n-server';
import { runAsListingActor } from '@/lib/listing-log';
import { listingContactsSchema, sellerNameSchema } from '@/lib/validators';
import { HOUSE_SELLER, productUrl } from './config';
import { deleteListingFiles, uploadImage } from './media';
import { publishByAdmin, takeDown } from './publish';

const SHOP_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const API_PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_PHOTOS = 12;
export const MAX_API_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_PHOTO_REDIRECTS = 3;

const textSchema = z.object({
  title: z.string().trim().min(2).max(120),
  short: z.string().trim().max(40).optional().describe('Short name for small cards, up to 40 characters'),
  description: z.string().trim().min(1).max(3000),
});

/** What a post made through the API or the MCP server takes (#807). Plain fields, so the MCP tool shows them as they are. */
export const apiPostShape = {
  type: z.enum(LISTING_TYPES).describe('PRODUCT (for sale), WANTED (looking for), SERVICE or EVENT'),
  texts: z.record(z.string(), textSchema).describe('Title and description per shop language, e.g. { "es": {…}, "en": {…} }; every shop language is needed'),
  photos: z
    .array(z.string().url().startsWith('https://'))
    .min(1)
    .max(MAX_PHOTOS)
    .describe('1 to 12 https links to photos (3:4 looks best); a local file goes up first with POST /api/v1/photos'),
  price: z.number().min(0).max(999999).optional().describe('In euros; an event without a price is free'),
  startsAt: z.string().regex(SHOP_DATE_TIME).optional().describe('Events only, and needed for them: island time, e.g. "2026-12-20T18:00"'),
  address: z.string().trim().max(200).optional().describe('Events only: where it is'),
  sellerName: z.string().trim().max(30).optional().describe('The name shown as "Ofrecido por …"'),
  contacts: z.object({ email: z.string().max(200), web: z.string().max(200), instagram: z.string().max(200) }).partial().optional(),
};
const apiPostSchema = z.object(apiPostShape);
const apiStatusSchema = z.object({ status: z.enum(['SOLD', 'HIDDEN']) });

const POST_SELECT = {
  id: true,
  status: true,
  type: true,
  title: true,
  startsAt: true,
  price: true,
  images: true,
  expiresAt: true,
  product: { select: { slug: true } },
} satisfies Prisma.SubmissionSelect;

type PostRow = Prisma.SubmissionGetPayload<{ select: typeof POST_SELECT }>;

const toApiPost = (row: PostRow) => ({
  id: row.id,
  status: row.status,
  type: row.type,
  title: row.title,
  startsAt: row.startsAt?.toISOString() ?? null,
  price: row.price?.toString() ?? null,
  photos: row.images,
  slug: row.product?.slug ?? null,
  url: row.product ? productUrl(row.product.slug) : null,
  expiresAt: row.expiresAt?.toISOString() ?? null,
});

export type ApiPost = ReturnType<typeof toApiPost>;

const invalid = (message: string) => ({ success: false, message, code: 'invalid' }) as const;
const failed = (message: string) => ({ success: false, message, code: 'failed' }) as const;
const limitReached = { success: false, message: `The limit of ${API_POSTS_PER_DAY} API posts a day is reached; it starts again at midnight, island time`, code: 'limit' } as const;
const notFound = { success: false, message: 'No such post made through the API', code: 'not-found' } as const;
const issuesOf = (error: z.ZodError) => error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ');

// Only posts the API made itself: partners' drafts and admin posts without a number are under the house seller too.
const apiWhere = { seller: { waId: HOUSE_SELLER }, source: { not: null } } satisfies Prisma.SubmissionWhereInput;

/** What the API made today, hidden and sold posts included. */
const countPostsToday = () => prisma.submission.count({ where: { source: { not: null }, createdAt: { gte: startOfShopDay() } } });

/** A photo the caller sent that can't be used: their mistake, told back to them. */
export class PhotoError extends Error {}

class LimitError extends Error {}

/** A photo to use: already in the shop's storage, or just downloaded. */
interface LinkedPhoto {
  url: string;
  file?: { data: Buffer; mimeType: string };
}

/** Stores a photo in the shop's UploadThing, like an upload in the admin, and returns its link. */
export async function storeApiPhoto(data: Buffer, mimeType: string) {
  if (!API_PHOTO_TYPES.includes(mimeType)) throw new PhotoError('not a JPEG, PNG or WebP photo');
  if (data.length === 0 || data.length > MAX_API_PHOTO_BYTES) throw new PhotoError('empty or over 10 MB');
  return uploadImage(data, 'api-post', mimeType);
}

const isStoredFile = (url: string) => {
  const { hostname } = new URL(url);
  return hostname === 'utfs.io' || hostname.endsWith('.ufs.sh');
};

// Redirects are followed by hand, so none of them can lead off https.
async function fetchPhoto(url: string) {
  let link = url;
  for (let hop = 0; hop <= MAX_PHOTO_REDIRECTS; hop++) {
    const response = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!location) return response;
    link = new URL(location, link).toString();
    if (!link.startsWith('https://')) break;
  }
  throw new PhotoError('could not be downloaded');
}

/** Reads the photo, stopping at the limit: not every site says beforehand how big a file is. */
async function readPhoto(response: Response) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Node's streams can be looped over; TypeScript's browser types don't know.
  for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_API_PHOTO_BYTES) throw new PhotoError('is over 10 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function downloadPhoto(url: string): Promise<LinkedPhoto> {
  if (isStoredFile(url)) return { url };
  try {
    const response = await fetchPhoto(url);
    if (!response.ok) throw new PhotoError('could not be downloaded');
    const mimeType = response.headers.get('content-type')?.split(';')[0].trim() ?? '';
    if (!API_PHOTO_TYPES.includes(mimeType)) throw new PhotoError('is not a JPEG, PNG or WebP photo');
    const data = await readPhoto(response);
    if (data.length === 0) throw new PhotoError('is empty');
    return { url, file: { data, mimeType } };
  } catch (error) {
    throw new PhotoError(`photos: ${url} ${error instanceof PhotoError ? error.message : 'could not be downloaded'}`);
  }
}

/** The photos in the shop's storage, in their order; `uploaded` collects the new files, to clean up if the post fails. */
async function storeLinkedPhotos(urls: string[], uploaded: string[]) {
  // All downloaded before the first upload: a bad link then leaves nothing behind.
  const photos = await Promise.all(urls.map(downloadPhoto));
  const results = await Promise.allSettled(
    photos.map(async ({ url, file }) => {
      if (!file) return url;
      const stored = await storeApiPhoto(file.data, file.mimeType);
      uploaded.push(stored);
      return stored;
    })
  );
  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

/** Reads run the same way for REST and MCP: a database hiccup answers as a plain failure, never its own text. */
async function safely<T>(what: string, work: () => Promise<ApiOutcome<T>>): Promise<ApiOutcome<T>> {
  try {
    return await work();
  } catch (error) {
    console.error(`[api] ${what} failed`, error);
    return failed(`The ${what} failed`);
  }
}

/** A half-made post would wait in review for ever; one that went online stays, with its photos. */
async function removeHalfMade(submissionId: string | null, uploaded: string[]) {
  if (submissionId) await prisma.submission.deleteMany({ where: { id: submissionId, productId: null } });
  await deleteListingFiles(uploaded);
}

/** A new post of Baifo itself, online at once (#807): the texts as given in every shop language, no AI. */
export async function createApiPost(raw: unknown, caller: string): Promise<ApiOutcome<ApiPost>> {
  const parsed = apiPostSchema.safeParse(raw);
  if (!parsed.success) return invalid(issuesOf(parsed.error));
  const input = parsed.data;
  const locales = getEnabledLocales();
  const missing = locales.filter((locale) => !input.texts[locale]);
  if (missing.length > 0) return invalid(`texts: missing ${missing.join(', ')}`);
  const isEvent = input.type === 'EVENT';
  if (!isEvent && (input.startsAt || input.address)) return invalid('startsAt and address: only for an EVENT');
  const startsAt = isEvent && input.startsAt ? fromShopDateTime(input.startsAt) : null;
  if (isEvent && !startsAt) return invalid('startsAt: an event needs its start, e.g. "2026-12-20T18:00"');
  // 31 February would otherwise quietly become 3 March.
  if (startsAt && toShopDateTime(startsAt) !== input.startsAt) return invalid('startsAt: no such date or time');
  if (startsAt && startsAt < startOfShopDay()) return invalid("startsAt: that day is over");
  const sellerName = sellerNameSchema.safeParse(input.sellerName ?? '');
  if (!sellerName.success) return invalid('sellerName: a name only, no links or phone numbers');
  const contacts = listingContactsSchema.safeParse({ email: '', web: '', instagram: '', ...input.contacts });
  if (!contacts.success) return invalid(`contacts: ${issuesOf(contacts.error)}`);

  return runAsListingActor({ type: 'system', name: caller }, async () => {
    const uploaded: string[] = [];
    let submissionId: string | null = null;
    try {
      if ((await countPostsToday()) >= API_POSTS_PER_DAY) throw new LimitError();
      const photos = await storeLinkedPhotos(input.photos, uploaded);
      const texts = Object.fromEntries(locales.map((locale) => [locale, input.texts[locale]]));
      const shopText = texts[getShopLocale()];
      const translations = Object.fromEntries(Object.entries(texts).map(([locale, text]) => [locale, { title: text.title, description: text.description, short: text.short }]));
      // An event always shows a price, 0 being free; anything else shows none for 0 or none given, as in the admin.
      const price = isEvent ? (input.price ?? 0) : input.price || undefined;
      const seller = await prisma.seller.upsert({ where: { waId: HOUSE_SELLER }, update: {}, create: { waId: HOUSE_SELLER } });
      const submission = await prisma.submission.create({
        data: {
          sellerId: seller.id,
          status: 'IN_REVIEW',
          createdByAdmin: true,
          source: caller,
          usesAi: false,
          textMode: 'original',
          type: input.type,
          title: shopText.title,
          originalTitle: shopText.title,
          shortTitle: shopText.short || null,
          description: shopText.description,
          rawText: shopText.description,
          translations,
          textVersions: { original: translations },
          rawImages: photos,
          images: photos,
          aiImages: photos.map(() => ''),
          price: price ?? null,
          priceMode: price === undefined ? 'NONE' : DEFAULT_PRICE_MODES[input.type],
          startsAt,
          address: (isEvent && input.address) || null,
          sellerName: sellerName.data,
          contactEmail: contacts.data.email,
          contactWeb: contacts.data.web,
          contactInstagram: contacts.data.instagram,
        },
      });
      submissionId = submission.id;
      // Counted again with this one in it: many calls at the same moment all pass the first check.
      if ((await countPostsToday()) > API_POSTS_PER_DAY) throw new LimitError();
      const product = await publishByAdmin(submission.id, 'normal');
      if (!product) throw new Error('not published');
      revalidatePath('/', 'layout');
      // It is online now: a failed re-read must not answer "failed", or the app would try again and post it twice.
      const row = await prisma.submission
        .findUniqueOrThrow({ where: { id: submission.id }, select: POST_SELECT })
        .catch(() => ({ ...submission, status: 'LIVE' as const, expiresAt: product.expiresAt, product }));
      return { success: true, message: 'Online', data: toApiPost(row) } as const;
    } catch (error) {
      await removeHalfMade(submissionId, uploaded).catch((cleanupError) => console.error('[api] post not cleaned up', cleanupError));
      if (error instanceof LimitError) return limitReached;
      if (error instanceof PhotoError) return invalid(error.message);
      console.error('[api] post not created', error);
      return failed('The post could not be made');
    }
  });
}

/** The posts the API made that are online, newest first; one type if given. */
export async function listApiPosts(rawType?: unknown): Promise<ApiOutcome<ApiPost[]>> {
  const type = z.enum(LISTING_TYPES).optional().safeParse(rawType ?? undefined);
  if (!type.success) return invalid(`type: one of ${LISTING_TYPES.join(', ')}`);
  return safely('list', async () => {
    const rows = await prisma.submission.findMany({
      where: { ...apiWhere, status: 'LIVE', ...(type.data && { type: type.data }) },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: POST_SELECT,
    });
    return { success: true, message: `${rows.length} posts`, data: rows.map(toApiPost) };
  });
}

/** A post the API made, by its id or its link's slug. */
export async function getApiPost(idOrSlug: string): Promise<ApiOutcome<ApiPost>> {
  const where = UUID.test(idOrSlug) ? { id: idOrSlug } : { product: { slug: idOrSlug } };
  return safely('lookup', async () => {
    const row = await prisma.submission.findFirst({ where: { ...apiWhere, ...where }, select: POST_SELECT });
    return row ? { success: true, message: 'Found', data: toApiPost(row) } : notFound;
  });
}

/** Takes an online post the API made down as sold or hidden; an admin can put it back online. */
export async function setApiPostStatus(id: string, raw: unknown, caller: string): Promise<ApiOutcome<ApiPost>> {
  const parsed = apiStatusSchema.safeParse(raw);
  if (!parsed.success) return invalid('status: SOLD or HIDDEN');
  if (!UUID.test(id)) return notFound;
  return safely('status change', async () => {
    const live = await prisma.submission.findFirst({ where: { ...apiWhere, id, status: 'LIVE' }, select: { id: true } });
    if (!live) return notFound;
    await runAsListingActor({ type: 'system', name: caller }, () => takeDown(id, parsed.data.status));
    return getApiPost(id);
  });
}
