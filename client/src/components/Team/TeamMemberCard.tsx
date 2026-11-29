import React from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import BaseCard from '../Layout/BaseCard';
import TeamMemberLinks from './TeamMemberLinks';
import { TeamMember } from '@/types/interfaces/TeamMember';
import { imagenRecortada } from '@/utils/utils';

interface TeamMemberCardProps {
  member: TeamMember;
}

/**
 * Mismo esqueleto que ArtistCard: foto recortada por Cloudinary, nombre, cargo
 * y links al pie. Sin botones de editar/borrar: el equipo se administra solo
 * desde el panel.
 */
const TeamMemberCard: React.FC<TeamMemberCardProps> = ({ member }) => {
  const { t } = useTranslation();
  const imagen = imagenRecortada(member.image_url) ?? '/images/placeholder.svg';

  return (
    <BaseCard className="flex h-full flex-col">
      <Link to={`/team/${member.id}`} className="block w-full rounded-t-lg">
        <img
          className="rounded-t-lg w-full aspect-[4/5] object-cover md:aspect-auto md:h-96"
          src={imagen}
          alt={member.name}
          loading="lazy"
        />
      </Link>

      <Link to={`/team/${member.id}`} className="mx-auto inline-flex min-h-11 items-center">
        <p className="text-lg md:text-2xl font-bold tracking-tight text-white text-center mb-2 break-words">
          {member.name}
        </p>
      </Link>

      {member.position && (
        <p className="mb-2 px-2 text-sm md:text-xl font-bold tracking-tight text-metallic-gray text-center">
          {member.position}
        </p>
      )}

      {member.artist && (
        <Link
          to={`/artists/${member.artist.id}`}
          className="mx-auto inline-flex min-h-11 items-center text-xs font-semibold uppercase tracking-[0.2em] text-metallic-gray underline-offset-4 hover:text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {t('team.artistProfile')}
        </Link>
      )}

      <div className="mt-auto">
        <TeamMemberLinks member={member} />
      </div>
    </BaseCard>
  );
};

export default React.memo(TeamMemberCard);
