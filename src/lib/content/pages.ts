/**
 * SEO pages for this site (landing pages, project copy, page titles). One place decides where they come from:
 *
 *   1. the MBR content API (pages written in the desk). The API is the authority only when the site has pages there:
 *      a page's own 404 says so ({"error":{"details":{"siteHasPages":true}}}), and then "not found" means "no page".
 *      A single page is one fetch tagged page:<kind>:<target>; only the list (getPageIndex) reads /v1/public/pages.
 *   2. content-snapshot.json ("pages" section), the copy saved at build time, when the API cannot be reached, is not
 *      deployed yet, or is empty;
 *   3. the copy files under sites/<site>/copy (page-files.ts), the pages as they were before the database.
 *
 * So a site can go live before the backend and before the import, and keeps today's pages. A failing API never replaces
 * a good page: content that does not parse (page-types.ts) is skipped and the next source is used.
 * Strings may hold live-number tokens ({{projects}}, see tokens.ts); they are filled in before the content is checked.
 */
import 'server-only';
import { unstable_cache } from 'next/cache';
import { cookies, draftMode } from 'next/headers';
import { cache } from 'react';
import type { z } from 'zod';
import { config } from '@/site';
import { REVALIDATE_SECONDS, apiSettings, fetchContent } from './client';
import { LIVE_API } from './settings';
import { keepBriefly } from './fallback';
import { fileIndex, fileMeta, fileSitePage } from './page-files';
import {
  PageIndexSchema,
  PageMetaMapSchema,
  PageReplySchema,
  PreviewPageSchema,
  type PageIndexItem,
  type PageMeta,
} from './page-types';
import { readSnapshot } from './snapshot';
import { fillContent, fillTokens, getTokenContext, hasTokens } from './tokens';
import type { ContentSource } from './types';

export * from './page-types';
export const PAGE_PREVIEW_COOKIE = 'mbr_preview_page';

export const pagesTag = () => `pages:${config.contentKey}`;
export const pageTag = (kind: string, target: string) => `page:${kind}:${target}`;
export const pageMetaTag = () => `page-meta:${config.contentKey}`;

/** `stale`: the live API failed, so the list is the saved one and may lack a page published since the last deploy. */
export type PageIndex = { source: ContentSource; items: PageIndexItem[]; stale?: boolean };

// Two modes. During `next build` a backend outage must never fail the build: pages fall back to the snapshot and the copy files,
// and an API that cannot be reached is not asked again for ten seconds. On the live site (production runtime) nothing is
// skipped: every page asks the API. If it cannot be reached, times out, answers 5xx or sends an unreadable body, the page is
// made from the saved copy (the snapshot, then the files) and kept for one minute only (fallback.ts): a first visit never
// gets an error page, and nothing older than the desk is kept once the backend answers again.
const building = () => process.env.NEXT_PHASE === 'phase-production-build';
const liveRuntime = () => process.env.NODE_ENV === 'production' && !building();
const RETRY_AFTER_MS = 10_000;
let downUntil = 0;


/**
 * Gives the page being built the tags a live fetch would give it, with no network call. A build reads single pages from the
 * saved copy (and skips the API for ten seconds after it failed), so without this a page made during a deploy would carry
 * none of its tags, and a publish in the desk would not replace it until its daily refresh. Next.js adds the tags of a cached
 * call to the page being made before it looks in the cache; the cached value (true) is never used.
 */
async function tagWhileBuilding(tags: string[]): Promise<void> {
  try {
    await unstable_cache(async () => true, ['seo-pages-tags', ...tags], { tags })();
  } catch {
    // Outside a Next.js render (a script, a test) there is no page to tag; the content is the same either way.
  }
}

async function ask<S extends z.ZodType>(path: string, schema: S, tags: string[]) {
  if (!pagesFromApi()) return { ok: false as const, status: 0, reason: 'not_configured' };
  if (building() && Date.now() < downUntil) {
    await tagWhileBuilding(tags);
    return { ok: false as const, status: 0, reason: 'recently_unreachable' };
  }
  const result = await fetchContent(path, schema, { bare: true, tags });
  if (!result.ok && result.reason !== 'not_configured') {
    // A 404 here is the host's own page (the routes exist), e.g. while the backend redeploys: a failure like the others.
    if (liveRuntime()) await keepBriefly(tags);
    if (building() && result.status === 0) downUntil = Date.now() + RETRY_AFTER_MS;
  }
  return result;
}

const key = (kind: string, target: string) => `${kind}:${target}`;

/**
 * SEO pages come only from this site's own record in the backend. Until a PrelaunchUAE key is set (CONTENT_SITE_KEY),
 * the site borrows the Net Capital key for the blog; pages asked with that key would be Net Capital's (and Net Capital's
 * "no such page" would hide this site's project copy), so with the borrowed key pages come from the snapshot and files.
 */
export const pagesFromApi = () => apiSettings().key !== LIVE_API.key;

// ---------- The list of pages ----------

/** Every published page. Tags: pages, pages:<key>. */
export const getPageIndex = cache(async (): Promise<PageIndex> => {
  const result = await ask('/pages', PageIndexSchema, ['pages', pagesTag()]);
  if (result.ok && result.data.items.length > 0) return { source: 'api', items: result.data.items };
  const stale = !result.ok && result.reason !== 'not_configured' && liveRuntime();
  const saved = readSnapshot().pages.index;
  if (saved.length > 0) return { source: 'snapshot', items: saved, ...(stale ? { stale } : {}) };
  return { source: 'files', items: fileIndex(), ...(stale ? { stale } : {}) };
});

export const pagesOfKind = async (kind: string) => (await getPageIndex()).items.filter((item) => item.kind === kind);

// ---------- One page ----------

/** Fills tokens, then checks the shape. Anything that does not fit is "not usable": null. */
async function usable<S extends z.ZodType>(raw: unknown, schema: S): Promise<z.output<S> | null> {
  if (raw === null || raw === undefined) return null;
  const parsed = schema.safeParse(await fillContent(raw));
  return parsed.success ? parsed.data : null;
}

/** A person with a preview link sees the unpublished version of the page being previewed, fetched fresh and never cached. */
async function fromPreview<S extends z.ZodType>(kind: string, target: string, schema: S) {
  if (!pagesFromApi() || !(await draftMode()).isEnabled) return null;
  const token = (await cookies()).get(PAGE_PREVIEW_COOKIE)?.value;
  if (!token) return null;
  const preview = await fetchContent(`/preview-page/${encodeURIComponent(token)}`, PreviewPageSchema, { preview: true, bare: true });
  if (!preview.ok || preview.data.kind !== kind || preview.data.target !== target) return null;
  return usable(preview.data.content, schema);
}

type Answer = { kind: 'page'; content: unknown } | { kind: 'none' } | { kind: 'fallback' };

/** The 404 body of /page: {"error":{"details":{"siteHasPages":true|false}}}. Anything else is "unknown": null. */
function siteHasPages(body: unknown): boolean | null {
  const flag = (body as { error?: { details?: { siteHasPages?: unknown } } } | null)?.error?.details?.siteHasPages;
  return typeof flag === 'boolean' ? flag : null;
}

/**
 * One page from the API, tagged page:<kind>:<target> and nothing else (publishing another page leaves this one alone).
 * The source rule needs no list: 200 is the page; 404 with siteHasPages true means "no such page" (final); 404 with
 * siteHasPages false means the snapshot, then the files. Anything else (unreachable, slow, 5xx, an unreadable reply) also
 * means the snapshot, then the files; on the live site that page is then kept for one minute only (keepBriefly).
 */
async function fromApi(kind: string, target: string): Promise<Answer> {
  const { url, key } = apiSettings();
  if (!url || !key || !pagesFromApi()) return { kind: 'fallback' };
  const fail = async (reason: string): Promise<Answer> => {
    if (liveRuntime()) {
      console.warn(`[seo-pages] ${kind}:${target} made from the saved copy for a minute (${reason})`);
      await keepBriefly([pageTag(kind, target)]);
    }
    return { kind: 'fallback' };
  };
  let res: Response;
  try {
    res = await fetch(`${url}/v1/public/page?kind=${encodeURIComponent(kind)}&target=${encodeURIComponent(target)}`, {
      headers: { 'X-Site-Key': key, Accept: 'application/json' },
      next: { revalidate: REVALIDATE_SECONDS, tags: [pageTag(kind, target)] },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    return fail('unreachable');
  }
  if (res.status === 404) {
    const has = siteHasPages(await res.json().catch(() => null));
    // A 404 that says nothing about the site (the host's own page, e.g. while the backend redeploys) is a failure, not an answer.
    return has === true ? { kind: 'none' } : has === false ? { kind: 'fallback' } : fail('http_404');
  }
  if (!res.ok) return fail(`http_${res.status}`);
  const parsed = PageReplySchema.safeParse(await res.json().catch(() => null));
  return parsed.success ? { kind: 'page', content: parsed.data.content } : fail('unexpected_shape');
}

/**
 * The saved copy: the snapshot, then the files. During a build this is the only source (the prebuild step has just saved
 * the snapshot, so a build makes no per-page API calls). A non-empty snapshot list is the API's answer at that time: a page
 * missing from it is "no page", exactly as a 404 with siteHasPages true is at runtime. That holds during an outage too: a page
 * unpublished before the deploy does not come back from the copy files.
 */
async function fromSaved<S extends z.ZodType>(kind: string, target: string, schema: S): Promise<z.output<S> | null> {
  const saved = readSnapshot().pages;
  const inSnapshot = await usable(saved.items[key(kind, target)]?.content, schema);
  if (inSnapshot) return inSnapshot;
  if (saved.index.length > 0 && !saved.index.some((item) => item.kind === kind && item.target === target)) return null;
  return usable(fileSitePage(kind, target), schema);
}

/**
 * One page's content, checked with `schema`, or null when there is no such page. At runtime: one fetch, tagged
 * page:<kind>:<target>, never the page list. During a build: the snapshot and the files only, and the page still gets
 * the tag page:<kind>:<target> (tagWhileBuilding), so a publish in the desk replaces a page made during a deploy too.
 * In draft mode (a preview link) the previewed page comes first.
 */
export async function getSitePage<S extends z.ZodType>(kind: string, target: string, schema: S): Promise<z.output<S> | null> {
  const previewed = await fromPreview(kind, target, schema);
  if (previewed) return previewed;

  if (building()) {
    await tagWhileBuilding([pageTag(kind, target)]);
  } else {
    const live = await fromApi(kind, target);
    if (live.kind === 'none') return null;
    if (live.kind === 'page') {
      const value = await usable(live.content, schema);
      if (value) return value;
    }
  }
  return fromSaved(kind, target, schema);
}

// ---------- Titles and descriptions of fixed pages ----------

/**
 * Every page-meta row, by path. One map, tagged page-meta:<key> and nothing else, so publishing a landing page or project
 * copy does not make every other page's title stale. The API is used when it has page titles; no titles (or no pages route
 * yet, or unreachable) means the snapshot's, then the files' (the same rule as for pages: an empty API is not an authority).
 */
const metaMap = cache(async (): Promise<Record<string, PageMeta>> => {
  const result = await ask('/page-meta', PageMetaMapSchema, [pageMetaTag()]);
  if (result.ok && Object.keys(result.data.items).length > 0) return result.data.items;
  const saved = readSnapshot().pages.meta;
  return Object.keys(saved).length > 0 ? saved : fileMeta();
});

/** The title and description the desk set for this path, or null (the page then uses its own wording). */
export async function getPageMeta(path: string): Promise<PageMeta | null> {
  const hit = (await metaMap())[path];
  if (!hit) return null;
  if (!hasTokens(hit)) return hit;
  const ctx = await getTokenContext();
  return { ...hit, title: fillTokens(hit.title, ctx), description: fillTokens(hit.description, ctx) };
}
