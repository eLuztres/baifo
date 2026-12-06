import { timingSafeEqual } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { runAsListingActor } from '@/lib/listing-log';
import { hasTodaysDailySea, publishDailySea } from '@/lib/marketplace/daily-sea';
import { dailySeaSchema } from '@/lib/validators';

export const maxDuration = 120;

// The nightly GitHub job sends "Authorization: Bearer <DAILY_SEA_SECRET>".
function isAllowed(request: NextRequest) {
  if (!process.env.DAILY_SEA_SECRET) return false;
  const expected = Buffer.from(`Bearer ${process.env.DAILY_SEA_SECRET}`);
  const received = Buffer.from(request.headers.get('authorization') ?? '');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

/** Whether today's sea post is online already, so the job can skip making it. */
export async function GET(request: NextRequest) {
  if (!isAllowed(request)) return new NextResponse('Unauthorized', { status: 401 });
  return NextResponse.json({ done: await hasTodaysDailySea() });
}

/** Today's sea post goes online; yesterday's is deleted. */
export async function POST(request: NextRequest) {
  if (!isAllowed(request)) return new NextResponse('Unauthorized', { status: 401 });
  const parsed = dailySeaSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ status: 'invalid' }, { status: 400 });
  try {
    const outcome = await runAsListingActor({ type: 'system' }, () => publishDailySea(parsed.data));
    return NextResponse.json(outcome, { status: outcome.status === 'published' || outcome.status === 'exists' ? 200 : 422 });
  } catch (error) {
    console.error('[daily-sea] not published', error);
    return NextResponse.json({ status: 'failed' }, { status: 500 });
  }
}
