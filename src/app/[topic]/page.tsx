import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { pageMetadata } from '@/lib/seo';
import { pagesOfKind } from '@/lib/content/pages';
import { getLanding } from '@/lib/content/site-pages';
import { LandingGuidePage } from '@/components/pages/LandingGuide';

// Landing pages written in the desk live at /<slug>. A new one appears here without a rebuild (dynamicParams);
// an address that is not in the list of published pages is a 404 without asking the API about it.
export const dynamicParams = true;
// Kept until the desk publishes or changes the page (the API's refresh call), and a day at the most.
export const revalidate = 86400;

export const generateStaticParams = async () => (await pagesOfKind('landing')).map((page) => ({ topic: page.target }));

export async function generateMetadata({ params }: { params: Promise<{ topic: string }> }): Promise<Metadata> {
  const g = await getLanding((await params).topic);
  return g ? pageMetadata({ ...g.seo, path: `/${g.slug}` }) : {};
}

export default async function LandingPage({ params }: { params: Promise<{ topic: string }> }) {
  const g = await getLanding((await params).topic);
  if (!g) notFound();
  return <LandingGuidePage g={g} />;
}
