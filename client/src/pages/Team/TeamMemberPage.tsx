import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Navbar from '@/components/Navbar/Navbar';
import Title from '@/components/atoms/Title/Title';
import Loading from '@/components/atoms/Loading/Loading';
import TeamMemberLinks from '@/components/Team/TeamMemberLinks';
import { getTeamMemberRequest } from '@/app/api/team';
import { TeamMember } from '@/types/interfaces/TeamMember';
import { imagenRecortada } from '@/utils/utils';

type Estado = 'cargando' | 'listo' | 'no-existe' | 'error';

/** Mismo layout que ArtistPage: foto y links a la izquierda, bio a la derecha. */
const TeamMemberPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const [member, setMember] = useState<TeamMember | null>(null);
  const [estado, setEstado] = useState<Estado>('cargando');

  useEffect(() => {
    let cancelado = false;
    setEstado('cargando');

    getTeamMemberRequest(id)
      .then(({ data }) => {
        if (cancelado) return;
        setMember(data);
        setEstado('listo');
      })
      .catch((err) => {
        if (cancelado) return;
        // 400 (id inválido) y 404 (inexistente o inactivo) son "no está".
        const status = err?.response?.status;
        setEstado(status === 404 || status === 400 ? 'no-existe' : 'error');
      });

    return () => {
      cancelado = true;
    };
  }, [id]);

  const mensaje = (texto: string) => (
    <>
      <Navbar />
      <main className="mt-32 flex flex-col items-center gap-4 p-4 text-center text-white">
        <p role={estado === 'error' ? 'alert' : undefined}>{texto}</p>
        <Link to="/team" className="inline-flex min-h-11 items-center underline hover:text-accent">
          {t('team.back')}
        </Link>
      </main>
    </>
  );

  if (estado === 'cargando') return <Loading />;
  if (estado === 'no-existe' || !member) return mensaje(t('team.notFound'));
  if (estado === 'error') return mensaje(t('team.error'));

  return (
    <>
      <Navbar />
      <main className="inline-block w-full mt-24 sm:mt-32">
        <h1 className="flex w-full items-center justify-center text-4xl font-bold uppercase tracking-wider amatic-sc-bold text-white">
          {member.name}
        </h1>
        <div className="flex flex-wrap flex-col md:flex-row">
          <div className="sm:w-1/3 sm:px-4 sm:pt-4 sm:border-r border-metallic-gray text-center text-white">
            <div className="relative p-4 pb-0">
              <img
                className="rounded-t-lg w-full"
                src={imagenRecortada(member.image_url, 1000) ?? '/images/placeholder.svg'}
                alt={member.name}
              />
            </div>
            <div className="px-4">
              <div className="bg-black w-full relative rounded-b-lg">
                {member.position && (
                  <p className="text-2xl font-semibold tracking-tight text-white py-1 border-y border-metallic-gray">
                    {member.position}
                  </p>
                )}
                <TeamMemberLinks member={member} />
                {member.artist && (
                  <Link
                    to={`/artists/${member.artist.id}`}
                    className="inline-flex min-h-11 items-center pb-2 text-sm font-semibold uppercase tracking-[0.2em] text-metallic-gray underline-offset-4 hover:text-accent hover:underline"
                  >
                    {t('team.artistProfile')}
                  </Link>
                )}
              </div>
            </div>
          </div>
          <div className="sm:w-2/3 p-4 text-white text-center">
            <Title>{t('biography')}</Title>
            <p className="whitespace-pre-line text-white">{member.bio || t('availability.no_info')}</p>
          </div>
        </div>
      </main>
    </>
  );
};

export default TeamMemberPage;
