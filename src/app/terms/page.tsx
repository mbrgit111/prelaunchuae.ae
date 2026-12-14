import { LegalPage, legalMetadata } from '@/components/pages/LegalPage';

export const generateMetadata = () => legalMetadata('terms');
export default function Page() {
  return <LegalPage slug="terms" />;
}
