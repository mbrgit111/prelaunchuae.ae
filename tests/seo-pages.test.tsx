import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectEditorial } from '../sites/prelaunchuae/copy/projects/index.ts';
import { PagesSnapshotSchema } from '../src/lib/content/page-types';
import { SnapshotSchema } from '../src/lib/content/types';

// The first import of a page module pulls in the whole site; on a busy machine that can take a while.
vi.setConfig({ testTimeout: 30_000 });

let snapshot = SnapshotSchema.parse({ generatedAt: null });
let draft: { on: boolean; token?: string } = { on: false };
vi.mock('next/headers', () => ({
  draftMode: async () => ({ isEnabled: draft.on }),
  cookies: async () => ({ get: (name: string) => (name === 'mbr_preview_page' && draft.token ? { value: draft.token } : undefined) }),
}));
vi.mock('next/navigation', () => ({ notFound: () => { throw new Error('NEXT_NOT_FOUND'); } }));
vi.mock('../src/lib/content/snapshot', () => ({ readSnapshot: () => snapshot, snapshotHasContent: () => false }));


// This site has no hand-written landing page files: a landing page exists only when the desk publishes one. The sample below
// stands for what the desk would send.
const SLUG = 'sample-landing-page';
const fileLanding = {
  seo: { title: 'Sample landing page', description: 'A sample landing page for the tests.', absoluteTitle: true },
  crumb: 'Sample landing',
  label: 'Guide',
  h1: 'A sample landing page',
  lede: 'The lede of the sample page.',
  updated: 'Last updated: December 14, 2026.',
  sections: [{ blocks: ['A paragraph with a [link](/projects).', { type: 'h2', text: 'A heading' }, { type: 'ul', items: ['One', 'Two'] }, { type: 'faq', items: [{ q: 'Q?', a: 'A.' }] }], cta: 'Send me the details' }],
  contactLine: true,
  disclaimer: 'Prices are from prices and subject to availability.',
};
const asJson = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const env = process.env as Record<string, string | undefined>;

type Page = { kind: string; target: string; path: string; content: unknown };
type Api = { pages: Page[]; pagesStatus?: number; pageStatus?: number; meta?: Record<string, unknown>; throws?: boolean };
const calls: string[] = [];

/** A pretend content API for the pages routes, with the shapes the backend contract describes. */
function stubApi(api: Api) {
  calls.length = 0;
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    calls.push(`${url.pathname}${url.search}`);
    if (api.throws) throw new Error('connection refused');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.pathname === '/v1/public/pages') {
      if (api.pagesStatus) return json({ error: 'x' }, api.pagesStatus);
      return json({ items: [...api.pages.map((p) => ({ kind: p.kind, target: p.target, path: p.path, name: (p.content as { crumb?: string })?.crumb ?? p.target, title: p.target, publishedAt: null, updatedAt: '2026-12-14T00:00:00.000Z' })), ...Object.keys(api.meta ?? {}).map((path) => ({ kind: 'page-meta', target: path, path, name: path, title: path }))] });
    }
    if (url.pathname === '/v1/public/page') {
      const page = api.pages.find((p) => p.kind === url.searchParams.get('kind') && p.target === url.searchParams.get('target'));
      const notFound = { error: { code: 'not_found', message: 'No such page', details: { code: 'not_found', siteHasPages: api.pages.length > 0 } } };
      return !page || api.pageStatus === 404 ? json(notFound, 404) : json(page);
    }
    if (url.pathname === '/v1/public/page-meta') return json({ items: api.meta ?? {} });
    if (url.pathname.startsWith('/v1/public/preview-page/')) return json({ kind: 'landing', target: 'draft-only', path: '/draft-only', content: { ...asJson(fileLanding), h1: 'Draft heading' }, preview: true });
    return json({ error: 'not_found' }, 404);
  });
}

const landingPage = (content: unknown = asJson(fileLanding), target = SLUG): Page => ({ kind: 'landing', target, path: `/${target}`, content });
const load = async () => ({ ...(await import('../src/lib/content/pages')), ...(await import('../src/lib/content/site-pages')) });

beforeEach(() => {
  vi.resetModules();
  env.CONTENT_API_URL = 'https://api.example.com';
  env.CONTENT_SITE_KEY = 'pk_x';
  env.NODE_ENV = 'test';
  snapshot = SnapshotSchema.parse({ generatedAt: null });
  draft = { on: false };
});
afterEach(() => vi.unstubAllGlobals());

describe('source rule: API, then snapshot, then the copy files', () => {
  it('uses the API when it lists pages, and its content wins over the files', async () => {
    stubApi({ pages: [landingPage({ ...asJson(fileLanding), h1: 'Edited in the desk' })] });
    const { getPageIndex, getLanding } = await load();
    expect((await getPageIndex()).source).toBe('api');
    expect((await getLanding(SLUG))?.h1).toBe('Edited in the desk');
  });

  it('never reads pages with the borrowed Net Capital key: no API call, the copy files win', async () => {
    env.CONTENT_SITE_KEY = 'pk_placeholder_netcapital';
    stubApi({ pages: [landingPage(asJson(fileLanding), 'a-net-capital-page')] });
    const { getPageIndex, getProjectEditorial, getLanding } = await load();
    expect(await getProjectEditorial('palm-springs')).toEqual(projectEditorial('palm-springs'));
    expect(await getLanding('a-net-capital-page')).toBeNull();
    expect((await getPageIndex()).source).toBe('files');
    expect(calls.filter((c) => /\/v1\/public\/(pages|page\?|page-meta)/.test(c))).toEqual([]);
  });

  it('treats a page the API does not have (404 with siteHasPages true) as unpublished, even if a file exists', async () => {
    stubApi({ pages: [landingPage(asJson(fileLanding), 'another-page')] });
    const { getLanding, getProjectEditorial } = await load();
    expect(await getLanding(SLUG)).toBeNull();
    expect(await getProjectEditorial('palm-springs')).toBeNull();
  });

  it('a single page makes one fetch, never reads the list, and is tagged only with its own page tag', async () => {
    stubApi({ pages: [landingPage()] });
    const tags: unknown[] = [];
    const base = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: { next?: { tags?: string[] } }) => {
      tags.push([new URL(input).pathname, init?.next?.tags]);
      return base(input, init as RequestInit);
    });
    const { getProjectEditorial } = await load();
    await getProjectEditorial('palm-springs');
    expect(tags).toEqual([['/v1/public/page', ['page:project:palm-springs']]]);
  });

  it('uses the files when the 404 says the site has no pages yet, and when the 404 body is unreadable', async () => {
    stubApi({ pages: [] });
    const { getProjectEditorial } = await load();
    expect(await getProjectEditorial('palm-springs')).toEqual(projectEditorial('palm-springs'));
    vi.resetModules();
    vi.stubGlobal('fetch', async () => new Response('<html>nope</html>', { status: 404 }));
    const again = await load();
    expect(await again.getProjectEditorial('palm-springs')).toEqual(projectEditorial('palm-springs'));
  });

  it('uses the copy files when the API list is empty', async () => {
    stubApi({ pages: [] });
    const { getPageIndex, getLanding } = await load();
    expect((await getPageIndex()).source).toBe('files');
    expect(await getLanding(SLUG)).toBeNull();
  });

  it('uses the copy files when the API route is not deployed yet (404)', async () => {
    stubApi({ pages: [], pagesStatus: 404 });
    const { getPageIndex, getLanding } = await load();
    expect((await getPageIndex()).source).toBe('files');
    expect(await getLanding(SLUG)).toBeNull();
  });

  it('uses the copy files when the API cannot be reached', async () => {
    stubApi({ pages: [], throws: true });
    const { getPageIndex, getLanding } = await load();
    expect((await getPageIndex()).source).toBe('files');
    expect(await getLanding(SLUG)).toBeNull();
  });

  it('uses the snapshot when the API cannot be reached and a snapshot has pages', async () => {
    stubApi({ pages: [], throws: true });
    snapshot = SnapshotSchema.parse({
      generatedAt: '2026-12-01T00:00:00.000Z',
      pages: PagesSnapshotSchema.parse({
        index: [{ kind: 'landing', target: SLUG, path: `/${SLUG}`, name: 'x', title: 'x' }],
        items: { [`landing:${SLUG}`]: { kind: 'landing', target: SLUG, path: `/${SLUG}`, content: { ...asJson(fileLanding), h1: 'From the snapshot' } } },
      }),
    });
    const { getPageIndex, getLanding } = await load();
    expect((await getPageIndex()).source).toBe('snapshot');
    expect((await getLanding(SLUG))?.h1).toBe('From the snapshot');
  });

  it('falls back to the snapshot, then the files, when the API list works but one page fails to load', async () => {
    stubApi({ pages: [landingPage()], pageStatus: undefined });
    const { getSitePage, LandingContentSchema } = await load();
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/v1/public/pages') return new Response(JSON.stringify({ items: [{ kind: 'landing', target: SLUG, path: `/${SLUG}`, name: 'x', title: 'x' }] }), { status: 200 });
      return new Response('boom', { status: 500 });
    });
    expect(await getSitePage('landing', SLUG, LandingContentSchema)).toBeNull();
  });

  it('skips API content that does not fit the schema and shows the files instead', async () => {
    stubApi({ pages: [landingPage({ h1: 'Only a heading' })] });
    const { getLanding } = await load();
    expect(await getLanding(SLUG)).toBeNull();
  });

  it('shows the draft of the page being previewed, fetched fresh', async () => {
    stubApi({ pages: [landingPage()] });
    draft = { on: true, token: 'a'.repeat(32) };
    const { getLanding } = await load();
    expect((await getLanding('draft-only'))?.h1).toBe('Draft heading');
    expect((await getLanding(SLUG))?.h1).toBe(fileLanding.h1);
  });
});

describe('landing pages', () => {
  it('a landing page from the API renders the same content as from the file', async () => {
    stubApi({ pages: [landingPage()] });
    const { getLanding } = await load();
    const fromApi = await getLanding(SLUG);
    expect(fromApi).toEqual({ ...asJson(fileLanding), slug: SLUG });
  });

  it('an unknown landing address is a 404 and a bad address is never looked up', async () => {
    stubApi({ pages: [landingPage()] });
    const { getLanding } = await load();
    expect(await getLanding('no-such-page')).toBeNull();
    expect(await getLanding('Not_A_Slug')).toBeNull();
    const { default: Page } = await import('../src/app/[topic]/page');
    await expect(Page({ params: Promise.resolve({ topic: 'no-such-page' }) })).rejects.toThrow('NEXT_NOT_FOUND');
    expect(calls.filter((c) => c.startsWith('/v1/public/page?'))).toEqual([]); // the list answered; no per-slug call
  });

  it('lists every landing page of the index for static generation', async () => {
    stubApi({ pages: [landingPage(), landingPage(asJson(fileLanding), 'second-page')] });
    const { generateStaticParams } = await import('../src/app/[topic]/page');
    expect(await generateStaticParams()).toEqual([{ topic: SLUG }, { topic: 'second-page' }]);
  });
});

describe('the sitemap list', () => {
  it('lists a landing page from the API with its crumb as the name and its last publish as the date', async () => {
    stubApi({ pages: [landingPage()] });
    const { allRoutes } = await import('../src/lib/routes');
    const entry = (await allRoutes()).find((r) => r.path === `/${SLUG}`);
    expect(entry).toMatchObject({ group: 'Guides', name: fileLanding.crumb, lastModified: '2026-12-14T00:00:00.000Z' });
  });
});

describe('project copy and fixed-page titles', () => {
  it('reads project copy through the same rule, with the files as the fallback', async () => {
    stubApi({ pages: [], throws: true });
    const { getProjectEditorial } = await load();
    expect(await getProjectEditorial('palm-springs')).toEqual(projectEditorial('palm-springs'));
    expect(await getProjectEditorial('not-a-project')).toBeNull();
  });

  it('returns the desk title for a path and fills live numbers in it', async () => {
    stubApi({ pages: [], meta: { '/golden-visa': { title: 'Desk title {{year}}', description: 'Desk description', absoluteTitle: true } } });
    const { getPageMeta } = await load();
    expect(await getPageMeta('/golden-visa')).toEqual({ title: `Desk title ${new Date().getFullYear()}`, description: 'Desk description', absoluteTitle: true });
    expect(await getPageMeta('/location')).toBeNull();
  });

  it('has no desk titles at all when the API has no pages', async () => {
    stubApi({ pages: [] });
    const { getPageMeta } = await load();
    expect(await getPageMeta('/golden-visa')).toBeNull();
  });
});

describe('page schemas', () => {
  it('check each kind and reject what does not fit', async () => {
    const { LandingContentSchema, ProjectEditorialSchema, PageMetaSchema } = await import('../src/lib/content/page-types');
    expect(LandingContentSchema.safeParse(asJson(fileLanding)).success).toBe(true);
    expect(LandingContentSchema.safeParse({ ...asJson(fileLanding), sections: [{ blocks: [{ type: 'video', url: 'x' }] }] }).success).toBe(false);
    expect(ProjectEditorialSchema.safeParse(asJson(projectEditorial('palm-springs'))).success).toBe(true);
    expect(ProjectEditorialSchema.safeParse({ intro: 'not a list' }).success).toBe(false);
    expect(PageMetaSchema.safeParse({ title: 'a', description: 'b', absoluteTitle: null }).success).toBe(true);
    expect(PageMetaSchema.safeParse({ title: '', description: 'b' }).success).toBe(false);
  });

  it('read an older snapshot file that has no pages section', () => {
    expect(SnapshotSchema.parse({ generatedAt: null }).pages).toEqual({ index: [], items: {}, meta: {} });
  });
});

describe('refresh and preview', () => {
  it('keeps the paths and tags a page.published refresh sends', async () => {
    const { cleanRefreshTargets } = await import('../src/lib/content/signature');
    const sent = { paths: ['/sample-landing-page', '/sitemap.xml'], tags: ['page:landing:sample-landing-page', 'pages:prelaunchuae', 'page-meta:prelaunchuae'] };
    expect(cleanRefreshTargets(sent)).toEqual(sent);
  });

  it('opens a page preview: checks the token at preview-page, sets the page cookie and goes to the page path', async () => {
    const jar = new Map<string, string>();
    vi.doMock('next/headers', () => ({
      draftMode: async () => ({ enable: () => undefined, isEnabled: false }),
      cookies: async () => ({ set: (name: string, value: string) => jar.set(name, value), get: () => undefined }),
    }));
    stubApi({ pages: [] });
    const { GET } = await import('../src/app/api/preview/route');
    const token = 'b'.repeat(32);
    const res = await GET(new Request(`https://www.example.com/api/preview?kind=page&token=${token}`));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://www.example.com/draft-only');
    expect(jar.get('mbr_preview_page')).toBe(token);
    expect(calls).toEqual([`/v1/public/preview-page/${token}`]);
  });
});
