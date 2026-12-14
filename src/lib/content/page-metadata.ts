import 'server-only';
import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import { getPageMeta } from './pages';

type PageSeoArgs = Parameters<typeof pageMetadata>[0];

/** pageMetadata with the desk's title and description for this path (Page titles & descriptions) when there is one. */
export async function pageMetadataFor(seo: PageSeoArgs): Promise<Metadata> {
  const meta = await getPageMeta(seo.path);
  return pageMetadata(meta ? { ...seo, title: meta.title, description: meta.description || seo.description, absoluteTitle: meta.absoluteTitle ?? seo.absoluteTitle } : seo);
}
