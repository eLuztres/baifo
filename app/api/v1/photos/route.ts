import type { NextRequest } from 'next/server';
import { apiCallerOf, toApiResponse, unauthorized } from '@/lib/api';
import { API_POSTS_PER_DAY } from '@/lib/constants';
import { API_PHOTO_TYPES, MAX_PHOTOS, PhotoError, storeApiPhoto } from '@/lib/marketplace/api-posts';
import { isRateLimited, type RateLimit } from '@/lib/rate-limit';

// Vercel takes request bodies up to 4.5 MB; the same limit here, so local tests behave like online. Bigger: send a link.
const MAX_UPLOAD_BYTES = 4.5 * 1024 * 1024;

// Enough for a full day of posts with all their photos.
const UPLOAD_LIMIT: RateLimit = { action: 'api-photo', max: API_POSTS_PER_DAY * MAX_PHOTOS, windowMs: 24 * 60 * 60 * 1000 };

/** A photo file as the body (Content-Type image/jpeg, png or webp): stored, its link comes back for a new post. */
export async function POST(request: NextRequest) {
  const caller = apiCallerOf(request.headers.get('authorization'));
  if (!caller) return unauthorized();
  const mimeType = request.headers.get('content-type')?.split(';')[0].trim() ?? '';
  if (!API_PHOTO_TYPES.includes(mimeType)) return toApiResponse({ success: false, message: 'A JPEG, PNG or WebP photo', code: 'invalid' });
  // Checked before reading, so a huge body is never held in memory.
  if (Number(request.headers.get('content-length') ?? 0) > MAX_UPLOAD_BYTES) return toApiResponse({ success: false, message: 'Over 4.5 MB: send a link to it instead', code: 'invalid' });
  const data = Buffer.from(await request.arrayBuffer());
  if (data.length > MAX_UPLOAD_BYTES) return toApiResponse({ success: false, message: 'Over 4.5 MB: send a link to it instead', code: 'invalid' });
  try {
    if (await isRateLimited(UPLOAD_LIMIT, caller)) return toApiResponse({ success: false, message: `The limit of ${UPLOAD_LIMIT.max} photos a day is reached`, code: 'limit' });
    return toApiResponse({ success: true, message: 'Stored', data: { url: await storeApiPhoto(data, mimeType) } }, 201);
  } catch (error) {
    if (error instanceof PhotoError) return toApiResponse({ success: false, message: `The photo is ${error.message}`, code: 'invalid' });
    console.error('[api] photo not stored', error);
    return toApiResponse({ success: false, message: 'The photo could not be stored', code: 'failed' });
  }
}
