import { prisma } from '@/db/prisma';
import { deleteListingFiles, uploadImage } from '@/lib/marketplace/media';
import { publishByAdmin, takeDown } from '@/lib/marketplace/publish';
import { createApiPost, setApiPostStatus } from '@/lib/marketplace/api-posts';

jest.mock('@/db/prisma', () => ({
  prisma: {
    seller: { upsert: jest.fn(async () => ({ id: 'seller-baifo' })) },
    submission: {
      create: jest.fn(async () => ({ id: 'abcdef12-0000-4000-8000-000000000000' })),
      count: jest.fn(async () => 0),
      delete: jest.fn(),
      deleteMany: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(async () => ({
        id: 'abcdef12-0000-4000-8000-000000000000',
        status: 'LIVE',
        type: 'EVENT',
        title: 'Concierto en la playa',
        startsAt: new Date('2099-12-20T18:00:00Z'),
        price: null,
        images: ['https://utfs.io/f/stage.jpg'],
        expiresAt: null,
        product: { slug: 'concierto-en-la-playa-abcdef' },
      })),
    },
  },
}));
jest.mock('@/lib/i18n-server', () => ({ getEnabledLocales: () => ['es', 'en'], getShopLocale: () => 'es' }));
jest.mock('@/lib/listing-log', () => ({ runAsListingActor: (_actor: unknown, work: () => unknown) => work() }));
jest.mock('@/lib/marketplace/media', () => ({ uploadImage: jest.fn(async () => 'https://abc.ufs.sh/f/copied.jpg'), deleteListingFiles: jest.fn(async () => undefined) }));
jest.mock('@/lib/marketplace/publish', () => ({ publishByAdmin: jest.fn(async () => ({ slug: 'concierto-en-la-playa-abcdef' })), takeDown: jest.fn() }));
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));

const db = prisma as unknown as {
  seller: Record<'upsert', jest.Mock>;
  submission: Record<'count' | 'create' | 'delete' | 'deleteMany' | 'findFirst' | 'findUniqueOrThrow', jest.Mock>;
};

const EVENT = {
  type: 'EVENT',
  texts: {
    es: { title: 'Concierto en la playa', description: 'Música al atardecer.' },
    en: { title: 'Concert on the beach', description: 'Music at sunset.' },
  },
  photos: ['https://utfs.io/f/stage.jpg'],
  startsAt: '2099-12-20T18:00',
};

const photoResponse = (type = 'image/jpeg', size = 3) => new Response(new Uint8Array(size), { headers: { 'content-type': type } });

describe('createApiPost', () => {
  beforeEach(() => jest.clearAllMocks());

  it('needs the texts in every shop language', async () => {
    const outcome = await createApiPost({ ...EVENT, texts: { es: EVENT.texts.es } }, 'claude');
    expect(outcome).toMatchObject({ success: false, code: 'invalid', message: 'texts: missing en' });
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it('needs an event to start on a day still to come', async () => {
    expect(await createApiPost({ ...EVENT, startsAt: undefined }, 'claude')).toMatchObject({ success: false, code: 'invalid' });
    expect(await createApiPost({ ...EVENT, startsAt: '2020-01-01T10:00' }, 'claude')).toMatchObject({ success: false, code: 'invalid' });
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it("puts the post online as Baifo's own, with the texts as given", async () => {
    const outcome = await createApiPost(EVENT, 'claude');
    expect(outcome).toMatchObject({ success: true, data: { slug: 'concierto-en-la-playa-abcdef' } });
    expect(db.seller.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { waId: 'baifo' } }));
    const { data } = db.submission.create.mock.calls[0][0];
    expect(data).toMatchObject({
      sellerId: 'seller-baifo',
      status: 'IN_REVIEW',
      createdByAdmin: true,
      source: 'claude',
      usesAi: false,
      type: 'EVENT',
      title: 'Concierto en la playa',
      translations: { en: { title: 'Concert on the beach' } },
      images: ['https://utfs.io/f/stage.jpg'],
      // A free event: a set price of 0.
      price: 0,
      priceMode: 'FIXED',
    });
    expect(data.startsAt).toBeInstanceOf(Date);
    expect(publishByAdmin).toHaveBeenCalledWith('abcdef12-0000-4000-8000-000000000000', 'normal');
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('copies a photo from elsewhere into the shop storage first', async () => {
    const fetchMock = jest.fn(async () => photoResponse());
    global.fetch = fetchMock as unknown as typeof fetch;
    await createApiPost({ ...EVENT, photos: ['https://example.com/stage.jpg'] }, 'claude');
    expect(fetchMock).toHaveBeenCalledWith('https://example.com/stage.jpg', expect.anything());
    expect(db.submission.create.mock.calls[0][0].data.images).toEqual(['https://abc.ufs.sh/f/copied.jpg']);
  });

  it('tells which photo link is no photo, and makes nothing', async () => {
    global.fetch = jest.fn(async () => photoResponse('text/html')) as unknown as typeof fetch;
    expect(await createApiPost({ ...EVENT, photos: ['https://example.com/page'] }, 'claude')).toMatchObject({
      success: false,
      code: 'invalid',
      message: 'photos: https://example.com/page is not a JPEG, PNG or WebP photo',
    });
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it('shows no price on anything but an event for 0, as the admin does', async () => {
    await createApiPost({ ...EVENT, type: 'PRODUCT', startsAt: undefined, price: 0 }, 'claude');
    expect(db.submission.create.mock.calls[0][0].data).toMatchObject({ price: null, priceMode: 'NONE', startsAt: null });
  });

  it('refuses a date that does not exist, and an address on anything but an event', async () => {
    expect(await createApiPost({ ...EVENT, startsAt: '2099-02-31T10:00' }, 'claude')).toMatchObject({ code: 'invalid', message: 'startsAt: no such date or time' });
    expect(await createApiPost({ ...EVENT, type: 'SERVICE', startsAt: undefined, address: 'Lajares' }, 'claude')).toMatchObject({ code: 'invalid' });
  });

  it('uploads nothing when one of the links is bad', async () => {
    global.fetch = jest.fn(async (url: string) => (url.endsWith('gone.jpg') ? new Response(null, { status: 404 }) : photoResponse())) as unknown as typeof fetch;
    const outcome = await createApiPost({ ...EVENT, photos: ['https://example.com/a.jpg', 'https://example.com/gone.jpg'] }, 'claude');
    expect(outcome).toMatchObject({ code: 'invalid', message: 'photos: https://example.com/gone.jpg could not be downloaded' });
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('follows a redirect on https only, and stops at 10 MB', async () => {
    const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } });
    const fetchMock = jest.fn().mockResolvedValueOnce(redirectTo('http://169.254.169.254/x.jpg'));
    global.fetch = fetchMock as unknown as typeof fetch;
    const photos = ['https://example.com/a.jpg'];
    expect(await createApiPost({ ...EVENT, photos }, 'claude')).toMatchObject({ code: 'invalid' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(redirectTo('/b.jpg')).mockResolvedValueOnce(photoResponse());
    expect(await createApiPost({ ...EVENT, photos }, 'claude')).toMatchObject({ success: true });
    expect(fetchMock).toHaveBeenLastCalledWith('https://example.com/b.jpg', expect.anything());
    fetchMock.mockResolvedValueOnce(photoResponse('image/jpeg', 10 * 1024 * 1024 + 1));
    expect(await createApiPost({ ...EVENT, photos }, 'claude')).toMatchObject({ message: 'photos: https://example.com/a.jpg is over 10 MB' });
  });

  it('removes the uploaded photos when one upload or the publishing fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    global.fetch = jest.fn(async () => photoResponse()) as unknown as typeof fetch;
    const photos = ['https://example.com/a.jpg', 'https://example.com/b.jpg'];
    (uploadImage as jest.Mock).mockRejectedValueOnce(new Error('storage down'));
    expect(await createApiPost({ ...EVENT, photos }, 'claude')).toMatchObject({ code: 'failed' });
    expect(deleteListingFiles).toHaveBeenLastCalledWith(['https://abc.ufs.sh/f/copied.jpg']);
    (publishByAdmin as jest.Mock).mockResolvedValueOnce(null);
    expect(await createApiPost({ ...EVENT, photos }, 'claude')).toMatchObject({ code: 'failed' });
    expect(deleteListingFiles).toHaveBeenLastCalledWith(['https://abc.ufs.sh/f/copied.jpg', 'https://abc.ufs.sh/f/copied.jpg']);
  });

  it('still says online when only reading it back fails, so nobody posts it twice', async () => {
    db.submission.findUniqueOrThrow.mockRejectedValueOnce(new Error('db hiccup'));
    expect(await createApiPost(EVENT, 'claude')).toMatchObject({ success: true, data: { status: 'LIVE', slug: 'concierto-en-la-playa-abcdef' } });
    expect(deleteListingFiles).not.toHaveBeenCalled();
  });

  it('stops at 30 posts a day, before downloading anything', async () => {
    global.fetch = jest.fn() as unknown as typeof fetch;
    db.submission.count.mockResolvedValueOnce(30);
    expect(await createApiPost({ ...EVENT, photos: ['https://example.com/a.jpg'] }, 'claude')).toMatchObject({ success: false, code: 'limit' });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(db.submission.create).not.toHaveBeenCalled();
  });

  it('takes a post back when others made at the same moment used up the day', async () => {
    db.submission.count.mockResolvedValueOnce(29).mockResolvedValueOnce(31);
    expect(await createApiPost(EVENT, 'claude')).toMatchObject({ success: false, code: 'limit' });
    expect(db.submission.deleteMany).toHaveBeenCalledWith({ where: { id: 'abcdef12-0000-4000-8000-000000000000', productId: null } });
    expect(publishByAdmin).not.toHaveBeenCalled();
  });

  it('leaves no half-made post when the second count fails, and a storage error does not hide the limit', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    db.submission.count.mockResolvedValueOnce(0).mockRejectedValueOnce(new Error('db hiccup'));
    expect(await createApiPost(EVENT, 'claude')).toMatchObject({ code: 'failed' });
    expect(db.submission.deleteMany).toHaveBeenCalledTimes(1);
    db.submission.count.mockResolvedValueOnce(29).mockResolvedValueOnce(31);
    (deleteListingFiles as jest.Mock).mockRejectedValueOnce(new Error('storage down'));
    expect(await createApiPost(EVENT, 'claude')).toMatchObject({ code: 'limit' });
  });

  it('leaves no half-made post when going online fails', async () => {
    (publishByAdmin as jest.Mock).mockRejectedValueOnce(new Error('db down'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(await createApiPost(EVENT, 'claude')).toMatchObject({ success: false, code: 'failed' });
    expect(db.submission.deleteMany).toHaveBeenCalledWith({ where: { id: 'abcdef12-0000-4000-8000-000000000000', productId: null } });
  });
});

describe('setApiPostStatus', () => {
  const ID = 'abcdef12-0000-4000-8000-000000000000';

  it('never touches a post the API did not make, or one not online', async () => {
    db.submission.findFirst.mockResolvedValueOnce(null);
    expect(await setApiPostStatus(ID, { status: 'SOLD' }, 'claude')).toMatchObject({ success: false, code: 'not-found' });
    expect(db.submission.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ seller: { waId: 'baifo' }, source: { not: null }, status: 'LIVE' }) }));
    expect(takeDown).not.toHaveBeenCalled();
  });

  it('takes an online post of Baifo down', async () => {
    db.submission.findFirst.mockResolvedValueOnce({ id: ID }).mockResolvedValueOnce({ ...(await db.submission.findUniqueOrThrow()), status: 'SOLD' });
    expect(await setApiPostStatus(ID, { status: 'SOLD' }, 'claude')).toMatchObject({ success: true, data: { status: 'SOLD' } });
    expect(takeDown).toHaveBeenCalledWith(ID, 'SOLD');
  });

  it('only knows sold and hidden', async () => {
    expect(await setApiPostStatus(ID, { status: 'LIVE' }, 'claude')).toMatchObject({ success: false, code: 'invalid' });
  });
});
