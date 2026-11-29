// ReleasesPage.tsx

import React, { Suspense } from 'react'; // Importa React y Suspense
import Navbar from '@/components/Navbar/Navbar';
import Loading from '@/components/atoms/Loading/Loading';

// Importa ReleaseSection usando importación dinámica
const ReleaseSection = React.lazy(
  () => import('@/components/sections/ReleasesSection'),
);

const ReleasesPage: React.FC = React.memo(() => {
  return (
    <div>
      <Navbar />
      {/* pt-16 solo en móvil: la sección deja 32px sobre el título y el
          navbar fijo mide ~80. Desde sm alcanza con el padding de la sección. */}
      <main className="pt-16 sm:pt-0">
        <Suspense fallback={<Loading />}>
          <ReleaseSection />
        </Suspense>
      </main>
    </div>
  );
});

export default ReleasesPage;
