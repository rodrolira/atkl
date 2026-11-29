import React, { createContext, ReactNode, useCallback, useContext, useMemo, useState } from 'react';
import { TeamContextType, TeamMember, TeamMemberInput } from '@/types/interfaces/TeamMember';
import { mensajeDeError } from '@/utils/errores';
import {
  getTeamRequest,
  getAllTeamRequest,
  createTeamMemberRequest,
  updateTeamMemberRequest,
  deleteTeamMemberRequest,
} from '@/app/api/team';

export const TeamContext = createContext<TeamContextType | undefined>(undefined);

export const useTeam = (): TeamContextType => {
  const context = useContext(TeamContext);
  if (!context) {
    throw new Error('useTeam must be used within a TeamProvider');
  }
  return context;
};

/** Mismo orden que el server: display_order y después nombre. */
const ordenar = (lista: TeamMember[]): TeamMember[] =>
  [...lista].sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name));

/**
 * A diferencia de ArtistProvider, no pide nada al montarse: el equipo solo se
 * ve en /team, /team/:id, About y el panel, y cada una lo pide al entrar. Si
 * no, cada visita a la home sumaba una petición más.
 */
export const TeamProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchTeam = useCallback(async (opciones: { fresh?: boolean; all?: boolean } = {}) => {
    setLoading(true);
    setError(null);
    try {
      const { data } = opciones.all ? await getAllTeamRequest() : await getTeamRequest(opciones);
      setTeam(Array.isArray(data) ? ordenar(data) : []);
    } catch (err) {
      console.error('Error fetching team:', err);
      setError(mensajeDeError(err, 'No se pudo cargar el equipo'));
    } finally {
      setLoading(false);
    }
  }, []);

  // Los errores se relanzan: el formulario necesita el motivo del server.
  const createTeamMember = useCallback(async (member: TeamMemberInput) => {
    const { data } = await createTeamMemberRequest(member);
    setTeam((prev) => ordenar([...prev, data]));
    return data as TeamMember;
  }, []);

  const updateTeamMember = useCallback(async (id: number, member: TeamMemberInput) => {
    const { data } = await updateTeamMemberRequest(id, member);
    setTeam((prev) => ordenar(prev.map((m) => (m.id === id ? data : m))));
    return data as TeamMember;
  }, []);

  const deleteTeamMember = useCallback(async (id: number) => {
    await deleteTeamMemberRequest(id);
    setTeam((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const value = useMemo(
    () => ({ team, loading, error, fetchTeam, createTeamMember, updateTeamMember, deleteTeamMember }),
    [team, loading, error, fetchTeam, createTeamMember, updateTeamMember, deleteTeamMember]
  );

  return <TeamContext.Provider value={value}>{children}</TeamContext.Provider>;
};
