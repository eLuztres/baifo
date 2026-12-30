import { apiCallerOf } from '@/lib/api';

const CLAUDE_SECRET = 'c'.repeat(40);
const CHATBOW_SECRET = 'b:'.repeat(20);
const KEYS = `claude:${CLAUDE_SECRET}, chatbow:${CHATBOW_SECRET}`;

describe('apiCallerOf', () => {
  it('names the app whose key came', () => {
    expect(apiCallerOf(`Bearer ${CLAUDE_SECRET}`, KEYS)).toBe('claude');
    // A colon inside a secret is part of it.
    expect(apiCallerOf(`Bearer ${CHATBOW_SECRET}`, KEYS)).toBe('chatbow');
  });

  it('lets no one in without a known key', () => {
    expect(apiCallerOf(null, KEYS)).toBeNull();
    expect(apiCallerOf(`Bearer ${'x'.repeat(40)}`, KEYS)).toBeNull();
    expect(apiCallerOf(CLAUDE_SECRET, KEYS)).toBeNull();
    expect(apiCallerOf(`Basic ${CLAUDE_SECRET}`, KEYS)).toBeNull();
    expect(apiCallerOf(`Bearer ${CLAUDE_SECRET}`, '')).toBeNull();
  });

  it('ignores secrets too short to be safe, and entries without a name', () => {
    expect(apiCallerOf('Bearer short', 'claude:short')).toBeNull();
    expect(apiCallerOf(`Bearer ${CLAUDE_SECRET}`, `:${CLAUDE_SECRET}`)).toBeNull();
    expect(apiCallerOf(`Bearer ${CLAUDE_SECRET}`, CLAUDE_SECRET)).toBeNull();
  });
});
