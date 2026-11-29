import { prisma } from '@/db/prisma';
import { sendText } from '@/lib/whatsapp-cloud/client';
import { enableListing, publishByAdmin, publishPaidByAdmin, publishScheduledListings, renewPaidByAdmin } from '@/lib/marketplace/publish';
import { deleteEmptyDrafts, expireListings, moveRepeatingEvents } from '@/lib/marketplace/expiry';
import { RELISTABLE } from '@/lib/marketplace/config';

jest.mock('@/db/prisma', () => {
  const submission = { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn(), count: jest.fn(async () => 0) };
  const product = { create: jest.fn(), delete: jest.fn(async () => ({})), deleteMany: jest.fn(async () => ({ count: 0 })), updateMany: jest.fn(async () => ({ count: 1 })) };
  const listingFee = { create: jest.fn() };
  const mercadillo = { findMany: jest.fn(async () => []) };
  return {
    prisma: {
      submission,
      product,
      listingFee,
      mercadillo,
      $transaction: jest.fn((run: (tx: unknown) => unknown) => run({ submission, product, listingFee, mercadillo })),
    },
  };
});
jest.mock('@/lib/whatsapp-cloud/client', () => ({ sendText: jest.fn(async () => {}) }));
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('@/lib/places', () => ({ getDefaultPlaceId: jest.fn(async () => 'place-corralejo') }));

const db = prisma as unknown as {
  submission: Record<'findUnique' | 'findFirst' | 'findMany' | 'update' | 'updateMany' | 'deleteMany' | 'count', jest.Mock>;
  product: Record<'create' | 'delete' | 'deleteMany' | 'updateMany', jest.Mock>;
  listingFee: Record<'create', jest.Mock>;
};

const SUBMISSION = {
  id: 'abcdef12-0000-4000-8000-000000000000',
  status: 'AWAITING_PAYMENT',
  plan: 'big',
  title: 'Bici de paseo',
  description: 'Bici cómoda.',
  translations: { en: { title: 'City bike', description: 'Comfy bike.' } },
  price: '70.00',
  images: ['https://utfs.io/f/bike.jpg'],
  rawImages: [],
  hasContactConsent: true,
  crossPostFacebook: true,
  crossPostWallapop: false,
  sellerId: 'seller-1',
  payToken: '0b1f5a7e-2c4d-4e6f-8a9b-0c1d2e3f4a5b',
  seller: { waId: '34600111222', name: 'Ana' },
};

beforeEach(() => {
  jest.clearAllMocks();
  db.submission.findUnique.mockResolvedValue(SUBMISSION);
  db.submission.updateMany.mockResolvedValue({ count: 1 });
  db.product.create.mockResolvedValue({ id: 'product-1', slug: 'bici-de-paseo-abcdef' });
});

describe('a paid listing going live', () => {
  const agreed = { ...SUBMISSION, consentAt: new Date('2026-10-28T09:00:00Z') };
  const FEE = { method: 'bizum' as const, amount: '10.00' };

  beforeEach(() => {
    db.submission.findFirst.mockResolvedValue(agreed);
    db.submission.update.mockResolvedValue(agreed);
  });

  it('turns it into a featured product with the seller contact', async () => {
    expect(await publishPaidByAdmin(SUBMISSION.id, 'big', FEE)).toBe('published');

    expect(db.product.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        // A listing from before places goes to the first live place.
        placeId: 'place-corralejo',
        name: 'Bici de paseo',
        slug: 'bici-de-paseo-abcdef',
        description: 'Bici cómoda.',
        translations: { en: { name: 'City bike', description: 'Comfy bike.' } },
        isFeatured: true,
        contactPhone: '+34600111222',
        stock: 1,
      }),
    });
    expect(sendText).toHaveBeenCalledWith('34600111222', expect.stringContaining('online'));
  });

  it('publishes only once when two taps arrive together', async () => {
    db.submission.updateMany.mockResolvedValue({ count: 0 });

    await publishPaidByAdmin(SUBMISSION.id, 'big', FEE);
    expect(db.product.create).not.toHaveBeenCalled();
  });
});

describe('publishByAdmin', () => {
  it('sends no message when the admin confirmed the OK, the person already knows', async () => {
    db.submission.update.mockResolvedValue({ ...SUBMISSION, status: 'IN_REVIEW', createdByAdmin: true, consentSource: 'admin-confirmed' });

    await publishByAdmin(SUBMISSION.id, 'normal');

    expect(db.product.create).toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  it('publishes a listing under review without payment, with the chosen plan', async () => {
    db.submission.update.mockResolvedValue({ ...SUBMISSION, status: 'IN_REVIEW', plan: 'normal', createdByAdmin: true });

    expect(await publishByAdmin(SUBMISSION.id, 'normal')).toEqual({ id: 'product-1', slug: 'bici-de-paseo-abcdef' });

    expect(db.submission.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SUBMISSION.id, status: { in: ['IN_REVIEW', 'AWAITING_PAYMENT'] } } })
    );
    expect(db.product.create).toHaveBeenCalledWith({ data: expect.objectContaining({ isFeatured: false }) });
  });

  it("keeps the admin's \"Online hasta\" for the first period, else LISTING_DAYS", async () => {
    const chosen = new Date(Date.now() + 10 * 86_400_000);
    db.submission.update.mockResolvedValue({ ...SUBMISSION, status: 'IN_REVIEW', plan: 'normal', createdByAdmin: true, paidAt: null, expiresAt: chosen });
    await publishByAdmin(SUBMISSION.id, 'normal');
    expect(db.submission.updateMany.mock.calls.at(-1)[0].data.expiresAt).toEqual(chosen);
  });

  it('keeps an event online until its day is over, however far away it is', async () => {
    const startsAt = new Date('2027-08-14T21:00:00Z');
    db.submission.update.mockResolvedValue({ ...SUBMISSION, status: 'IN_REVIEW', type: 'EVENT', startsAt, plan: 'normal', createdByAdmin: true, paidAt: null });
    await publishByAdmin(SUBMISSION.id, 'normal');
    // 14 August ends at midnight on the island (UTC+1 in summer).
    expect(db.submission.updateMany.mock.calls.at(-1)[0].data.expiresAt).toEqual(new Date('2027-08-14T23:00:00Z'));
  });

  it('gives a listing of a "Solo aquí" selección no end, whatever "Online hasta" said', async () => {
    db.submission.count.mockResolvedValueOnce(1);
    db.submission.update.mockResolvedValue({ ...SUBMISSION, status: 'IN_REVIEW', plan: 'normal', createdByAdmin: true, paidAt: null, expiresAt: new Date(Date.now() + 86_400_000) });
    await publishByAdmin(SUBMISSION.id, 'normal');
    expect(db.submission.updateMany.mock.calls.at(-1)[0].data.expiresAt).toBeNull();
    expect(db.product.create.mock.calls.at(-1)[0].data.expiresAt).toBeNull();
  });
});

describe('publishScheduledListings', () => {
  const NOW = new Date('2026-11-21T00:05:00Z');
  const waiting = { ...SUBMISSION, status: 'IN_REVIEW', plan: 'normal', createdByAdmin: true, autoPublish: true, consentAt: null, type: 'PRODUCT', startsAt: null, seller: { waId: 'baifo' } };

  it('asks only for listings waiting for a day that has come', async () => {
    db.submission.findMany.mockResolvedValue([]);
    await publishScheduledListings(NOW);
    expect(db.submission.findMany.mock.calls.at(-1)[0].where).toEqual({ status: 'IN_REVIEW', autoPublish: true, publishAt: { lte: NOW } });
  });

  it("puts each one online, also a missed night's, and leaves one still lacking the person's OK", async () => {
    const missed = { ...waiting, id: 'missed', publishAt: new Date('2026-11-20T00:00:00Z') };
    const today = { ...waiting, id: 'today', publishAt: new Date('2026-11-21T00:00:00Z') };
    const noOk = { ...waiting, id: 'no-ok', publishAt: new Date('2026-11-21T00:00:00Z'), seller: { waId: '34600111222' } };
    db.submission.findMany.mockResolvedValue([missed, today, noOk]);
    db.submission.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ ...waiting, id: where.id }));

    expect(await publishScheduledListings(NOW)).toEqual({ published: 2 });
    // publishByAdmin's own update, the one that sets the plan; going live updates the listing once more.
    expect(db.submission.update.mock.calls.filter(([call]) => call.data.plan).map(([call]) => call.where.id)).toEqual(['missed', 'today']);
  });
});

describe('publishPaidByAdmin', () => {
  const CASH = { method: 'cash' as const, amount: '5.00', recordedBy: 'jose@example.com' };

  it('refuses a listing with the person\'s number until they agreed to show it', async () => {
    db.submission.findFirst.mockResolvedValue({ ...SUBMISSION, consentAt: null });

    expect(await publishPaidByAdmin(SUBMISSION.id, 'normal', CASH)).toBe('no-consent');
    expect(db.product.create).not.toHaveBeenCalled();
    expect(db.listingFee.create).not.toHaveBeenCalled();
  });

  it('books the fee and publishes once the person agreed', async () => {
    const agreed = { ...SUBMISSION, consentAt: new Date('2026-10-28T09:00:00Z'), payCode: 'BAIFO-7Q2K' };
    db.submission.findFirst.mockResolvedValue(agreed);
    db.submission.update.mockResolvedValue({ ...agreed, plan: 'normal' });

    expect(await publishPaidByAdmin(SUBMISSION.id, 'normal', CASH)).toBe('published');

    expect(db.listingFee.create).toHaveBeenCalledWith({
      data: { submissionId: SUBMISSION.id, title: 'Bici de paseo', method: 'cash', amount: '5.00', payCode: 'BAIFO-7Q2K', recordedBy: 'jose@example.com' },
    });
    expect(db.product.create).toHaveBeenCalledWith({ data: expect.objectContaining({ contactPhone: '+34600111222', isFeatured: false }) });
  });

  it('publishes Baifo\'s own listings without asking for consent', async () => {
    const house = { ...SUBMISSION, consentAt: null, seller: { waId: 'baifo', name: null } };
    db.submission.findFirst.mockResolvedValue(house);
    db.submission.update.mockResolvedValue(house);

    expect(await publishPaidByAdmin(SUBMISSION.id, 'big', { method: 'bizum', amount: '10.00' })).toBe('published');
  });
});

describe('expireListings', () => {
  it('takes ended listings down and reminds those ending within a week once', async () => {
    const now = new Date('2026-10-23T10:00:00Z');
    db.submission.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...SUBMISSION, id: 'old', status: 'LIVE' }])
      .mockResolvedValueOnce([{ ...SUBMISSION, id: 'soon', status: 'LIVE', expiresAt: new Date('2026-10-27T10:00:00Z') }]);
    db.submission.update.mockImplementation(async ({ where }) => ({ id: where.id, productId: `product-${where.id}` }));
    db.submission.updateMany.mockResolvedValueOnce({ count: 0 });

    expect(await expireListings(now)).toEqual({ moved: 0, finished: 0, expired: 1, unpaid: 0, reminded: 1 });
    // Events end by themselves: never a reminder to renew them.
    expect(db.submission.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({ type: { not: 'EVENT' } }) }));

    expect(db.submission.update).toHaveBeenCalledWith({ where: { id: 'old' }, data: { status: 'EXPIRED' } });
    expect(db.product.delete).toHaveBeenCalledWith({ where: { id: 'product-old' } });
    expect(db.submission.update).toHaveBeenCalledWith({ where: { id: 'soon' }, data: { remindedAt: now } });
    expect(sendText).toHaveBeenCalledWith('34600111222', expect.stringContaining('27/10/2026'));
    // Both messages link to the private page, where the listing is renewed.
    expect(sendText).toHaveBeenCalledTimes(2);
    for (const [, text] of (sendText as jest.Mock).mock.calls) expect(text).toContain(`/publicar/${SUBMISSION.payToken}`);
  });

  it('takes ended services down, which an admin published without a submission', async () => {
    const now = new Date('2026-10-23T10:00:00Z');
    db.submission.findMany.mockResolvedValue([]);
    db.product.deleteMany.mockResolvedValueOnce({ count: 2 });
    db.submission.updateMany.mockResolvedValueOnce({ count: 0 });

    expect(await expireListings(now)).toEqual({ moved: 0, finished: 0, expired: 2, unpaid: 0, reminded: 0 });

    expect(db.product.deleteMany).toHaveBeenCalledWith({ where: { type: 'SERVICE', submission: null, expiresAt: { lte: now } } });
  });
});

describe('deleteEmptyDrafts', () => {
  it('deletes drafts left without photo or text for a week, and nothing else', async () => {
    const now = new Date('2026-11-29T06:00:00Z');
    db.submission.deleteMany.mockResolvedValueOnce({ count: 83 });

    expect(await deleteEmptyDrafts(now)).toBe(83);

    expect(db.submission.deleteMany).toHaveBeenCalledWith({
      where: {
        status: 'COLLECTING',
        updatedAt: { lt: new Date('2026-11-22T06:00:00Z') },
        mediaIds: { isEmpty: true },
        rawImages: { isEmpty: true },
        images: { isEmpty: true },
        rawText: '',
        title: null,
        originalTitle: null,
        description: null,
      },
    });
  });
});

describe('past events', () => {
  it('finish the day after their date, without a message, while today\'s event stays online', async () => {
    const now = new Date('2026-10-23T10:00:00Z');
    db.submission.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'yesterday', startsAt: new Date('2026-10-22T20:00:00Z') },
        { id: 'this-morning', startsAt: new Date('2026-10-23T08:00:00Z') },
      ])
      .mockResolvedValue([]);
    db.submission.update.mockImplementation(async ({ where }) => ({ id: where.id, productId: `product-${where.id}` }));
    db.submission.updateMany.mockResolvedValueOnce({ count: 0 });

    expect(await expireListings(now)).toEqual({ moved: 0, finished: 1, expired: 0, unpaid: 0, reminded: 0 });

    expect(db.submission.findMany).toHaveBeenNthCalledWith(2, {
      where: { status: 'LIVE', type: 'EVENT', startsAt: { lt: now } },
      select: { id: true, startsAt: true },
    });
    expect(db.submission.update).toHaveBeenCalledWith({ where: { id: 'yesterday' }, data: { status: 'FINISHED' } });
    expect(db.submission.update).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'this-morning' } }));
    expect(db.product.delete).toHaveBeenCalledWith({ where: { id: 'product-yesterday' } });
    expect(sendText).not.toHaveBeenCalled();
  });
});

describe('repeating events', () => {
  const rule = { repeatFrequency: 'weekly', repeatStart: new Date('2026-10-15T19:00:00Z'), repeatWeekdays: [3], repeatMonthlyBy: null, repeatUntil: null };

  it('show their next date on the same listing, skipping a cancelled one', async () => {
    const now = new Date('2026-10-23T00:05:00Z');
    db.submission.findMany.mockResolvedValueOnce([
      { id: 'jam', productId: 'product-jam', expiresAt: new Date('2027-01-01T00:00:00Z'), ...rule, eventDateChanges: { '2026-10-29': null } },
    ]);

    expect(await moveRepeatingEvents(now)).toEqual({ moved: 1, finished: 0 });

    // 20:00 on the island in summer stays 20:00 in winter, an hour later in UTC terms.
    const next = new Date('2026-11-05T20:00:00Z');
    expect(db.submission.update).toHaveBeenCalledWith({ where: { id: 'jam' }, data: { startsAt: next } });
    expect(db.product.updateMany).toHaveBeenCalledWith({ where: { id: 'product-jam' }, data: { startsAt: next } });
    expect(db.product.delete).not.toHaveBeenCalled();
  });

  it('finish after their last date, without a message', async () => {
    const now = new Date('2026-10-23T00:05:00Z');
    db.submission.findMany.mockResolvedValueOnce([
      { id: 'jam', productId: 'product-jam', expiresAt: new Date('2027-01-01T00:00:00Z'), ...rule, repeatUntil: new Date('2026-10-22T00:00:00Z'), eventDateChanges: {} },
    ]);
    db.submission.update.mockImplementation(async ({ where }) => ({ id: where.id, productId: `product-${where.id}` }));

    expect(await moveRepeatingEvents(now)).toEqual({ moved: 0, finished: 1 });

    expect(db.submission.update).toHaveBeenCalledWith({ where: { id: 'jam' }, data: { status: 'FINISHED' } });
    expect(sendText).not.toHaveBeenCalled();
  });

  it('an event at the end of its period finishes instead of expiring, with no "renew it" message', async () => {
    const now = new Date('2026-10-23T10:00:00Z');
    db.submission.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...SUBMISSION, id: 'jam', type: 'EVENT', status: 'LIVE' }])
      .mockResolvedValue([]);
    db.submission.update.mockImplementation(async ({ where }) => ({ id: where.id, productId: `product-${where.id}` }));
    db.submission.updateMany.mockResolvedValueOnce({ count: 0 });

    expect(await expireListings(now)).toEqual({ moved: 0, finished: 1, expired: 0, unpaid: 0, reminded: 0 });

    expect(db.submission.update).toHaveBeenCalledWith({ where: { id: 'jam' }, data: { status: 'FINISHED' } });
    expect(sendText).not.toHaveBeenCalled();
  });
});

describe('unpaid listings', () => {
  it('expire UNPAID_LISTING_HOURS (48) after the link was sent unless the person said OK, keeping everything', async () => {
    const now = new Date('2026-10-23T10:00:00Z');
    db.submission.findMany.mockResolvedValue([]);
    db.submission.updateMany.mockResolvedValueOnce({ count: 3 });

    expect(await expireListings(now)).toEqual({ moved: 0, finished: 0, expired: 0, unpaid: 3, reminded: 0 });

    expect(db.submission.updateMany).toHaveBeenCalledWith({
      // Paid before the listing was made: with the OK it only waits for the admin.
      where: { status: 'AWAITING_PAYMENT', sentAt: { lte: new Date('2026-10-21T10:00:00Z') }, consentAt: null },
      data: { status: 'EXPIRED' },
    });
    expect(db.product.delete).not.toHaveBeenCalled();
  });
});

describe('enableListing', () => {
  it('puts a listing that was live online again from what it kept, for a new period', async () => {
    db.submission.findFirst.mockResolvedValue({ ...SUBMISSION, status: 'EXPIRED', paidAt: new Date('2026-07-01T10:00:00Z') });

    expect(await enableListing(SUBMISSION.id)).toBe('live');

    expect(db.submission.updateMany).toHaveBeenCalledWith({
      where: { id: SUBMISSION.id, status: { in: RELISTABLE } },
      data: expect.objectContaining({ status: 'LIVE', remindedAt: null, expiresAt: expect.any(Date) }),
    });
    expect(db.product.create).toHaveBeenCalledWith({ data: expect.objectContaining({ slug: 'bici-de-paseo-abcdef', images: SUBMISSION.images }) });
  });

  it('sends a listing that was never paid back to waiting for its payment', async () => {
    db.submission.findFirst.mockResolvedValue({ ...SUBMISSION, status: 'EXPIRED', paidAt: null });

    expect(await enableListing(SUBMISSION.id)).toBe('waiting');

    expect(db.submission.updateMany).toHaveBeenCalledWith({ where: { id: SUBMISSION.id, status: { in: RELISTABLE } }, data: { status: 'AWAITING_PAYMENT', sentAt: null } });
    expect(db.product.create).not.toHaveBeenCalled();
  });

  it.each(['SOLD', 'CANCELLED', 'HIDDEN'])('puts a paid %s listing online again', async (status) => {
    db.submission.findFirst.mockResolvedValue({ ...SUBMISSION, status, paidAt: new Date('2026-07-01T10:00:00Z') });

    expect(await enableListing(SUBMISSION.id)).toBe('live');
    expect(db.product.create).toHaveBeenCalled();
  });

  it('sends a rejected listing that was never paid to waiting for its payment', async () => {
    db.submission.findFirst.mockResolvedValue({ ...SUBMISSION, status: 'REJECTED', paidAt: null });

    expect(await enableListing(SUBMISSION.id)).toBe('waiting');
  });

  it('does nothing for a listing that is not offline', async () => {
    db.submission.findFirst.mockResolvedValue(null);

    expect(await enableListing(SUBMISSION.id)).toBeNull();
    expect(db.submission.updateMany).not.toHaveBeenCalled();
  });
});

describe('renewPaidByAdmin', () => {
  const BIZUM = { method: 'bizum' as const, amount: '5.00', recordedBy: 'jose@example.com' };
  const END = new Date('2026-11-01T10:00:00Z');
  const live = { ...SUBMISSION, status: 'LIVE', paidAt: new Date('2026-08-03T10:00:00Z'), expiresAt: END, productId: 'product-1', payCode: 'BAIFO-7Q2K' };
  const DAY = 24 * 60 * 60 * 1000;

  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-10-29T10:00:00Z'), doNotFake: ['nextTick', 'setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  it('keeps a live listing online LISTING_DAYS longer than its end and books the fee', async () => {
    db.submission.findFirst.mockResolvedValue(live);

    expect(await renewPaidByAdmin(SUBMISSION.id, BIZUM)).toBe('renewed');

    const expiresAt = new Date(END.getTime() + 90 * DAY);
    expect(db.submission.updateMany).toHaveBeenCalledWith({
      where: { id: SUBMISSION.id, status: 'LIVE', expiresAt: END },
      data: expect.objectContaining({ expiresAt, remindedAt: null, paymentProvider: 'Bizum' }),
    });
    expect(db.product.updateMany).toHaveBeenCalledWith({ where: { id: 'product-1' }, data: { expiresAt } });
    expect(db.listingFee.create).toHaveBeenCalledWith({
      data: { submissionId: SUBMISSION.id, title: 'Bici de paseo', method: 'bizum', amount: '5.00', payCode: 'BAIFO-7Q2K', recordedBy: 'jose@example.com' },
    });
    expect(db.product.create).not.toHaveBeenCalled();
    expect(sendText).toHaveBeenCalledWith('34600111222', expect.stringContaining('Renovado'));
  });

  it('counts from today when the end has already passed', async () => {
    db.submission.findFirst.mockResolvedValue({ ...live, expiresAt: new Date('2026-10-28T10:00:00Z') });

    await renewPaidByAdmin(SUBMISSION.id, BIZUM);

    expect(db.submission.updateMany.mock.calls[0][0].data.expiresAt).toEqual(new Date(Date.now() + 90 * DAY));
  });

  it('books nothing twice when the same payment is tapped again', async () => {
    db.submission.findFirst.mockResolvedValue(live);
    db.submission.updateMany.mockResolvedValue({ count: 0 });

    expect(await renewPaidByAdmin(SUBMISSION.id, BIZUM)).toBe('not-renewable');
    expect(db.listingFee.create).not.toHaveBeenCalled();
    expect(db.product.updateMany).not.toHaveBeenCalled();
  });

  it('brings a paid listing that ended back for a new period, with the fee', async () => {
    db.submission.findFirst.mockResolvedValue({ ...live, status: 'EXPIRED', productId: null });

    expect(await renewPaidByAdmin(SUBMISSION.id, { method: 'cash', amount: '5.00' })).toBe('renewed');

    expect(db.submission.updateMany).toHaveBeenCalledWith({
      where: { id: SUBMISSION.id, status: { in: ['EXPIRED'] } },
      data: expect.objectContaining({ status: 'LIVE', paymentProvider: 'Efectivo' }),
    });
    expect(db.product.create).toHaveBeenCalled();
    expect(db.listingFee.create).toHaveBeenCalledWith({ data: expect.objectContaining({ method: 'cash', amount: '5.00' }) });
  });

  it('only renews listings that were paid before and are live or ended', async () => {
    db.submission.findFirst.mockResolvedValue(null);

    expect(await renewPaidByAdmin(SUBMISSION.id, BIZUM)).toBe('not-renewable');
    expect(db.submission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: SUBMISSION.id, paidAt: { not: null }, status: { in: ['LIVE', 'EXPIRED'] } } })
    );
    expect(db.submission.updateMany).not.toHaveBeenCalled();
  });
});
