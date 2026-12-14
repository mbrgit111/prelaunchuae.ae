/**
 * The last fallback for SEO pages: the hand-written copy files under sites/<site>/copy.
 * SITE-SPECIFIC adapter. It is the only place that knows where a site keeps its page copy; pages.ts only calls these
 * three functions. When the API has no pages (not set up yet, empty, unreachable) and there is no snapshot, the site
 * shows exactly what it showed before pages came from the database. PrelaunchUAE keeps project copy (two projects) in files;
 * it has no hand-written landing pages.
 */
import 'server-only';
import { copy } from '@/site';
import type { PageIndexItem, PageMeta } from './page-types';

const entry = (kind: string, target: string, path: string, name: string, title: string): PageIndexItem => ({ kind, target, path, name, title, publishedAt: null, updatedAt: null });

export function fileIndex(): PageIndexItem[] {
  return copy.projectEditorialSlugs().map((slug) => {
    const e = copy.projectEditorial(slug)!;
    return entry('project', slug, `/projects/${slug}`, e.displayName ?? slug, e.seo?.title ?? e.displayName ?? slug);
  });
}

/** One page's content exactly as the desk would store it (the same shape the zod schemas in page-types.ts check). */
export const fileSitePage = (kind: string, target: string): unknown => (kind === 'project' ? (copy.projectEditorial(target) ?? null) : null);

/** Titles and descriptions for fixed pages. Empty here: each page keeps its own wording in code until the desk overrides it. */
export const fileMeta = (): Record<string, PageMeta> => ({});
