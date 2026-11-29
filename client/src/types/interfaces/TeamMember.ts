/** Miembro del equipo tal como lo devuelve /api/team. */
export interface TeamMember {
  id: number;
  name: string;
  position?: string | null;
  image_url?: string | null;
  bio?: string | null;
  instagram_link?: string | null;
  soundcloud_link?: string | null;
  linkedin_link?: string | null;
  /** Público: solo viene si el miembro quiere mostrarlo. */
  email?: string | null;
  display_order: number;
  is_active: boolean;
  /** Ficha de artista del sello, si el miembro también es artista. */
  artist_id?: number | null;
  artist?: { id: number; artist_name: string } | null;
}

/** Lo que se manda al guardar. `image` es el archivo nuevo, si se eligió uno. */
export type TeamMemberInput = Partial<Omit<TeamMember, 'id' | 'image_url' | 'artist'>> & {
  image?: File | string | null;
};

export interface TeamContextType {
  team: TeamMember[];
  loading: boolean;
  error: string | null;
  /**
   * `all` trae también los inactivos (solo admin, sin CDN); `fresh` saltea el
   * caché del CDN en la lista pública.
   */
  fetchTeam: (opciones?: { fresh?: boolean; all?: boolean }) => Promise<void>;
  createTeamMember: (member: TeamMemberInput) => Promise<TeamMember>;
  updateTeamMember: (id: number, member: TeamMemberInput) => Promise<TeamMember>;
  deleteTeamMember: (id: number) => Promise<void>;
}
