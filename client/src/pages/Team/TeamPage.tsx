import React from 'react';
import Navbar from '@/components/Navbar/Navbar';
import TeamSection from '@/components/sections/TeamSection';

const TeamPage: React.FC = () => (
  <div>
    <Navbar />
    <main>
      <TeamSection />
    </main>
  </div>
);

export default TeamPage;
