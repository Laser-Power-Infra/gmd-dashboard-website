import { Suspense } from 'react';
import type { Metadata } from 'next';
import EngineeringDataPage from '@/components/technical/EngineeringDataPage';
import { requireAdmin } from '@/lib/auth/require-auth';

export const metadata: Metadata = {
  title: 'Engineering Data',
  description:
    'Live engineering tables for raw material, bills of material, contract review, supply history, BIS status and physical stock.',
  icons: {
    icon: '/uploads/2025/04/header-final-logo.webp',
  },
  alternates: { canonical: '/engineering-data' },
  // Internal data for staff (requireAdmin below), kept out of search.
  robots: { index: false, follow: false },
};

/**
 * /engineering-data — the six GMD tables, one per subtab.
 *
 * The page component reads `?tab=` through `useSearchParams`, which opts the
 * subtree out of static rendering, so it is wrapped in Suspense here. Everything
 * inside renders the same on the server and the client.
 */
export default async function Page() {
  await requireAdmin('/engineering-data');
  return (
    <Suspense fallback={null}>
      <EngineeringDataPage />
    </Suspense>
  );
}
