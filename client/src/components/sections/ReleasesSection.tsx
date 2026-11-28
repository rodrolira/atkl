// components/Release/ReleasesSection.tsx
import React from 'react';
import { useReleases } from '@/contexts/ReleaseContext';
import ReleaseList from '@/components/Release/ReleaseList';
import Title from '@/components/atoms/Title/Title';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import Background from '../Layout/Background';

const ReleasesSection: React.FC = () => {
  // Sin fetchReleases acá a propósito: ReleaseProvider (montado en main.tsx)
  // ya pide el catálogo al arrancar la app. Pedirlo también desde la sección
  // duplicaba la petición en cada visita a / y a /releases.
  const { error } = useReleases();
  const { t } = useTranslation();

  return (
    <section className="grid grid-cols-1 gap-4 p-4 sm:p-16 relative z-50" id="releases">
      <Link to="/releases" className="mx-auto">
        <Title>{t('releaseSection.title')}</Title>
      </Link>
      <ReleaseList />
      {error && (
        <div className="col-span-full text-red-400 text-center p-4">{error}</div>
      )}
      <Background />
    </section>
  );
};

export default ReleasesSection;
