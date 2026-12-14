import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// A page.published / page.unpublished refresh must be stale-while-revalidate on the tags only: a hard expire or a path
// refresh makes pages on routes with dynamicParams = false answer 404 until the next deploy.
const tagCalls: unknown[][] = [];
const pathCalls: string[] = [];
vi.mock('next/cache', () => ({
  revalidateTag: (...args: unknown[]) => tagCalls.push(args),
  revalidatePath: (path: string) => pathCalls.push(path),
}));
vi.mock('@/data', () => ({ forgetCatalogue: () => undefined }));

const SECRET = 'test-secret';
async function send(payload: object) {
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const signature = `sha256=${createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex')}`;
  const { POST } = await import('../src/app/api/revalidate/route');
  return POST(new Request('https://site.test/api/revalidate', { method: 'POST', body, headers: { 'x-mbr-timestamp': timestamp, 'x-mbr-signature': signature } }));
}

beforeEach(() => {
  tagCalls.length = 0;
  pathCalls.length = 0;
  process.env.REVALIDATE_SECRET = SECRET;
});

describe('POST /api/revalidate for SEO pages', () => {
  for (const event of ['page.published', 'page.unpublished']) {
    it(`${event}: page tags stale-while-revalidate, list tag expired, no path refresh`, async () => {
      const res = await send({ event, tags: ['page:landing:a-page', 'pages:key'], paths: ['/a-page', '/sitemap.xml'] });
      expect(res.status).toBe(200);
      expect(tagCalls).toEqual([['page:landing:a-page', 'max'], ['pages:key', { expire: 0 }]]); // the list may expire at once; page tags never do
      expect(pathCalls).toEqual([]);
    });
  }

  it('an unsigned call touches nothing', async () => {
    const { POST } = await import('../src/app/api/revalidate/route');
    const res = await POST(new Request('https://site.test/api/revalidate', { method: 'POST', body: '{"event":"page.published","tags":["page:x:y"]}' }));
    expect(res.status).toBe(401);
    expect(tagCalls).toEqual([]);
  });

  it('posts keep their existing behaviour (hard expire, then the paths)', async () => {
    await send({ event: 'post.published', tags: ['posts'], paths: ['/blog'] });
    expect(tagCalls).toEqual([['posts', { expire: 0 }]]);
    expect(pathCalls).toEqual(['/blog']);
  });
});
