import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

// Each app that may use the API has its own secret: API_KEYS="claude:<secret>,chatbow:<secret>". Short ones don't count.
const MIN_SECRET_LENGTH = 32;

export type ApiErrorCode = 'invalid' | 'not-found' | 'limit' | 'failed';

/** What every API call answers, as BPC does: success, a short message, and the data or an error code. */
export type ApiOutcome<T> = { success: true; message: string; data: T } | { success: false; message: string; code: ApiErrorCode };

const ERROR_STATUS: Record<ApiErrorCode, number> = { invalid: 400, 'not-found': 404, limit: 429, failed: 500 };

// Hashed first, so every comparison is the same length and takes the same time.
const digest = (value: string) => createHash('sha256').update(value).digest();

/** The app whose key came in "Authorization: Bearer <key>", or null. */
export function apiCallerOf(authorization: string | null, keys = process.env.API_KEYS ?? ''): string | null {
  const token = authorization?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) return null;
  const received = digest(token);
  let caller: string | null = null;
  for (const entry of keys.split(',')) {
    const separator = entry.indexOf(':');
    if (separator < 0) continue;
    const name = entry.slice(0, separator).trim();
    const secret = entry.slice(separator + 1).trim();
    if (!name || secret.length < MIN_SECRET_LENGTH) continue;
    if (timingSafeEqual(digest(secret), received)) caller = name;
  }
  return caller;
}

export const unauthorized = () =>
  NextResponse.json({ success: false, message: 'Unauthorized', code: 'unauthorized' }, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });

export const toApiResponse = <T,>(outcome: ApiOutcome<T>, okStatus = 200) =>
  NextResponse.json(outcome, { status: outcome.success ? okStatus : ERROR_STATUS[outcome.code] });
