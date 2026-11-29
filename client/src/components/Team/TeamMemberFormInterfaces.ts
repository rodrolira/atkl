/** Valores del formulario: todo string salvo la imagen, el orden y el activo. */
export interface TeamMemberFormValues {
  name: string;
  position: string;
  email: string;
  bio: string;
  instagram_link: string;
  soundcloud_link: string;
  linkedin_link: string;
  display_order: number;
  is_active: boolean;
  /** '' = sin vínculo con un artista. */
  artist_id: number | '';
  /** Archivo nuevo elegido en el input; '' si no se cambió la foto. */
  image: File | '';
}

export const TEAM_LINK_FIELDS = ['instagram_link', 'soundcloud_link', 'linkedin_link'] as const;

export const emptyTeamMemberValues: TeamMemberFormValues = {
  name: '',
  position: '',
  email: '',
  bio: '',
  instagram_link: '',
  soundcloud_link: '',
  linkedin_link: '',
  display_order: 0,
  is_active: true,
  artist_id: '',
  image: '',
};
