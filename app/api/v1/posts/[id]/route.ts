import type { NextRequest } from 'next/server';
import { apiCallerOf, toApiResponse, unauthorized } from '@/lib/api';
import { getApiPost, setApiPostStatus } from '@/lib/marketplace/api-posts';

type RouteContext = { params: Promise<{ id: string }> };

/** A post the API made, by its id or its link's slug. */
export async function GET(request: NextRequest, { params }: RouteContext) {
  if (!apiCallerOf(request.headers.get('authorization'))) return unauthorized();
  return toApiResponse(await getApiPost((await params).id));
}

/** { "status": "SOLD" | "HIDDEN" } takes the post offline. */
export async function PATCH(request: NextRequest, { params }: RouteContext) {
  const caller = apiCallerOf(request.headers.get('authorization'));
  if (!caller) return unauthorized();
  return toApiResponse(await setApiPostStatus((await params).id, await request.json().catch(() => null), caller));
}
