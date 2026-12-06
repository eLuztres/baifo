import { revalidatePath } from 'next/cache';
import { prisma } from '@/db/prisma';
import { startOfShopDay } from '@/lib/event-date';
import { getShopLocale } from '@/lib/i18n-server';
import type { DailySeaInput } from '@/lib/validators';
import { mediaUrl } from '@/lib/video';
import { DAILY_SEA_SELECTION, HOUSE_SELLER } from './config';
import { deleteListingFiles } from './media';
import { publishByAdmin } from './publish';

type DailySeaOutcome = { status: 'published'; slug: string; deleted: number } | { status: 'exists' | 'no-selection' | 'failed' };

/** The sea posts the nightly job made: house listings in their selección. Nothing else is ever touched. */
async function findDailySeaListings() {
  const selection = await prisma.mercadillo.findUnique({ where: { slug: DAILY_SEA_SELECTION }, select: { id: true, isApart: true } });
  // Only a "Solo aquí" selección: its listings never end by themselves, and the job replaces them.
  if (!selection?.isApart) return null;
  const listings = await prisma.submission.findMany({
    where: { createdByAdmin: true, seller: { waId: HOUSE_SELLER }, mercadillos: { some: { id: selection.id } } },
    select: { id: true, productId: true, createdAt: true, rawImages: true, images: true, aiImages: true },
  });
  return { selectionId: selection.id, listings };
}

type DailySeaListing = { productId: string | null; createdAt: Date };
const isTodaysPost = (listing: DailySeaListing, now: Date) => Boolean(listing.productId) && listing.createdAt >= startOfShopDay(now);

/** Whether today's sea post is already online, so the job doesn't make it twice. */
export async function hasTodaysDailySea(now = new Date()) {
  const found = await findDailySeaListings();
  return Boolean(found?.listings.some((listing) => isTodaysPost(listing, now)));
}

/** Today's sea post goes online in its selección, then the earlier ones are deleted for good, files included. */
export async function publishDailySea({ texts, media }: DailySeaInput, now = new Date()): Promise<DailySeaOutcome> {
  const found = await findDailySeaListings();
  if (!found) return { status: 'no-selection' };
  if (found.listings.some((listing) => isTodaysPost(listing, now))) return { status: 'exists' };
  const shopText = texts[getShopLocale()];
  if (!shopText) return { status: 'failed' };

  const seller = await prisma.seller.upsert({ where: { waId: HOUSE_SELLER }, update: {}, create: { waId: HOUSE_SELLER } });
  const videos = media.map((item) => mediaUrl(item.video, 'video/mp4', item.still));
  const translations = Object.fromEntries(Object.entries(texts).map(([locale, text]) => [locale, { title: text.title, description: text.description, short: text.short }]));
  const submission = await prisma.submission.create({
    data: {
      sellerId: seller.id,
      status: 'IN_REVIEW',
      createdByAdmin: true,
      usesAi: false,
      textMode: 'original',
      title: shopText.title,
      originalTitle: shopText.title,
      shortTitle: shopText.short || null,
      description: shopText.description,
      rawText: shopText.description,
      translations,
      textVersions: { original: translations },
      rawImages: videos,
      images: videos,
      aiImages: videos.map(() => ''),
      // Each language sees its own poster.
      pictureLanguages: Object.fromEntries(media.map((item, index) => [videos[index], [item.locale]])),
      priceMode: 'NONE',
      mercadillos: { connect: { id: found.selectionId } },
    },
  });
  // A half-made listing would point at files the job deletes again; one that went online stays.
  const product = await publishByAdmin(submission.id, 'normal').catch(async (error) => {
    await prisma.submission.deleteMany({ where: { id: submission.id, productId: null } });
    throw error;
  });
  if (!product) {
    await prisma.submission.delete({ where: { id: submission.id } });
    return { status: 'failed' };
  }

  // Today's post is online now: an old one that won't go doesn't undo it, the next night tries again.
  let deleted = 0;
  for (const old of found.listings) {
    try {
      await prisma.$transaction([
        ...(old.productId ? [prisma.product.delete({ where: { id: old.productId } })] : []),
        prisma.submission.delete({ where: { id: old.id } }),
      ]);
      deleted += 1;
    } catch (error) {
      console.error('[daily-sea] earlier post not deleted', error);
      continue;
    }
    // After the rows, so the files no longer count as in use.
    await deleteListingFiles([...old.rawImages, ...old.images, ...old.aiImages]).catch((error) => console.error('[daily-sea] files not deleted', error));
  }
  revalidatePath('/', 'layout');
  return { status: 'published', slug: product.slug, deleted };
}
