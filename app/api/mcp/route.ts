import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { apiCallerOf, unauthorized, type ApiOutcome } from '@/lib/api';
import { LISTING_TYPES } from '@/lib/constants';
import { getEnabledLocales } from '@/lib/i18n-server';
import { apiPostShape, createApiPost, getApiPost, listApiPosts, setApiPostStatus } from '@/lib/marketplace/api-posts';

export const maxDuration = 120;

const toToolResult = <T,>(outcome: ApiOutcome<T>) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(outcome, null, 2) }],
  isError: !outcome.success,
});

/** Baifo's tools for AI apps (#807): the same functions as /api/v1/posts, run as the app whose key called. */
function baifoServer(caller: string) {
  const server = new McpServer({ name: 'baifo', version: '1.0.0' });
  server.registerTool(
    'create_post',
    {
      title: 'Create a Baifo post',
      description: `Publishes a post on Baifo as Baifo itself; it is online at once. Write title and description yourself in every shop language: ${getEnabledLocales().join(', ')}.`,
      inputSchema: apiPostShape,
    },
    async (input) => toToolResult(await createApiPost(input, caller))
  );
  server.registerTool(
    'list_posts',
    { title: "List Baifo's API posts", description: 'The posts made through this API that are online, newest first.', inputSchema: { type: z.enum(LISTING_TYPES).optional() } },
    async ({ type }) => toToolResult(await listApiPosts(type))
  );
  server.registerTool(
    'get_post',
    { title: 'Get a Baifo post', description: 'A post made through this API, by its id or the slug in its link.', inputSchema: { idOrSlug: z.string() } },
    async ({ idOrSlug }) => toToolResult(await getApiPost(idOrSlug))
  );
  server.registerTool(
    'set_post_status',
    {
      title: 'Take a Baifo post offline',
      description: 'Takes an online post made through this API down as SOLD or HIDDEN; an admin can put it back online.',
      inputSchema: { id: z.string(), status: z.enum(['SOLD', 'HIDDEN']) },
    },
    async ({ id, status }) => toToolResult(await setApiPostStatus(id, { status }, caller))
  );
  return server;
}

// Stateless: a new server for each request, answered as plain JSON with no open stream, which suits serverless.
export async function POST(request: Request) {
  const caller = apiCallerOf(request.headers.get('authorization'));
  if (!caller) return unauthorized();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await baifoServer(caller).connect(transport);
  return transport.handleRequest(request);
}
