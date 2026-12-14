import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PagesSnapshotSchema } from '../src/lib/content/page-types';
import { SnapshotSchema } from '../src/lib/content/types';

// Outage rules for SEO pages: on the live site an API that cannot be used means the saved copy (snapshot, then files), and
// the page is kept for one minute only (a fetch with revalidate 60, fallback.ts); during `next build` it falls back to the
// snapshot and the files; a build must not ask the API for single pages at all.
vi.setConfig({ testTimeout: 30_000 });

let snapshot = SnapshotSchema.parse({ generatedAt: null });
let draft = false;
vi.mock('next/headers', () => ({ draftMode: async () => ({ isEnabled: draft }), cookies: async () => ({ get: () => undefined }) }));
// A fake copy-file adapter, so the test is the same on every site: one project page with copy.
const FILE_PAGE = { intro: ['Intro from the copy file'], abovePaymentPlan: [], faqs: [] };
vi.mock('../src/lib/content/page-files', () => ({
  fileIndex: () => [{ kind: 'project', target: 'sample-project', path: '/projects/sample-project', name: 'Sample', title: 'Sample', publishedAt: null, updatedAt: null }],
  fileSitePage: (kind: string, target: string) => (kind === 'project' && target === 'sample-project' ? FILE_PAGE : null),
  fileMeta: () => ({}),
}));
vi.mock('../src/lib/content/snapshot', () => ({ readSnapshot: () => snapshot, snapshotHasContent: () => false }));
/** The tags each cached call gave the page being made (pages.ts tagWhileBuilding); `cacheMissing` acts like a call outside Next.js. */
const tagged: string[][] = [];
let cacheMissing = false;
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>, _key: string[], options?: { tags?: string[] }) => async () => {
    if (cacheMissing) throw new Error('Invariant: incrementalCache missing in unstable_cache');
    tagged.push(options?.tags ?? []);
    return fn();
  },
}));

const env = process.env as Record<string, string | undefined>;
const calls: string[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const NOT_FOUND = (siteHasPages: boolean) => ({ error: { code: 'not_found', message: 'x', details: { code: 'not_found', siteHasPages } } });

const live = () => { env.NODE_ENV = 'production'; delete env.NEXT_PHASE; };
const building = () => { env.NODE_ENV = 'production'; env.NEXT_PHASE = 'phase-production-build'; };
/** The "keep this page a minute" calls (fallback.ts): their revalidate and tags, recorded before any answer. */
const kept: { revalidate: unknown; tags: string[] }[] = [];
type Init = { next?: { revalidate?: unknown; tags?: string[] } };
const note = (input: string, init?: Init) => {
  if (String(input).endsWith('/v1/health')) kept.push({ revalidate: init?.next?.revalidate, tags: init?.next?.tags ?? [] });
};
const api = (handler: (url: URL) => Response | Promise<Response>) =>
  vi.stubGlobal('fetch', async (input: string, init?: Init) => { note(input, init); const url = new URL(input); calls.push(`${url.pathname}${url.search}`); return handler(url); });
const down = () => vi.stubGlobal('fetch', async (input: string, init?: Init) => { note(input, init); calls.push(String(input)); throw new Error('connection refused'); });

const load = async () => {
  const files = await import('../src/lib/content/page-files');
  const pages = await import('../src/lib/content/pages');
  const landing = files.fileIndex()[0]!;
  const schema = pages.ProjectEditorialSchema;
  /** Changes one visible string so the source of a page can be told apart. */
  const mark = (content: unknown, text: string) => ({ ...(content as object), intro: [text] });
  const shown = (content: unknown) => (content as { intro: string[] }).intro[0];
  return { files, landing, schema, mark, shown, ...pages, ...(await import('../src/lib/content/site-pages')) };
};

beforeEach(() => {
  vi.resetModules();
  calls.length = 0;
  kept.length = 0;
  tagged.length = 0;
  cacheMissing = false;
  env.CONTENT_API_URL = 'https://api.example.com';
  env.CONTENT_SITE_KEY = 'pk_x';
  snapshot = SnapshotSchema.parse({ generatedAt: null });
  draft = false;
});
afterEach(() => vi.unstubAllGlobals());

describe('on the live site an unusable API means the saved copy, kept for one minute', () => {
  it('unreachable, 5xx and an unreadable 200: the page, the list and the titles come from the saved copy, never an error', async () => {
    live();
    for (const stub of [down, () => api(() => json({ error: 'boom' }, 503)), () => api(() => new Response('<html>not json</html>', { status: 200 }))]) {
      stub();
      vi.resetModules();
      kept.length = 0;
      const m = await load();
      expect(m.shown(await m.getSitePage(m.landing.kind, m.landing.target, m.schema))).toBe('Intro from the copy file');
      expect((await m.getPageIndex()).source).toBe('files');
      expect(await m.getPageMeta('/')).toBeNull();
      // Each fallback caps the page at a minute, tagged so a publish in the desk replaces it at once.
      expect(kept.length).toBeGreaterThanOrEqual(3);
      expect(kept.every((k) => k.revalidate === 60)).toBe(true);
      expect(kept.some((k) => k.tags.includes(m.pageTag(m.landing.kind, m.landing.target)))).toBe(true);
    }
  });

  it('prefers the snapshot over the files when the API fails', async () => {
    live();
    const { landing, files, mark } = await load();
    const content = mark(files.fileSitePage(landing.kind, landing.target), 'From the snapshot');
    snapshot = SnapshotSchema.parse({
      pages: PagesSnapshotSchema.parse({ index: [landing], items: { [`${landing.kind}:${landing.target}`]: { kind: landing.kind, target: landing.target, path: landing.path, content } } }),
      generatedAt: null,
    });
    down();
    vi.resetModules();
    const m = await load();
    expect(m.shown(await m.getSitePage(landing.kind, landing.target, m.schema))).toBe('From the snapshot');
  });

  it('is never short-circuited: a good answer right after a failure is used', async () => {
    live();
    let failing = true;
    const { landing, files, mark } = await load();
    const content = mark(files.fileSitePage(landing.kind, landing.target), 'From the desk');
    api(() => (failing ? json({ error: 'x' }, 500) : json({ kind: landing.kind, target: landing.target, path: landing.path, content })));
    const m = await load();
    expect(m.shown(await m.getSitePage(m.landing.kind, m.landing.target, m.schema))).toBe('Intro from the copy file');
    failing = false;
    expect(m.shown(await m.getSitePage(landing.kind, landing.target, m.schema))).toBe('From the desk');
  });

  it('an address the saved list does not know is an error, not a 404 (it may have been published since the deploy)', async () => {
    live();
    down();
    const m = await load();
    expect((await m.getPageIndex()).stale).toBe(true);
    await expect(m.getLanding('published-after-the-deploy')).rejects.toThrow(/pages_api_list_unavailable/);
  });

  it("a 404 that says nothing about the site (the host's own page) is a failure: saved copy, kept a minute", async () => {
    live();
    api(() => new Response('<html>Not Found</html>', { status: 404 }));
    kept.length = 0;
    const m = await load();
    expect(m.shown(await m.getSitePage(m.landing.kind, m.landing.target, m.schema))).toBe('Intro from the copy file');
    expect((await m.getPageIndex()).stale).toBe(true);
    expect(kept.length).toBeGreaterThanOrEqual(2);
  });

  it('the saved list stays final during an outage: a page it does not list does not come back from the copy files', async () => {
    live();
    const { landing } = await load();
    const other = { ...landing, target: 'another-page', path: '/another-page' };
    snapshot = SnapshotSchema.parse({ generatedAt: null, pages: PagesSnapshotSchema.parse({ index: [other] }) });
    down();
    vi.resetModules();
    const m = await load();
    expect(await m.getSitePage(landing.kind, landing.target, m.schema)).toBeNull();
  });

  it('a page made from a good answer is not shortened', async () => {
    live();
    const { landing, files } = await load();
    const content = files.fileSitePage(landing.kind, landing.target);
    api((url) => (url.pathname === '/v1/public/page' ? json({ kind: landing.kind, target: landing.target, path: landing.path, content }) : json({ items: [] })));
    kept.length = 0;
    const m = await load();
    expect(await m.getSitePage(landing.kind, landing.target, m.schema)).toBeTruthy();
    expect(kept).toEqual([]);
  });

  it('a 404 still means: siteHasPages true = no page, false = the saved copy and the files', async () => {
    live();
    const { landing } = await load();
    api(() => json(NOT_FOUND(true), 404));
    let m = await load();
    expect(await m.getSitePage(landing.kind, landing.target, m.schema)).toBeNull();
    vi.resetModules();
    api(() => json(NOT_FOUND(false), 404));
    m = await load();
    expect(await m.getSitePage(landing.kind, landing.target, m.schema)).toBeTruthy();
  });
});

describe('during the build a backend outage falls back and single pages never use the API', () => {
  it('falls back to the files for the list, the titles and a page when the API is down', async () => {
    building();
    down();
    const { getPageIndex, getPageMeta, getSitePage, schema, landing } = await load();
    expect((await getPageIndex()).source).toBe('files');
    expect(await getPageMeta('/no-such-page')).toBeNull();
    expect(await getSitePage(landing.kind, landing.target, schema)).toBeTruthy();
  });

  it('reads single pages from the snapshot and the files, never from the API', async () => {
    building();
    const { landing, files, mark } = await load();
    const content = mark(files.fileSitePage(landing.kind, landing.target), 'From the snapshot');
    snapshot = SnapshotSchema.parse({
      pages: PagesSnapshotSchema.parse({ index: [landing], items: { [`${landing.kind}:${landing.target}`]: { kind: landing.kind, target: landing.target, path: landing.path, content } } }),
      generatedAt: null,
    });
    api(() => json({ error: 'should not be asked' }, 500));
    vi.resetModules();
    const m = await load();
    expect(m.shown(await m.getSitePage(landing.kind, landing.target, m.schema))).toBe('From the snapshot');
    expect(await m.getSitePage(landing.kind, 'a-page-the-snapshot-list-does-not-have', m.schema)).toBeNull();
    expect(calls.filter((c) => c.startsWith('/v1/public/page?'))).toEqual([]);
  });

  it('uses the files when there is no snapshot, with no per-page API call', async () => {
    building();
    api(() => json({ items: [] }));
    const { getSitePage, schema, landing } = await load();
    expect(await getSitePage(landing.kind, landing.target, schema)).toBeTruthy();
    expect(calls.filter((c) => c.startsWith('/v1/public/page?'))).toEqual([]);
  });
});

describe('a page made during the build carries the same tags as one made on the live site', () => {
  it('a single page read from the saved copy is tagged page:<kind>:<target>, with no API call', async () => {
    building();
    api(() => json({ error: 'should not be asked' }, 500));
    const { getSitePage, schema, landing, pageTag } = await load();
    expect(await getSitePage(landing.kind, landing.target, schema)).toBeTruthy();
    expect(tagged).toContainEqual([pageTag(landing.kind, landing.target)]);
    expect(calls.filter((c) => c.startsWith('/v1/public/page?'))).toEqual([]);
  });

  it('a page that does not exist is tagged too, so publishing it later replaces the 404', async () => {
    building();
    api(() => json({ items: [] }));
    const { getSitePage, schema, pageTag } = await load();
    expect(await getSitePage('landing', 'not-published-yet', schema)).toBeNull();
    expect(tagged).toContainEqual([pageTag('landing', 'not-published-yet')]);
  });

  it('while the API is skipped after a failure, the list and the titles still get their tags', async () => {
    building();
    down();
    const { getPageIndex, getPageMeta, pageMetaTag } = await load();
    await getPageIndex(); // fails: the API is skipped for the next ten seconds
    await getPageMeta('/');
    expect(tagged).toContainEqual([pageMetaTag()]);
  });

  it('the live site tags pages through the fetch itself, not the cached call', async () => {
    live();
    const { getSitePage, schema, landing } = await load();
    api(() => json({ kind: landing.kind, target: landing.target, path: landing.path, content: FILE_PAGE }));
    expect(await getSitePage(landing.kind, landing.target, schema)).toBeTruthy();
    expect(tagged).toEqual([]);
  });

  it('a missing cache (a script, a test) never breaks a page', async () => {
    building();
    cacheMissing = true;
    const { getSitePage, schema, landing } = await load();
    expect(await getSitePage(landing.kind, landing.target, schema)).toBeTruthy();
  });
});

describe('an unknown landing address is a 404 without a per-slug API call, from every list source', () => {
  it('files list', async () => {
    live();
    api((url) => (url.pathname === '/v1/public/pages' ? json({ items: [] }) : json(NOT_FOUND(false), 404)));
    const { getLanding } = await load();
    expect(await getLanding('no-such-page')).toBeNull();
    expect(calls.filter((c) => c.startsWith('/v1/public/page?'))).toEqual([]);
  });

  it('snapshot list', async () => {
    live();
    const entry = { kind: 'landing', target: 'a-saved-landing', path: '/a-saved-landing', name: 'x', title: 'x' };
    snapshot = SnapshotSchema.parse({ generatedAt: null, pages: PagesSnapshotSchema.parse({ index: [entry] }) });
    api((url) => (url.pathname === '/v1/public/pages' ? json({ items: [] }) : json(NOT_FOUND(false), 404)));
    vi.resetModules();
    const { getLanding } = await load();
    expect(await getLanding('no-such-page')).toBeNull();
    expect(calls.filter((c) => c.startsWith('/v1/public/page?'))).toEqual([]);
  });

  it('a draft preview skips the check', async () => {
    live();
    draft = true;
    api((url) => (url.pathname === '/v1/public/pages' ? json({ items: [] }) : json(NOT_FOUND(false), 404)));
    const { getLanding } = await load();
    await getLanding('draft-only');
    expect(calls).not.toContain('/v1/public/pages'); // the list is not read in preview
  });
});

describe('preview redirect and tokens', () => {
  it('keeps only single-slash site paths', async () => {
    const { safeSitePath } = await import('../src/lib/content/page-preview');
    expect(safeSitePath('/projects/x?a=1')).toBe('/projects/x?a=1');
    for (const bad of ['//evil.com', '/\\evil.com', '\\evil.com', 'https://evil.com', '/a\\b', '/a b', 'javascript:1', '']) expect(safeSitePath(bad), bad).toBe('/');
  });

  it('{{constructor}} and other inherited names print nothing', async () => {
    const { buildTokenContext, fillTokens } = await import('../src/lib/content/tokens');
    const ctx = buildTokenContext([], [], 2027);
    expect(fillTokens('[{{constructor}}][{{area:constructor.projects}}][{{developer:constructor.priceFrom}}][{{project:constructor.priceFrom}}][{{year}}]', ctx)).toBe('[][][][][2027]');
  });
});

describe('a page title without a description', () => {
  it('is accepted (the page keeps its own description)', async () => {
    const { PageMetaSchema } = await import('../src/lib/content/page-types');
    expect(PageMetaSchema.safeParse({ title: 'a', description: '' }).success).toBe(true);
  });
});
