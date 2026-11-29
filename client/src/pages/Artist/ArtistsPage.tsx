import React from 'react';
import Navbar from '@/components/Navbar/Navbar';
import ArtistsSection from '@/components/sections/ArtistsSection';



const ArtistsPage: React.FC = React.memo(() => {
  return (
    <div>
      <Navbar />
      {/* pt-16 solo en móvil: la sección deja 32px sobre el título y el
          navbar fijo mide ~80. Desde sm alcanza con el padding de la sección. */}
      <main className="pt-16 sm:pt-0">
        <ArtistsSection />
      </main>
    </div>
  );
});

export default ArtistsPage;
