import { LegalPage, legalMetadata } from '@/components/pages/LegalPage';

export const generateMetadata = () => legalMetadata('disclaimer');
export default function Page() {
  return <LegalPage slug="disclaimer" />;
}
