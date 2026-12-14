import type { Metadata } from 'next';
import { clip } from '@/lib/seo';
import { pageMetadataFor } from '@/lib/content/page-metadata';
import { TypePage, projectsOfType, typeSummary } from '@/components/pages/TypePage';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadataFor({
    title: 'Off-Plan Townhouses in Dubai and the UAE',
    description: clip(typeSummary('Townhouses', await projectsOfType('townhouse'))),
    path: '/townhouses',
  });
}

export default function Page() {
  return <TypePage type="townhouse" />;
}
