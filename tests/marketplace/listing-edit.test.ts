import { prisma } from '@/db/prisma';
import {
  addAdminVideoStill,
  chooseListingText,
  createAdminListingPicture,
  deleteAdminListing,
  describeAdminListing,
  draftAdminListingText,
  extendAdminListing,
  hideAdminListing,
  markAdminListingSold,
  publishAdminListing,
  restoreAdminListingText,
  retryAdminListing,
  saveAdminListingPictures,
  startAdminListing,
  updateAdminListing,
} from '@/lib/marketplace/admin.actions';
import { correctText, createPicture, enhancePhoto, translateText, writeListing } from '@/lib/marketplace/ai';
import { makeListingPictures, processSubmission, writeDraftText } from '@/lib/marketplace/processing';
import { publishByAdmin, takeDown } from '@/lib/marketplace/publish';
import { takeVideoStill } from '@/lib/marketplace/video-cleanup';
import { listingEditor } from '@/lib/partner-access';
import { MAX_LISTING_TAGS } from '@/lib/constants';

jest.mock('@/lib/auth-guard', () => ({ isAdmin: jest.fn(async () => true) }));
jest.mock('@/lib/partner-access', () => ({ ...jest.requireActual('@/lib/partner-access'), listingEditor: jest.fn(async () => 'admin') }));
jest.mock('@/lib/i18n-server', () => ({ getShopLocale: () => 'es', getEnabledLocales: () => ['es', 'en'] }));
jest.mock('@/lib/marketplace/ai', () => ({
  correctText: jest.fn(),
  translateText: jest.fn(),
  writeListing: jest.fn(),
  createPicture: jest.fn(async () => Buffer.from('')),
  enhancePhoto: jest.fn(async () => Buffer.from('')),
}));
jest.mock('@/lib/places', () => ({
  getDefaultPlaceId: jest.fn(async () => 'place-1'),
  getShopPlaces: jest.fn(async () => [
    { id: 'place-1', slug: 'corralejo', name: 'Corralejo', isLive: true },
    { id: 'place-2', slug: 'el-cotillo', name: 'El Cotillo', isLive: true },
  ]),
}));
jest.mock('@/lib/marketplace/media', () => ({
  fetchImage: jest.fn(async () => Buffer.from('')),
  uploadImage: jest.fn(async () => 'https://x.ufs.sh/f/made.jpg'),
}));
jest.mock('@/lib/marketplace/video-cleanup', () => ({ takeVideoStill: jest.fn(async () => Buffer.from('jpg')) }));
jest.mock('@/lib/marketplace/processing', () => ({ processSubmission: jest.fn(), makeListingPictures: jest.fn(), writeDraftText: jest.fn() }));
jest.mock('@/lib/marketplace/publish', () => ({ publishByAdmin: jest.fn(), takeDown: jest.fn() }));
jest.mock('@/lib/marketplace/review', () => ({ approveSubmission: jest.fn(), rejectSubmission: jest.fn() }));
jest.mock('next/server', () => ({ after: jest.fn((run: () => void) => run()) }));
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('@/db/prisma', () => ({
  prisma: {
    submission: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn(), create: jest.fn(async () => ({ id: 'new-1' })), delete: jest.fn(() => 'delete-submission') },
    seller: { upsert: jest.fn(async () => ({ id: 'seller-1' })) },
    product: { update: jest.fn(), delete: jest.fn(() => 'delete-product') },
    tag: {
      findMany: jest.fn(async () => [{ id: MOCK_TAG_SURF, names: { en: 'Surf', es: 'Surf' } }, { id: MOCK_TAG_ART, names: { es: 'Arte' } }]),
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, names: { es: 'Arte' } })),
      create: jest.fn(async () => ({ id: 'tag-new' })),
      update: jest.fn(),
    },
    $transaction: jest.fn(async (writes: unknown[]) => writes),
  },
}));

const db = prisma as unknown as {
  submission: Record<'findUnique' | 'findFirst' | 'update' | 'updateMany' | 'create' | 'delete', jest.Mock>;
  seller: Record<'upsert', jest.Mock>;
  product: Record<'update' | 'delete', jest.Mock>;
  tag: Record<'findMany' | 'findUnique' | 'create' | 'update', jest.Mock>;
  $transaction: jest.Mock;
};

const ID = 'ff25bd1e-d82d-4561-8ca2-337545aa373e';
const MOCK_TAG_SURF = '5a1b2c3d-1111-4222-8333-444455556661';
const MOCK_TAG_ART = '5a1b2c3d-1111-4222-8333-444455556662';

const EDIT = {
  title: 'Bici de paseo',
  description: 'Bici cómoda.',
  translations: { en: { title: 'City bike', description: 'Comfy bike.' } },
  price: '80',
  images: ['https://utfs.io/f/bike.jpg'],
};

beforeEach(() => {
  jest.clearAllMocks();
  db.submission.findUnique.mockResolvedValue({ translations: { it: { title: 'Bici da città', description: 'Bici comoda.' } } });
  db.submission.update.mockResolvedValue({ productId: 'product-1' });
});

describe('updateAdminListing', () => {
  const shopDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Atlantic/Canary' });
  const scheduled = (waiting: object) =>
    db.submission.findUnique.mockImplementation(async (args: { include?: object }) =>
      args.include ? { status: 'IN_REVIEW', autoPublish: true, consentAt: null, type: 'PRODUCT', startsAt: null, publishAt: null, seller: { waId: 'baifo' }, ...waiting } : { status: 'IN_REVIEW', translations: {}, type: 'PRODUCT' }
    );

  it('keeps a listing waiting for a later "Online desde", to go online by itself then', async () => {
    scheduled({});
    db.submission.update.mockResolvedValue({ productId: null, type: 'PRODUCT', autoPublish: true });
    await updateAdminListing(ID, { ...EDIT, publishOn: shopDay(2) });
    expect(db.submission.update.mock.calls.at(-1)[0].data).toMatchObject({ publishAt: expect.any(Date), autoPublish: true });
    expect(publishByAdmin).not.toHaveBeenCalled();
  });

  it('puts a waiting listing online on save once its "Online desde" is today, not left waiting for nothing', async () => {
    scheduled({});
    db.submission.update.mockResolvedValue({ productId: null, type: 'PRODUCT', autoPublish: true });
    await updateAdminListing(ID, { ...EDIT, publishOn: shopDay(0) });
    expect(db.submission.update.mock.calls.at(-1)[0].data.publishAt).toBeNull();
    expect(publishByAdmin).toHaveBeenCalledWith(ID, 'normal');
  });

  it("leaves one still lacking the person's OK, or kept Oculto, waiting", async () => {
    scheduled({ seller: { waId: '34600111222' } });
    db.submission.update.mockResolvedValue({ productId: null, type: 'PRODUCT', autoPublish: true });
    await updateAdminListing(ID, { ...EDIT, publishOn: shopDay(0) });
    scheduled({});
    db.submission.update.mockResolvedValue({ productId: null, type: 'PRODUCT', autoPublish: false });
    await updateAdminListing(ID, { ...EDIT, publishOn: shopDay(0) });
    expect(publishByAdmin).not.toHaveBeenCalled();
  });

  it('sets the etiquetas as the admin left them: new ones made, a typed name that exists joins it, translations added', async () => {
    db.submission.update.mockResolvedValue({ productId: null, type: 'PRODUCT' });
    const tags = [{ id: MOCK_TAG_ART, names: { es: 'Arte', en: 'Art' } }, { names: { en: 'Looper pedal' } }, { names: { es: 'surf' } }];
    expect((await updateAdminListing(ID, { ...EDIT, tags })).success).toBe(true);
    // Only the missing English name is added; nothing the admin wrote on the Etiquetas page is overwritten.
    expect(db.tag.update).toHaveBeenCalledWith({ where: { id: MOCK_TAG_ART }, data: { names: { es: 'Arte', en: 'Art' } } });
    expect(db.tag.create).toHaveBeenCalledTimes(1);
    expect(db.tag.create).toHaveBeenCalledWith({ data: { names: { en: 'Looper pedal' } }, select: { id: true } });
    expect(db.submission.update).toHaveBeenCalledWith({ where: { id: ID }, data: { tags: { set: [{ id: MOCK_TAG_ART }, { id: 'tag-new' }, { id: MOCK_TAG_SURF }] } } });
    // The etiquetas never reach the listing's own fields.
    expect(db.submission.update.mock.calls.at(-1)?.[0].data).not.toHaveProperty('tags');
  });

  it('refuses more etiquetas than a listing can have, and makes none', async () => {
    const tags = Array.from({ length: MAX_LISTING_TAGS + 1 }, (_, index) => ({ names: { es: `etiqueta ${index}` } }));
    const result = await updateAdminListing(ID, { ...EDIT, tags });
    expect(result).toEqual({ success: false, message: `Como mucho ${MAX_LISTING_TAGS} etiquetas` });
    expect(db.tag.create).not.toHaveBeenCalled();
  });

  it('leaves the etiquetas alone when they are not in the edit, and removes them on an empty list', async () => {
    db.submission.update.mockResolvedValue({ productId: null, type: 'PRODUCT' });
    await updateAdminListing(ID, EDIT);
    expect(db.submission.update.mock.calls.some(([call]) => 'tags' in call.data)).toBe(false);
    await updateAdminListing(ID, { ...EDIT, tags: [] });
    expect(db.submission.update).toHaveBeenCalledWith({ where: { id: ID }, data: { tags: { set: [] } } });
  });

  it('keeps the languages the editor did not show and updates the live product', async () => {
    expect(await updateAdminListing(ID, EDIT)).toEqual({ success: true, message: 'Guardado' });

    expect(db.submission.update.mock.calls[0][0].data.translations).toEqual({
      it: { title: 'Bici da città', description: 'Bici comoda.' },
      en: { title: 'City bike', description: 'Comfy bike.' },
    });
    expect(db.product.update.mock.calls[0][0].data).toMatchObject({
      name: 'Bici de paseo',
    });
  });

  it('keeps the seller\'s number, language and photos as they are, and the name when none is sent', async () => {
    db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'PRODUCT', status: 'IN_REVIEW', seller: { waId: '34600111222' } });
    // An older editor still sending them changes nothing either; the same number changes nothing too.
    const oldEdit = { ...EDIT, sellerPhone: '600 111 222', sellerLocale: 'de' } as typeof EDIT;

    expect((await updateAdminListing(ID, oldEdit)).success).toBe(true);
    expect(db.seller.upsert).not.toHaveBeenCalled();
    const { data } = db.submission.update.mock.calls[0][0];
    for (const kept of ['sellerId', 'sellerName', 'sellerLocale', 'hasContactConsent', 'consentAt', 'rawImages']) expect(data).not.toHaveProperty(kept);
    expect(data.images).toEqual(EDIT.images);
  });

  it('saves a changed name on this listing only; emptied stays empty', async () => {
    db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'PRODUCT', status: 'LIVE', seller: { waId: '34600111222', name: 'Ana' } });

    expect((await updateAdminListing(ID, { ...EDIT, sellerName: ' Lula ' })).success).toBe(true);
    expect(db.submission.update.mock.calls[0][0].data.sellerName).toBe('Lula');
    expect(db.seller.upsert).not.toHaveBeenCalled();

    expect((await updateAdminListing(ID, { ...EDIT, sellerName: '' })).success).toBe(true);
    expect(db.submission.update.mock.calls[1][0].data.sellerName).toBeNull();

    expect((await updateAdminListing(ID, { ...EDIT, sellerName: 'https://example.com' })).message).toBe('Revisa el nombre');
  });

  it('moves the listing and its product to a new number, checked like the seller\'s own change', async () => {
    db.$transaction.mockImplementationOnce(async (run: (tx: unknown) => unknown) => run(prisma));
    const live = { translations: {}, type: 'PRODUCT', productId: 'product-1', hasContactConsent: true, seller: { waId: '34600111222', name: 'Ana' } };
    db.submission.findUnique.mockResolvedValue(live);

    expect((await updateAdminListing(ID, { ...EDIT, sellerPhone: '0049 151 1234 5678' })).success).toBe(true);
    expect(db.seller.upsert.mock.calls[0][0]).toMatchObject({ where: { waId: '4915112345678' }, create: { waId: '4915112345678' } });
    expect(db.submission.update.mock.calls[0][0]).toEqual({ where: { id: ID }, data: { sellerId: 'seller-1' } });
    expect(db.product.update.mock.calls[0][0].data).toEqual({ sellerId: 'seller-1', contactPhone: '+4915112345678' });
  });

  it('refuses a broken number, and taking a person\'s number away; a house listing may stay without one', async () => {
    db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'PRODUCT', seller: { waId: '34600111222', name: null } });
    expect((await updateAdminListing(ID, { ...EDIT, sellerPhone: '12' })).message).toBe('Revisa el teléfono');
    expect((await updateAdminListing(ID, { ...EDIT, sellerPhone: '' })).message).toBe('Escribe su WhatsApp u otra forma de contacto');
    expect(db.submission.update).not.toHaveBeenCalled();
    // WhatsApp is optional when the person can be reached another way.
    expect((await updateAdminListing(ID, { ...EDIT, sellerPhone: '', contacts: { email: 'ana@example.com', web: '', instagram: '' } })).success).toBe(true);
    jest.clearAllMocks();

    db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'PRODUCT', seller: { waId: 'baifo', name: null } });
    expect((await updateAdminListing(ID, { ...EDIT, sellerPhone: '' })).success).toBe(true);
    expect(db.seller.upsert).not.toHaveBeenCalled();
  });

  it('gives a house listing its first number, a Spanish one getting +34', async () => {
    db.$transaction.mockImplementationOnce(async (run: (tx: unknown) => unknown) => run(prisma));
    db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'PRODUCT', productId: null, hasContactConsent: false, seller: { waId: 'baifo', name: null } });

    expect((await updateAdminListing(ID, { ...EDIT, sellerPhone: '611 222 333' })).success).toBe(true);
    expect(db.seller.upsert.mock.calls[0][0].where).toEqual({ waId: '34611222333' });
  });

  it('keeps a live listing online a month longer, counted from its end', async () => {
    db.submission.findFirst.mockResolvedValue({ expiresAt: new Date('2026-12-10T12:00:00Z'), productId: 'product-1' });

    expect((await extendAdminListing(ID)).success).toBe(true);
    expect(db.submission.update.mock.calls[0][0].data.expiresAt).toEqual(new Date('2027-01-10T12:00:00Z'));
    expect(db.product.update.mock.calls[0][0].data.expiresAt).toEqual(new Date('2027-01-10T12:00:00Z'));

    db.submission.findFirst.mockResolvedValue(null);
    expect((await extendAdminListing(ID)).success).toBe(false);
  });

  it('saves a listing without a price as no amount, and a service keeps its older kind of offer', async () => {
    db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'SERVICE' });

    expect((await updateAdminListing(ID, { ...EDIT, price: '50', priceMode: 'NONE' })).success).toBe(true);
    expect(db.submission.update.mock.calls[0][0].data).toMatchObject({ price: null, priceMode: 'NONE' });
    expect(db.submission.update.mock.calls[0][0].data.serviceType).toBeUndefined();
    expect(db.product.update.mock.calls[0][0].data).toMatchObject({ price: 0, priceMode: 'NONE' });
  });

  it('needs an event\'s date and stores it on the island\'s clock', async () => {
    db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'EVENT' });

    expect((await updateAdminListing(ID, { ...EDIT, price: '0', startsAt: '' })).success).toBe(false);
    expect((await updateAdminListing(ID, { ...EDIT, price: '0', startsAt: 'mañana' })).success).toBe(false);
    expect((await updateAdminListing(ID, { ...EDIT, price: '0', startsAt: '2026-11-26T19:00', address: 'Plaza de Lajares' })).success).toBe(true);
    expect(db.product.update.mock.calls[0][0].data).toMatchObject({
      price: '0.00',
      startsAt: new Date('2026-11-26T19:00:00Z'),
      address: 'Plaza de Lajares',
    });
  });

  describe('switching the type', () => {
    const FULL = { ...EDIT, priceMode: 'FIXED', startsAt: '2026-11-26T19:00', address: 'Plaza de Lajares' } as const;

    it('turns a live product into an event: the product follows, its entry is a set price', async () => {
      db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'PRODUCT' });
      db.submission.update.mockResolvedValue({ productId: 'product-1', type: 'EVENT' });

      expect((await updateAdminListing(ID, { ...FULL, priceMode: 'UP_TO', type: 'EVENT' })).success).toBe(true);
      expect(db.submission.update.mock.calls[0][0].data).toMatchObject({ type: 'EVENT', serviceType: null, priceMode: 'FIXED', address: 'Plaza de Lajares' });
      expect(db.product.update.mock.calls[0][0].data).toMatchObject({ type: 'EVENT', startsAt: new Date('2026-11-26T19:00:00Z'), name: 'Bici de paseo' });
    });

    it('turns an event into a wanted ad: its date and address go, its budget reads "up to"', async () => {
      db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'EVENT' });
      db.submission.update.mockResolvedValue({ productId: 'product-1', type: 'WANTED' });

      expect((await updateAdminListing(ID, { ...FULL, price: '120', priceMode: 'UP_TO', type: 'WANTED' })).success).toBe(true);
      expect(db.submission.update.mock.calls[0][0].data).toMatchObject({ type: 'WANTED', startsAt: null, address: null, price: '120.00', priceMode: 'UP_TO' });
      expect(db.product.update.mock.calls[0][0].data).toMatchObject({ type: 'WANTED', startsAt: null, priceMode: 'UP_TO' });
    });

    it('turns a service back into a product, and takes the kind of offer away', async () => {
      db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'SERVICE' });

      expect((await updateAdminListing(ID, { ...FULL, type: 'PRODUCT' })).success).toBe(true);
      expect(db.submission.update.mock.calls[0][0].data).toMatchObject({ type: 'PRODUCT', price: '80.00', priceMode: 'FIXED', serviceType: null, startsAt: null });
    });

    it('checks the edit for the new type', async () => {
      db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'PRODUCT' });

      // An event needs its date; a price that isn't "no price" needs its amount.
      expect((await updateAdminListing(ID, { ...EDIT, type: 'EVENT' })).success).toBe(false);
      expect((await updateAdminListing(ID, { ...EDIT, price: '', priceMode: 'FROM', type: 'SERVICE' })).success).toBe(false);
      expect((await updateAdminListing(ID, { ...EDIT, type: 'CAR' as 'PRODUCT' })).success).toBe(false);
      expect(db.submission.update).not.toHaveBeenCalled();
    });
  });

  it('saves the same pictures in the same order on every save (card 293)', async () => {
    const images = ['https://utfs.io/f/second.jpg', 'https://utfs.io/f/first-ai.jpg', 'https://utfs.io/f/clip.mp4'];

    for (let save = 0; save < 3; save++) await updateAdminListing(ID, { ...EDIT, images });

    expect(db.submission.update.mock.calls.map(([call]) => call.data.images)).toEqual([images, images, images]);
    expect(db.submission.update.mock.calls.every(([call]) => !('aiImages' in call.data) && !('rawImages' in call.data))).toBe(true);
    expect(db.product.update.mock.calls.map(([call]) => call.data.images)).toEqual([images, images, images]);
  });

  it('needs an amount unless there is no price', async () => {
    db.submission.findUnique.mockResolvedValue({ translations: {}, type: 'PRODUCT' });

    expect(await updateAdminListing(ID, { ...EDIT, price: '' })).toEqual({ success: false, message: 'Escribe el precio o elige «Sin precio»' });
    expect((await updateAdminListing(ID, { ...EDIT, price: '', priceMode: 'NONE' })).success).toBe(true);
  });

});

describe('deleteAdminListing', () => {
  it('removes the product and the listing together', async () => {
    db.submission.findUnique.mockResolvedValue({ productId: 'product-1' });

    expect(await deleteAdminListing(ID)).toEqual({ success: true, message: 'Anuncio eliminado' });
    expect(db.product.delete).toHaveBeenCalledWith({ where: { id: 'product-1' } });
    expect(db.$transaction).toHaveBeenCalledWith(['delete-product', 'delete-submission']);
  });

  it('removes a listing that never had a product', async () => {
    db.submission.findUnique.mockResolvedValue({ productId: null });

    expect((await deleteAdminListing(ID)).success).toBe(true);
    expect(db.$transaction).toHaveBeenCalledWith(['delete-submission']);
  });

  it('says so when the listing is already gone', async () => {
    db.submission.findUnique.mockResolvedValue(null);

    expect(await deleteAdminListing(ID)).toEqual({ success: false, message: 'Este anuncio ya no existe' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('gives a friendly message when the product cannot go, e.g. it is in an order', async () => {
    db.submission.findUnique.mockResolvedValue({ productId: 'product-1' });
    db.$transaction.mockRejectedValueOnce(new Error('Foreign key constraint failed'));
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});

    expect(await deleteAdminListing(ID)).toEqual({ success: false, message: 'No se pudo eliminar este anuncio' });
    quiet.mockRestore();
  });

  it('refuses an id that is not a listing id', async () => {
    expect((await deleteAdminListing('not-an-id')).success).toBe(false);
    expect(db.submission.findUnique).not.toHaveBeenCalled();
  });
});

describe('describeAdminListing', () => {
  // What "Crear descripción" made, as the admin left it.
  const DRAFT = { es: { title: 'Bici de paseo', description: 'Bici cómoda.' }, en: { title: 'City bike', description: 'Comfy bike.' } };

  beforeEach(() => db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT', title: 'Bici', rawImages: ['https://utfs.io/f/bike.jpg'], images: [], lastError: null }));

  it('starts the text right away, while the AI still makes the pictures', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });

    expect((await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' })).success).toBe(true);

    expect(db.submission.updateMany.mock.calls[0][0].where).toEqual({ id: ID, status: 'COLLECTING', createdByAdmin: true });
    expect(processSubmission).toHaveBeenCalledWith(ID);
    // The pictures' own run is still going: it isn't started twice.
    expect(makeListingPictures).not.toHaveBeenCalled();
  });

  it('starts the pictures again when they had failed before the description', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT', title: 'Bici', rawImages: ['https://utfs.io/f/bike.jpg'], images: [], lastError: 'overloaded' });
    db.submission.updateMany.mockResolvedValue({ count: 1 });

    expect((await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' })).success).toBe(true);

    expect(db.submission.updateMany.mock.calls[0][0].data.lastError).toBeNull();
    expect(processSubmission).toHaveBeenCalledWith(ID);
    expect(makeListingPictures).toHaveBeenCalledWith(ID);
  });

  it('needs a picture: a video without a still is none, a picture made from words is one', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    db.submission.findUnique.mockResolvedValue({ type: 'SERVICE', title: 'Bici', rawImages: ['https://x.ufs.sh/f/clip#video'], images: [] });
    expect(await describeAdminListing(ID, { notes: 'Ana, clases de surf', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' })).toEqual({ success: false, message: 'Sube o crea al menos una foto' });

    db.submission.findUnique.mockResolvedValue({ type: 'SERVICE', title: 'Bici', rawImages: [], images: ['https://x.ufs.sh/f/made.jpg'] });
    expect((await describeAdminListing(ID, { notes: 'Ana, clases de surf', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' })).success).toBe(true);
  });

  it("needs a picture of its own in use on a mercadillo's listing, as no AI picture is made for it", async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT', title: 'Bici', rawImages: ['https://utfs.io/f/bike.jpg'], images: [], partnerId: 'partner-1' });

    expect(await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' })).toEqual({ success: false, message: 'Sube al menos una foto' });
    expect(db.submission.updateMany).not.toHaveBeenCalled();
    expect(processSubmission).not.toHaveBeenCalled();
  });

  it('makes it a wanted ad with Busco and an offer with Ofrezco, and never changes an event', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    const send = (isWanted: boolean) => describeAdminListing(ID, { notes: 'Tabla', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', isWanted });
    const typeSent = () => db.submission.updateMany.mock.calls.at(-2)[0].data.type;

    await send(true);
    expect(typeSent()).toBe('WANTED');
    await send(false);
    expect(typeSent()).toBe('PRODUCT');
    db.submission.findUnique.mockResolvedValue({ type: 'EVENT', title: 'Bici', rawImages: ['https://utfs.io/f/poster.jpg'], images: [] });
    expect(await send(true)).toEqual({ success: false, message: 'Elige la fecha y la hora del evento' });
    await describeAdminListing(ID, { notes: 'Bachata', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', isWanted: true, startsAt: '2026-11-26T19:00', address: 'Plaza de Lajares' });
    expect(typeSent()).toBeUndefined();
    expect(db.submission.updateMany.mock.calls.at(-2)[0].data).toMatchObject({ startsAt: new Date('2026-11-26T19:00:00Z'), address: 'Plaza de Lajares' });
  });

  it('names the field that stops it, not always the phone', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const send = (extra: object) => describeAdminListing(ID, { notes: 'Bici', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', ...extra });

    expect((await send({ sellerPhone: '6123' })).message).toBe('Revisa el teléfono');
    expect((await send({ price: '80€' })).message).toBe('Revisa el precio: solo números, por ejemplo 80 o 12,50');
    // As long as the description itself may be (Chantal's was over 2000, #558).
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    expect((await send({ notes: 'a'.repeat(2500) })).success).toBe(true);
    expect((await send({ notes: 'a'.repeat(3001) })).message).toBe('La descripción es demasiado larga (máximo 3000 caracteres)');
    const longShort = { ...DRAFT, en: { ...DRAFT.en, short: 'A very comfortable city bike for the island' } };
    expect((await send({ texts: longShort })).message).toBe('Acorta el título corto en EN (máximo 40 caracteres)');
    expect(console.warn).toHaveBeenLastCalledWith(`Listing ${ID} not published:`, 'texts.en.short too_big');
  });

  it('publishes only with a title and description in every language, as the admin left them', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    const missingEnglish = { es: DRAFT.es };
    expect(await describeAdminListing(ID, { notes: '', hasConsent: true, texts: missingEnglish, sellerPhone: '612345678' })).toEqual({
      success: false,
      message: 'Faltan el título y la descripción en algún idioma',
    });

    // Their own texts, without "Cuéntamelo todo".
    await describeAdminListing(ID, { notes: '', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', priceMode: 'FROM', price: '20' });
    expect(db.submission.updateMany.mock.calls[0][0].data).toMatchObject({
      title: 'Bici de paseo',
      description: 'Bici cómoda.',
      translations: { en: { title: 'City bike', description: 'Comfy bike.' } },
      priceMode: 'FROM',
      price: '20.00',
    });
    await describeAdminListing(ID, { notes: 'Bici', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', priceMode: 'FIXED', price: '' });
    expect(db.submission.updateMany.mock.calls.at(-2)[0].data).toMatchObject({ priceMode: 'NONE', price: null });
  });

  it('goes online by itself unless Oculto, and keeps the last day chosen through its end', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    const send = (extra: object) => describeAdminListing(ID, { notes: 'Bici', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', ...extra });

    await send({ onlineUntil: '2099-12-24' });
    expect(db.submission.updateMany.mock.calls.at(-2)[0].data).toMatchObject({ autoPublish: true, expiresAt: new Date('2099-12-24T23:59:00Z') });
    await send({ isHidden: true });
    expect(db.submission.updateMany.mock.calls.at(-2)[0].data).toMatchObject({ autoPublish: false });
    expect(await send({ onlineUntil: '2020-01-01' })).toEqual({ success: false, message: 'Elige un día de hoy en adelante' });
  });

  it('needs the description and the person\'s OK to show their number, and records that OK', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });

    expect(await describeAdminListing(ID, { notes: 'Bici', sellerPhone: '612345678' })).toEqual({ success: false, message: 'Falta su permiso para mostrar su contacto' });
    expect(db.submission.updateMany).not.toHaveBeenCalled();

    expect((await describeAdminListing(ID, { notes: 'Bici', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' })).success).toBe(true);
    expect(db.submission.updateMany.mock.calls[1][0]).toMatchObject({ where: { id: ID, consentAt: null }, data: { hasContactConsent: true, consentSource: 'admin-confirmed' } });
  });

  it('needs the person\'s WhatsApp: buyers write to them directly, not through the Corral', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'SERVICE', title: 'Bici', rawImages: ['https://utfs.io/f/garden.jpg'] });

    expect((await describeAdminListing(ID, { notes: 'Jardinero en Corralejo' })).success).toBe(false);
    expect(db.submission.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a number without digits, and never falls back to the house seller', async () => {
    expect((await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: ' - ' })).success).toBe(false);
    expect(db.seller.upsert).not.toHaveBeenCalled();
    expect(db.submission.updateMany).not.toHaveBeenCalled();
  });

  it('gives the listing to the person whose WhatsApp was entered', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });

    expect((await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '612 345 678' })).success).toBe(true);
    expect(db.seller.upsert.mock.calls[0][0].where).toEqual({ waId: '34612345678' });
  });

  it('reads a number written with 0034 like one with +34', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });

    await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '0034 612 345 678' });
    await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '+34 612 345 678' });

    expect(db.seller.upsert.mock.calls.map((call) => call[0].where)).toEqual([{ waId: '34612345678' }, { waId: '34612345678' }]);
  });

  it('saves the name on this listing only, never on the person behind the number', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });

    await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', sellerName: ' Lula ' });
    await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', sellerName: '' });

    expect(db.seller.upsert.mock.calls[0][0]).toMatchObject({ update: {}, create: { waId: '34612345678' } });
    expect(db.seller.upsert.mock.calls[0][0].create).not.toHaveProperty('name');
    const names = db.submission.updateMany.mock.calls.map(([{ data }]) => data).filter((data) => 'sellerName' in data).map((data) => data.sellerName);
    expect(names).toEqual(['Lula', null]);
  });

  it('refuses a name with a phone number in it', async () => {
    const result = await describeAdminListing(ID, { notes: 'Bici, 80€', hasConsent: true, texts: DRAFT, sellerPhone: '612345678', sellerName: 'Lula 612345678' });

    expect(result).toEqual({ success: false, message: 'Revisa el nombre' });
    expect(db.seller.upsert).not.toHaveBeenCalled();
  });

  it('keeps the admin\'s title for "only fix mistakes", but not for the AI\'s text', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });

    await describeAdminListing(ID, { notes: 'bici comoda', textMode: 'corrected', originalTitle: 'Mi bici', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' });
    await describeAdminListing(ID, { notes: 'bici comoda', textMode: 'ai', originalTitle: 'Mi bici', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' });

    const sent = db.submission.updateMany.mock.calls.map(([call]) => call.data).filter((data) => 'textMode' in data);
    expect(sent[0]).toMatchObject({ textMode: 'corrected', originalTitle: 'Mi bici' });
    expect(sent[1]).toMatchObject({ textMode: 'ai', originalTitle: null });
  });

  it('starts the text only once, when the description was already sent', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 0 });

    expect((await describeAdminListing(ID, { notes: 'Bici', hasConsent: true, texts: DRAFT, sellerPhone: '612345678' })).success).toBe(false);
    expect(processSubmission).not.toHaveBeenCalled();
  });
});

describe('draftAdminListingText', () => {
  it('writes the texts now in every language, keeps the admin\'s price, and leaves the AI the one not set', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT' });
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    (writeDraftText as jest.Mock).mockResolvedValue({ title: 'Bici', description: 'Bici cómoda.', shortTitle: 'Bici', translations: { en: { title: 'Bike', description: 'Comfy.' } }, type: 'PRODUCT', priceMode: 'FIXED', price: 80 });

    const result = await draftAdminListingText(ID, { notes: 'bici 80 euros', textMode: 'corrected', isWanted: false, priceMode: 'FIXED', price: '' });

    expect(result).toMatchObject({ success: true, texts: { es: { title: 'Bici', description: 'Bici cómoda.', short: 'Bici' }, en: { title: 'Bike' } }, priceMode: 'FIXED', price: '80' });
    expect(db.submission.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: ID, status: { not: 'PROCESSING' } }, data: { textMode: 'corrected', type: 'PRODUCT', price: null, priceMode: null } });

    await draftAdminListingText(ID, { notes: 'busco bici', textMode: 'ai', isWanted: true, priceMode: 'UP_TO', price: '90' });
    expect(db.submission.updateMany.mock.calls[1][0].data).toMatchObject({ type: 'WANTED', price: '90.00', priceMode: 'UP_TO' });
  });

  it('writes from the tab the admin wrote in, with its title, and lets the AI pick only among the shop\'s etiquetas', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT' });
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    (writeDraftText as jest.Mock).mockResolvedValue({ title: 'Bici', description: 'Bici.', translations: {}, type: 'PRODUCT', tag: 'Surf' });

    const result = await draftAdminListingText(ID, { notes: 'comfy bike', title: 'bike', language: 'en', textMode: 'corrected' });

    expect(db.submission.updateMany.mock.calls[0][0].data).toMatchObject({ rawText: 'comfy bike', originalTitle: 'bike' });
    // Only etiquetas with a name in that language, by that name; the editor gets the id.
    expect(writeDraftText).toHaveBeenCalledWith(ID, { base: 'en', tags: ['Surf'] });
    expect(result).toMatchObject({ success: true, tag: MOCK_TAG_SURF });
  });

  it('needs words to write from', async () => {
    expect((await draftAdminListingText(ID, { notes: ' ', textMode: 'ai' })).success).toBe(false);
    expect(writeDraftText).not.toHaveBeenCalled();
  });
});

describe('a new listing as a draft', () => {
  it('opens an empty draft right away, hidden from the listings while it is collected', async () => {
    expect(await startAdminListing('EVENT')).toEqual({ success: true, message: '', id: 'new-1' });
    expect(db.submission.create.mock.calls[0][0].data).toMatchObject({ status: 'COLLECTING', createdByAdmin: true, type: 'EVENT', usesAi: false, placeId: 'place-1' });
    expect((await startAdminListing('CAR')).success).toBe(false);
  });

  it('saves the picture tabs as they are, only uploaded pictures and never while the AI writes, a live product too', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    // The original behind the AI picture isn't in use: its language goes.
    const languages = { 'https://x.ufs.sh/f/made.jpg': ['es', 'fr'] as ('es' | 'fr')[] };
    const tabs = { images: ['https://x.ufs.sh/f/ai.jpg', 'https://x.ufs.sh/f/made.jpg'], rawImages: ['https://utfs.io/f/raw.jpg'], aiImages: ['https://x.ufs.sh/f/ai.jpg'], pictureLanguages: { ...languages, 'https://utfs.io/f/raw.jpg': ['en' as const] } };

    expect((await saveAdminListingPictures(ID, tabs)).success).toBe(true);
    expect(db.submission.updateMany.mock.calls[0][0]).toEqual({ where: { id: ID, status: { not: 'PROCESSING' } }, data: { ...tabs, pictureLanguages: languages, lastError: null } });
    db.submission.findUnique.mockResolvedValueOnce({ productId: 'product-1' });
    await saveAdminListingPictures(ID, tabs);
    expect(db.product.update).toHaveBeenCalledWith({ where: { id: 'product-1' }, data: { images: tabs.images, pictureLanguages: languages } });
    expect((await saveAdminListingPictures(ID, { ...tabs, pictureLanguages: { 'https://x.ufs.sh/f/made.jpg': ['xx' as 'es'] } })).success).toBe(false);
    expect((await saveAdminListingPictures(ID, { ...tabs, images: ['https://evil.example/x.jpg'] })).success).toBe(false);
    expect((await saveAdminListingPictures(ID, { ...tabs, aiImages: [] })).success).toBe(false);
  });
});

describe('restoreAdminListingText', () => {
  const opened = {
    rawText: 'Bici, 80€',
    textMode: 'ai',
    originalTitle: null,
    type: 'PRODUCT',
    title: 'Bici de paseo',
    shortTitle: null,
    description: 'Bici cómoda.',
    translations: { en: { title: 'City bike', description: 'Comfy bike.' } },
    textVersions: { ai: { es: { title: 'Bici de paseo', description: 'Bici cómoda.' } } },
    price: '80.00',
    priceMode: 'FIXED',
    startsAt: null,
    address: null,
    placeId: '5a1b2c3d-1111-4222-8333-444455556663',
  };

  it('puts back what "Crear descripción" wrote, never while the AI writes, and refuses anything else', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    expect((await restoreAdminListingText(ID, opened)).success).toBe(true);
    expect(db.submission.updateMany).toHaveBeenCalledWith({ where: { id: ID, status: { not: 'PROCESSING' } }, data: opened });

    db.submission.updateMany.mockResolvedValue({ count: 0 });
    expect((await restoreAdminListingText(ID, opened)).success).toBe(false);
    db.submission.updateMany.mockResolvedValue({ count: 1 });
    expect((await restoreAdminListingText(ID, { ...opened, type: 'CAR' })).success).toBe(false);
    // Only the fields "Crear descripción" writes: anything else sent along stays out.
    expect((await restoreAdminListingText(ID, { ...opened, status: 'LIVE', sellerId: 'x' })).success).toBe(true);
    expect(db.submission.updateMany.mock.calls.at(-1)[0].data).not.toHaveProperty('status');
    expect((await restoreAdminListingText('not-an-id', opened)).success).toBe(false);
  });
});

describe('createAdminListingPicture', () => {
  it('makes it from what the admin typed', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'SERVICE', rawImages: [] });

    expect(await createAdminListingPicture(ID, 'surf lesson at sunrise')).toEqual({ success: true, message: '', url: 'https://x.ufs.sh/f/made.jpg' });
    expect(createPicture).toHaveBeenCalledWith({ title: 'surf lesson at sunrise', description: '' }, 'SERVICE');
  });

  it('improves the uploaded photo when the admin typed nothing', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'EVENT', rawImages: ['https://utfs.io/f/poster.jpg'] });

    expect((await createAdminListingPicture(ID)).success).toBe(true);
    expect(createPicture).not.toHaveBeenCalled();
    expect(enhancePhoto).toHaveBeenCalledWith(expect.any(Buffer), 'EVENT', undefined);
  });

  it("changes a picture tab's own photo with the words on top, and fetches only uploaded photos", async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT', rawImages: [] });

    expect((await createAdminListingPicture(ID, 'sobre una mesa', 'https://utfs.io/f/raw.jpg')).success).toBe(true);
    expect(enhancePhoto).toHaveBeenCalledWith(expect.any(Buffer), 'PRODUCT', 'sobre una mesa');
    expect(createPicture).not.toHaveBeenCalled();
    expect(await createAdminListingPicture(ID, 'x', 'https://evil.example/x.jpg')).toEqual({ success: false, message: 'Revisa las fotos' });
  });

  it("is the admin's only: a mercadillo's owner can't run up the AI costs", async () => {
    (listingEditor as jest.Mock).mockResolvedValueOnce('partner');
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT', rawImages: ['https://utfs.io/f/raw.jpg'] });

    expect(await createAdminListingPicture(ID, 'sobre una mesa')).toEqual({ success: false, message: 'Solo para administradores' });
    expect(createPicture).not.toHaveBeenCalled();
    expect(enhancePhoto).not.toHaveBeenCalled();
  });

  it('makes no picture without an idea and without a photo, never from the description', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'EVENT', rawImages: [] });

    expect(await createAdminListingPicture(ID)).toEqual({ success: false, message: 'Escribe primero tu idea o sube una foto' });
    expect(createPicture).not.toHaveBeenCalled();
    expect(enhancePhoto).not.toHaveBeenCalled();
  });
});

describe('addAdminVideoStill', () => {
  const ORIGINAL = 'https://x.ufs.sh/f/clip#video';
  const CLEANED = 'https://x.ufs.sh/f/clean#video';
  const STILL = `#video=${encodeURIComponent('https://x.ufs.sh/f/made.jpg')}`;

  it('gives the video and its cleaned-up version the same still', async () => {
    db.submission.findUnique.mockResolvedValue({ rawImages: ['https://utfs.io/f/bike.jpg', ORIGINAL], aiImages: ['', CLEANED], images: ['https://utfs.io/f/bike.jpg', CLEANED] });

    expect(await addAdminVideoStill(ID, CLEANED)).toEqual({ success: true, message: '', url: `https://x.ufs.sh/f/clean${STILL}` });
    expect(db.submission.update.mock.calls[0][0].data).toEqual({
      rawImages: ['https://utfs.io/f/bike.jpg', `https://x.ufs.sh/f/clip${STILL}`],
      aiImages: ['', `https://x.ufs.sh/f/clean${STILL}`],
      images: ['https://utfs.io/f/bike.jpg', `https://x.ufs.sh/f/clean${STILL}`],
    });
  });

  it('marks a video named .mp4 and leaves the stored ones alone when it is new in the editor', async () => {
    const stored = { rawImages: [ORIGINAL], aiImages: [''], images: [ORIGINAL] };
    db.submission.findUnique.mockResolvedValue(stored);

    expect(await addAdminVideoStill(ID, 'https://x.ufs.sh/f/new.mp4')).toMatchObject({ url: `https://x.ufs.sh/f/new.mp4${STILL}` });
    expect(db.submission.update.mock.calls[0][0].data).toEqual(stored);
  });

  it('says so when the listing is gone', async () => {
    db.submission.findUnique.mockResolvedValue(null);

    expect(await addAdminVideoStill(ID, ORIGINAL)).toEqual({ success: false, message: 'Este anuncio ya no existe' });
    expect(takeVideoStill).not.toHaveBeenCalled();
  });

  it('takes no photo and no file from elsewhere', async () => {
    expect((await addAdminVideoStill(ID, 'https://utfs.io/f/bike.jpg')).success).toBe(false);
    expect((await addAdminVideoStill(ID, 'https://evil.example/clip.mp4')).success).toBe(false);
    expect(takeVideoStill).not.toHaveBeenCalled();
  });

  it('answers kindly when the frame cannot be taken', async () => {
    db.submission.findUnique.mockResolvedValue({ rawImages: [ORIGINAL], aiImages: [''], images: [ORIGINAL] });
    (takeVideoStill as jest.Mock).mockRejectedValueOnce(new Error('ffmpeg exited with 1'));
    jest.spyOn(console, 'error').mockImplementation(() => {});

    expect(await addAdminVideoStill(ID, ORIGINAL)).toEqual({ success: false, message: 'No se pudo sacar una imagen del vídeo. Inténtalo otra vez.' });
    expect(db.submission.update).not.toHaveBeenCalled();
  });
});

describe('publishAdminListing', () => {
  it('puts an event online only with its date', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'EVENT', startsAt: null });

    expect((await publishAdminListing(ID, 'normal')).success).toBe(false);
    expect(publishByAdmin).not.toHaveBeenCalled();
  });

  it('puts the person\'s number online only with their recorded OK', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT', startsAt: null, consentAt: null, seller: { waId: '34600111222' } });

    expect((await publishAdminListing(ID, 'normal')).success).toBe(false);
    expect(publishByAdmin).not.toHaveBeenCalled();
  });
});

describe('retryAdminListing', () => {
  it('only redoes the pictures while the listing is still on the photos step', async () => {
    db.submission.findUnique.mockResolvedValue({ status: 'COLLECTING' });

    await retryAdminListing(ID);

    expect(makeListingPictures).toHaveBeenCalledWith(ID);
    expect(processSubmission).not.toHaveBeenCalled();
  });

  it('redoes text and the upload\'s pictures when both are still missing after the description', async () => {
    db.submission.findUnique.mockResolvedValue({ status: 'PROCESSING', createdByAdmin: true, usesAi: true, images: [], rawImages: ['https://utfs.io/f/bike.jpg'] });

    await retryAdminListing(ID);

    expect(processSubmission).toHaveBeenCalledWith(ID);
    expect(makeListingPictures).toHaveBeenCalledWith(ID);
  });

  it('leaves the pictures alone once they are there, or for a WhatsApp listing, whose run makes them itself', async () => {
    db.submission.findUnique.mockResolvedValueOnce({ status: 'PROCESSING', createdByAdmin: true, usesAi: true, images: ['https://x.ufs.sh/f/made.jpg'], rawImages: ['https://utfs.io/f/bike.jpg'] });
    await retryAdminListing(ID);
    db.submission.findUnique.mockResolvedValueOnce({ status: 'PROCESSING', createdByAdmin: false, usesAi: true, images: [], rawImages: ['https://utfs.io/f/bike.jpg'] });
    await retryAdminListing(ID);

    expect(processSubmission).toHaveBeenCalledTimes(2);
    expect(makeListingPictures).not.toHaveBeenCalled();
  });
});

describe('text versions', () => {
  const OWN = { es: { title: 'Mi bici', description: 'bici comoda' }, en: { title: 'My bike', description: 'comfy bike' } };

  it('saves an edit into the version in use, so switching back brings it again', async () => {
    db.submission.findUnique.mockResolvedValue({ translations: {}, textMode: 'ai', textVersions: { original: OWN } });

    await updateAdminListing(ID, { ...EDIT, textMode: 'ai' });

    expect(db.submission.update.mock.calls[0][0].data.textVersions).toEqual({
      original: OWN,
      ai: { es: { title: 'Bici de paseo', description: 'Bici cómoda.', short: '' }, en: { title: 'City bike', description: 'Comfy bike.' } },
    });
  });

  it('lets a save from before a switch update only its own version, never the text in use', async () => {
    db.submission.findUnique.mockResolvedValue({ translations: {}, textMode: 'original', textVersions: {} });

    await updateAdminListing(ID, { ...EDIT, textMode: 'ai' });

    expect(db.submission.update).toHaveBeenCalledTimes(1);
    expect(Object.keys(db.submission.update.mock.calls[0][0].data)).toEqual(['textVersions']);
    expect(db.product.update).not.toHaveBeenCalled();
  });

  it('brings back a version made before without asking the AI again', async () => {
    db.submission.findUnique.mockResolvedValue({ textVersions: { original: OWN }, rawText: 'bici comoda' });

    expect(await chooseListingText(ID, 'original')).toMatchObject({ success: true, texts: OWN });
    expect(translateText).not.toHaveBeenCalled();
    expect(writeListing).not.toHaveBeenCalled();
    expect(db.submission.update.mock.calls[0][0].data.textMode).toBe('original');
  });

  it('brings back the corrected version made before without asking the AI again', async () => {
    db.submission.findUnique.mockResolvedValue({ textVersions: { corrected: OWN }, rawText: 'bici comoda' });

    expect(await chooseListingText(ID, 'corrected')).toMatchObject({ success: true, texts: OWN });
    expect(correctText).not.toHaveBeenCalled();
    expect(translateText).not.toHaveBeenCalled();
  });

  it('translates the admin\'s own words the first time the original is chosen', async () => {
    db.submission.findUnique.mockResolvedValue({ textVersions: {}, rawText: 'bici comoda', originalTitle: 'Mi bici', title: 'Bici de paseo' });
    (translateText as jest.Mock).mockResolvedValue({ en: OWN.en });

    expect(await chooseListingText(ID, 'original')).toMatchObject({ texts: OWN });
    // Without a short title yet, the AI makes one from the title.
    expect(translateText).toHaveBeenCalledWith({ ...OWN.es, short: '' }, 'es', ['en']);
  });

  it('corrects and translates the admin\'s own words the first time "only fix mistakes" is chosen', async () => {
    db.submission.findUnique.mockResolvedValue({ textVersions: {}, rawText: 'bici comoda', originalTitle: 'Mi bici', title: 'Bici de paseo' });
    const corrected = { es: { title: 'Mi bici', description: 'Bici cómoda' }, en: OWN.en };
    (correctText as jest.Mock).mockResolvedValue(corrected);

    expect(await chooseListingText(ID, 'corrected')).toMatchObject({ texts: corrected });
    expect(correctText).toHaveBeenCalledWith({ ...OWN.es, short: '' }, 'es', ['en']);
    expect(writeListing).not.toHaveBeenCalled();
    expect(db.submission.update.mock.calls[0][0].data).toMatchObject({ textMode: 'corrected', textVersions: { corrected } });
  });

  it('refuses "my text as is" and "only fix mistakes" without a text', async () => {
    expect((await describeAdminListing(ID, { notes: '  ', textMode: 'original', sellerPhone: '612345678' })).success).toBe(false);
    expect((await describeAdminListing(ID, { notes: '  ', textMode: 'corrected', sellerPhone: '612345678' })).success).toBe(false);
    expect(db.submission.updateMany).not.toHaveBeenCalled();
  });
});

describe('ending a live listing', () => {
  it('cancels an event instead of marking it sold', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'EVENT', status: 'LIVE' });

    expect(await markAdminListingSold(ID)).toEqual({ success: true, message: 'Evento cancelado' });
    expect(takeDown).toHaveBeenCalledWith(ID, 'CANCELLED');
  });

  it('marks anything else sold', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT', status: 'LIVE' });

    await markAdminListingSold(ID);
    expect(takeDown).toHaveBeenCalledWith(ID, 'SOLD');
  });

  it('does not end a listing that is no longer live', async () => {
    db.submission.findUnique.mockResolvedValue({ type: 'PRODUCT', status: 'SOLD' });

    expect(await markAdminListingSold(ID)).toEqual({ success: false, message: 'Este anuncio ya no está online' });
    expect(takeDown).not.toHaveBeenCalled();
  });

  it('hides only a live listing', async () => {
    db.submission.findUnique.mockResolvedValue({ status: 'LIVE' });
    expect((await hideAdminListing(ID)).success).toBe(true);
    expect(takeDown).toHaveBeenCalledWith(ID, 'HIDDEN');

    jest.mocked(takeDown).mockClear();
    db.submission.findUnique.mockResolvedValue({ status: 'SOLD' });
    expect((await hideAdminListing(ID)).success).toBe(false);
    expect(takeDown).not.toHaveBeenCalled();
  });
});
