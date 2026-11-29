import React from 'react';
import Navbar from '@/components/Navbar/Navbar';
import TeamSection from '@/components/sections/TeamSection';

const TeamPage: React.FC = () => (
  <div>
    <Navbar />
    {/* pt-16 solo en móvil: la sección deja 32px sobre el título y el
        navbar fijo mide ~80. Desde sm alcanza con el padding de la sección. */}
    <main className="pt-16 sm:pt-0">
      <TeamSection />
    </main>
  </div>
);

export default TeamPage;
