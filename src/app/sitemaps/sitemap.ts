import type { MetadataRoute } from 'next';
import { config } from '@/site';
import { getCategories, getPostCards, getSitemapEntries } from '@/lib/content';
import { allRoutes } from '@/lib/routes';

// Kept until the project list changes (the API's refresh call), and a day at the most.
export const revalidate = 86400;

/**
 * One list, at /sitemaps/sitemap/all.xml. Visitors and search engines ask for /sitemap.xml, which next.config.ts points here.
 * It must not be a route called /sitemap.xml: on Vercel, Next.js ships a prerendered /sitemap.xml as a fixed file that no
 * refresh reaches, so new posts were missing until the next deploy (found 22 Dec 2026).
 */
export async function generateSitemaps() {
  return [{ id: 'all' }];
}

/** The sitemap, generated from the data. Article dates come from the desk's own sitemap list (/sitemap-posts). */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [cards, entries, categories] = await Promise.all([getPostCards(), getSitemapEntries(), getCategories().catch(() => [])]);
  const lastmod = new Map(entries.map((entry) => [entry.path, entry.lastmod]));
  return (await allRoutes(cards, categories)).map((r) => ({
    url: new URL(r.path, config.url).toString(),
    ...((lastmod.get(r.path) ?? r.lastModified) ? { lastModified: (lastmod.get(r.path) ?? r.lastModified)! } : {}),
    priority: r.priority,
  }));
}
