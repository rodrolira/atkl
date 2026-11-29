import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useTeam } from '@/contexts/TeamContext';
import Title from '@/components/atoms/Title/Title';
import Loading from '@/components/atoms/Loading/Loading';
import SwipeDeck from '@/components/Layout/SwipeDeck';
import Background from '../Layout/Background';
import TeamMemberCard from '@/components/Team/TeamMemberCard';

interface TeamSectionProps {
  /** En About se muestra un link explícito a /team debajo de las tarjetas. */
  verTodo?: boolean;
}

/**
 * Mismo layout que ArtistsSection + ArtistList: carrusel de a dos en móvil,
 * grilla en escritorio, y los mismos estados de carga, error y vacío.
 */
const TeamSection: React.FC<TeamSectionProps> = ({ verTodo = false }) => {
  const { t } = useTranslation();
  const { team, loading, error, fetchTeam } = useTeam();

  useEffect(() => {
    fetchTeam();
  }, [fetchTeam]);

  const grilla = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 p-4';

  const contenido = () => {
    if (loading) return <div className={grilla}><Loading /></div>;
    if (error) {
      return (
        <div className={grilla}>
          <div className="col-span-full text-red-400 text-center p-4" role="alert">{t('team.error')}</div>
        </div>
      );
    }
    if (team.length === 0) {
      return (
        <div className={grilla}>
          <div className="col-span-full text-metallic-gray text-center p-4">{t('team.empty')}</div>
        </div>
      );
    }
    return (
      <div className="relative z-50">
        <SwipeDeck label={t('team.title')} perView={2} total={team.length}>
          {team.map((member) => (
            <TeamMemberCard key={member.id} member={member} />
          ))}
        </SwipeDeck>
      </div>
    );
  };

  return (
    <section className="grid grid-cols-1 gap-4 p-4 sm:p-16 relative z-50" id="team">
      <div className="mb-4 mx-auto z-50">
        <Link to="/team" className="mx-auto">
          <Title>{t('team.title')}</Title>
        </Link>
      </div>
      {contenido()}
      {verTodo && team.length > 0 && (
        <Link
          to="/team"
          className="mx-auto inline-flex min-h-11 items-center border border-metallic-gray/40 px-6 font-bold uppercase tracking-wider text-white transition-colors hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {t('team.viewAll')}
        </Link>
      )}
      <Background />
    </section>
  );
};

export default React.memo(TeamSection);
