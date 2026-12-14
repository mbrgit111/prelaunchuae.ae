/**
 * Blog and news for this site. One place decides where content comes from:
 *
 *   1. the MBR content API (posts written in the desk), cached 10 minutes and refreshed on publish;
 *   2. content-snapshot.json, the copy saved at build time, if the API cannot be reached;
 *   3. data/posts.json, the older articles. They stay until the migration is confirmed, and they show whenever
 *      the API has no post with the same address.
 *
 * On a live site a failing API means the saved copy (the snapshot, then the older files), and the page is kept for one
 * minute only (fallback.ts), so it is made again from the desk as soon as the backend answers. Only a single article or
 * author with nothing saved anywhere is an error: a temporary one, which search engines retry (unlike a "not found").
 */
import 'server-only';
import { cookies, draftMode } from 'next/headers';
import { getPosts } from '@/data';
import type { Post } from '@/data';
import { apiSettings, fetchContent, listTag, postTag, type ApiResult } from './client';
import { keepBriefly } from './fallback';
import { applyFilter, newestFirst, pageByNumber, pageOf, type ListFilter } from './lists';
import { readSnapshot, snapshotHasContent } from './snapshot';
import {
  AuthorSchema,
  CategoryListSchema,
  PostDetailSchema,
  PostListSchema,
  RedirectListSchema,
  SitemapListSchema,
  type Author,
  type Category,
  type ContentSource,
  type PostCard,
  type PostDetail,
  type RedirectRule,
  type SitemapEntry,
} from './types';

export * from './types';
export type { ListFilter } from './lists';
export const PREVIEW_COOKIE = 'mbr_preview';
export const PAGE_SIZE = 12;

const isBuild = () => process.env.NEXT_PHASE === 'phase-production-build';
const isLiveRuntime = () => process.env.NODE_ENV === 'production' && !isBuild();
const apiConfigured = () => Boolean(apiSettings().url && apiSettings().key);

/**
 * The live site's API failed (not "not found", not "not set up"): the saved copy is used and the page is kept for a
 * minute (keepBriefly). Anywhere else (build, laptop, not set up) the saved copy and the older files are used as before.
 */
function liveFailure(result: Extract<ApiResult<unknown>, { ok: false }>): boolean {
  return result.status === 0 && result.reason !== 'not_configured' && isLiveRuntime() && apiConfigured();
}

// ---------- The older articles in data/posts.json ----------

const fileCard = (post: Post): PostCard => ({
  id: `file:${post.slug}`,
  type: /news/i.test(post.category) ? 'news' : 'blog',
  slug: post.slug,
  path: `/${/news/i.test(post.category) ? 'news' : 'blog'}/${post.slug}`,
  title: post.title,
  excerpt: post.excerpt,
  cover: post.image ? { url: post.image, alt: post.imageAlt ?? '', caption: '', credit: '', width: 0, height: 0, blurDataUrl: '', dominantColor: '', variants: [] } : null,
  category: { name: post.category, slug: post.category.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') },
  author: null,
  tags: [],
  readingTime: 1,
  dateline: '',
  publishedAt: post.date.length === 10 ? `${post.date}T00:00:00.000Z` : post.date,
  updatedAt: post.date.length === 10 ? `${post.date}T00:00:00.000Z` : post.date,
});

export const isFileSlug = async (slug: string) => (await getPosts()).some((post) => post.slug === slug);

// ---------- Lists ----------

/** `stale`: the live API failed and nothing was saved, so the list holds only the older file articles. */
export type CardSet = { cards: PostCard[]; source: ContentSource; stale?: boolean };

/** Every published post, newest first: API (or snapshot) posts, then older file articles the API does not replace. */
export async function getAllCards(): Promise<CardSet> {
  let cards: PostCard[] = [];
  let source: ContentSource = 'files';
  let stale = false;

  let cursor: string | undefined;
  let failure: Extract<ApiResult<unknown>, { ok: false }> | null = null;
  const fromApi: PostCard[] = [];
  for (let page = 0; page < 20; page += 1) {
    const result = await fetchContent(`/posts?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, PostListSchema, { tags: ['posts:list'] });
    if (!result.ok) {
      failure = result;
      break;
    }
    fromApi.push(...result.data.items);
    cursor = result.data.nextCursor ?? undefined;
    if (!cursor) break;
  }

  if (!failure) {
    cards = fromApi;
    source = 'api';
  } else {
    if (liveFailure(failure)) await keepBriefly(['posts', listTag(), 'posts:list']);
    const snap = readSnapshot();
    if (snapshotHasContent(snap)) {
      cards = snap.cards;
      source = 'snapshot';
    } else {
      stale = liveFailure(failure);
    }
  }

  const taken = new Set(cards.map((card) => card.slug));
  const older = (await getPosts()).filter((post) => !taken.has(post.slug)).map(fileCard);
  return { cards: [...cards, ...older].sort(newestFirst), source, ...(stale ? { stale } : {}) };
}

export type PostPage = { items: PostCard[]; nextCursor: string | null; total: number; source: ContentSource };

export async function listPosts(filter: ListFilter & { cursor?: string; size?: number } = {}): Promise<PostPage> {
  const { cards, source } = await getAllCards();
  const matching = applyFilter(cards, filter);
  const page = pageOf(matching, filter.cursor, filter.size ?? PAGE_SIZE);
  return { ...page, total: matching.length, source };
}

export type NumberedPage = { items: PostCard[]; page: number; totalPages: number; hasNext: boolean; total: number; source: ContentSource; stale?: boolean };

/** One numbered page (1, 2, 3...). The "Load more" link on a list points at the next number. */
export async function listPostsPage(filter: ListFilter, page: number, size = PAGE_SIZE): Promise<NumberedPage> {
  const { cards, source, stale } = await getAllCards();
  const matching = applyFilter(cards, filter);
  return { ...pageByNumber(matching, page, size), total: matching.length, source, stale };
}

/** Posts that name a project (set in the desk). For the "Reading about this project" block. API only: files and snapshots carry no such link. */
export async function getProjectPosts(projectSlug: string, count = 3): Promise<PostCard[]> {
  if (!/^[a-z0-9-]{1,90}$/.test(projectSlug)) return [];
  const result = await fetchContent(`/posts?limit=${count}&project=${encodeURIComponent(projectSlug)}`, PostListSchema, { tags: ['posts:list'] });
  if (result.ok) return result.data.items;
  if (liveFailure(result)) await keepBriefly(['posts', listTag(), 'posts:list']); // the block comes back within a minute
  return [];
}

/** The most recent posts for "latest" blocks on other pages. */
export async function latestPosts(count: number, filter: ListFilter = {}): Promise<PostCard[]> {
  return (await listPosts({ ...filter, size: count })).items;
}

// ---------- One article ----------

export type PostResult =
  | { kind: 'api'; post: PostDetail; source: ContentSource; preview: boolean }
  | { kind: 'file'; post: Post };

export async function getPostDetail(slug: string): Promise<PostResult | null> {
  // A person with a preview link sees the unpublished version, fetched fresh every time and never cached.
  const draft = await draftMode();
  if (draft.isEnabled) {
    const token = (await cookies()).get(PREVIEW_COOKIE)?.value;
    if (token) {
      const preview = await fetchContent(`/preview/${encodeURIComponent(token)}`, PostDetailSchema, { preview: true });
      if (preview.ok && preview.data.slug === slug) return { kind: 'api', post: preview.data, source: 'api', preview: true };
    }
  }

  const result = await fetchContent(`/posts/${encodeURIComponent(slug)}`, PostDetailSchema, { tags: [postTag(slug)] });
  if (result.ok) return { kind: 'api', post: result.data, source: 'api', preview: false };

  if (result.status === 0) {
    const saved = readSnapshot().posts[slug];
    if (liveFailure(result)) {
      // Nothing saved anywhere: a temporary error (search engines retry it), never a "not found" for an article that exists.
      if (!saved && !(await isFileSlug(slug))) throw new Error(`content_api_${result.reason}`);
      await keepBriefly([postTag(slug)]);
    }
    if (saved) return { kind: 'api', post: saved, source: 'snapshot', preview: false };
  }
  const file = (await getPosts()).find((post) => post.slug === slug);
  return file ? { kind: 'file', post: file } : null;
}

// ---------- Categories, authors, redirects, sitemap ----------

export async function getCategories(): Promise<Category[]> {
  const result = await fetchContent('/categories', CategoryListSchema, { tags: ['posts:categories'] });
  if (result.ok) return result.data.items;
  const saved = readSnapshot().categories;
  if (liveFailure(result as Extract<ApiResult<unknown>, { ok: false }>)) {
    if (!saved.length) throw new Error(`content_api_${result.reason}`); // nothing saved: an unknown category is not a 404
    await keepBriefly(['posts', listTag(), 'posts:categories']);
  }
  return saved;
}

export async function getAuthor(slug: string): Promise<Author | null> {
  const result = await fetchContent(`/authors/${encodeURIComponent(slug)}`, AuthorSchema, { tags: [`author:${slug}`] });
  if (result.ok) return result.data;
  if (result.status === 404) return null;
  const saved = readSnapshot().authors[slug];
  if (liveFailure(result)) {
    if (!saved) throw new Error(`content_api_${result.reason}`); // nothing saved: a temporary error, not a "not found"
    await keepBriefly([`author:${slug}`]);
  }
  return saved ?? null;
}

export async function getRedirects(): Promise<RedirectRule[]> {
  const result = await fetchContent('/redirects', RedirectListSchema, { tags: ['posts:redirects'] });
  if (result.ok) return result.data.items;
  return readSnapshot().redirects;
}

/** Addresses and last-changed dates of live posts. Older file articles are added when the API does not list them. */
export async function getSitemapEntries(): Promise<SitemapEntry[]> {
  const result = await fetchContent('/sitemap-posts', SitemapListSchema, { tags: ['posts:sitemap'] });
  let entries: SitemapEntry[] = [];
  if (result.ok) entries = result.data.items;
  else {
    entries = readSnapshot().sitemap;
    if (liveFailure(result as Extract<ApiResult<unknown>, { ok: false }>)) await keepBriefly(['posts', listTag(), 'posts:sitemap']);
  }
  const taken = new Set(entries.map((entry) => entry.path));
  const older = (await getPosts())
    .map(fileCard)
    .filter((card) => !taken.has(card.path))
    .map((card) => ({ path: card.path, type: card.type, lastmod: card.updatedAt }));
  return [...entries, ...older];
}

// ---------- Which source is active ----------

export async function getContentStatus() {
  const settings = apiSettings();
  const probe = await fetchContent('/posts?limit=1', PostListSchema, { preview: true });
  const snap = readSnapshot();
  const { source, cards } = await getAllCards().catch(() => ({ source: 'files' as ContentSource, cards: [] as PostCard[] }));
  return {
    activeSource: source,
    api: { configured: apiConfigured(), url: settings.url ? new URL(settings.url).origin : '', reachable: probe.ok, reason: probe.ok ? 'ok' : probe.reason },
    snapshot: { generatedAt: snap.generatedAt, posts: snap.cards.length },
    files: { posts: (await getPosts()).length },
    shown: { total: cards.length },
  };
}

// ---------- Older callers (sitemap, site map page) ----------

export interface PostCardView {
  slug: string;
  title: string;
  excerpt: string;
  category: string;
  date: string;
  updatedAt: string;
  isNews: boolean;
  path: string;
  source: 'api' | 'file';
}

export async function getPostCards(): Promise<PostCardView[]> {
  const { cards } = await getAllCards();
  return cards.map((card) => ({
    slug: card.slug,
    title: card.title,
    excerpt: card.excerpt,
    category: card.type === 'news' ? 'News' : (card.category?.name ?? 'Insights'),
    date: card.publishedAt,
    updatedAt: card.updatedAt,
    isNews: card.type === 'news',
    path: card.path,
    source: card.id.startsWith('file:') ? 'file' : 'api',
  }));
}

/** Is there anything to show on /blog? Never throws: if the API cannot be asked, the link stays (the page has its own empty state). */
export async function hasPosts(): Promise<boolean> {
  try {
    return (await getAllCards()).cards.length > 0;
  } catch {
    return true;
  }
}
