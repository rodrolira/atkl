// ArtistsSection.tsx

import React, { useMemo } from 'react';
import { useArtists } from '@/contexts/ArtistContext';
import ArtistList from '@/components/Artist/ArtistList';
import Title from '@/components/atoms/Title/Title';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Background from '../Layout/Background';

const ArtistsSection: React.FC = React.memo(() => {
  // Sin fetchArtists acá a propósito: ArtistProvider (montado en main.tsx) ya
  // los pide al arrancar la app. La guarda que había (`length === 0 && !loading`)
  // no servía: los efectos del hijo corren antes que los del provider, así que
  // `loading` todavía era false y salía una segunda petición igual.
  const { artists, loading, error } = useArtists();
  const { t } = useTranslation();

  const memoizedArtists = useMemo(() => artists || [], [artists]);

  return (
    <section className="grid grid-cols-1 gap-4 p-4 sm:p-16 relative z-50" id="artists">
      <div className="mb-4 mx-auto z-50">
        <Link to="/artists" className="mx-auto">
          <Title>{t('artistSection.title')}</Title>
        </Link>
      </div>
      <ArtistList artists={memoizedArtists} loading={loading} error={error} />
      <Background />
    </section>
  );
});

export default ArtistsSection;
