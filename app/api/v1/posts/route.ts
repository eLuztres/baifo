import type { NextRequest } from 'next/server';
import { apiCallerOf, toApiResponse, unauthorized } from '@/lib/api';
import { createApiPost, listApiPosts } from '@/lib/marketplace/api-posts';

export const maxDuration = 120;

/** The posts the API made that are online, newest first; ?type=EVENT for one type. */
export async function GET(request: NextRequest) {
  if (!apiCallerOf(request.headers.get('authorization'))) return unauthorized();
  return toApiResponse(await listApiPosts(request.nextUrl.searchParams.get('type')));
}

/** A new post of Baifo itself, online at once. */
export async function POST(request: NextRequest) {
  const caller = apiCallerOf(request.headers.get('authorization'));
  if (!caller) return unauthorized();
  return toApiResponse(await createApiPost(await request.json().catch(() => null), caller), 201);
}
