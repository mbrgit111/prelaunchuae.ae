/** Typed readers for the page kinds this site uses. Pages call these, never the API or the copy files directly. */
import 'server-only';
import { draftMode } from 'next/headers';
import { cache } from 'react';
import { LandingContentSchema, ProjectEditorialSchema, getPageIndex, getSitePage, isSlug } from './pages';

export type { LandingContent, ProjectEditorialContent } from './page-types';

/** A landing page by its address (no slash), or null when the address is not a published landing page. */
export const getLanding = cache(async (slug: string) => {
  if (!isSlug(slug)) return null;
  // The one route with open-ended addresses: an address the list does not know (API, snapshot or files) is a 404 without
  // asking about it. A previewed draft is not in the list yet, so a preview skips this check.
  const index = (await draftMode()).isEnabled ? null : await getPageIndex();
  if (index && !index.items.some((item) => item.kind === 'landing' && item.target === slug)) {
    // The live API failed and the saved list does not know this address: it may have been published since the last deploy, so
    // it is not a 404. An error keeps the page Next.js already has (or is a temporary error for a page never made).
    if (index.stale) throw new Error('pages_api_list_unavailable');
    return null;
  }
  const content = await getSitePage('landing', slug, LandingContentSchema);
  return content ? { ...content, slug } : null;
});

/** The hand-written copy of one project page, or null (the page then uses its generated text). */
export const getProjectEditorial = (slug: string) => getSitePage('project', slug, ProjectEditorialSchema);
