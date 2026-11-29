import api, { catalogo } from './axios';

const TEAM_FIELDS = [
  'name',
  'position',
  'bio',
  'email',
  'instagram_link',
  'soundcloud_link',
  'linkedin_link',
  'display_order',
  'is_active',
  'artist_id',
];

/**
 * A diferencia de artists.js, un campo vacío SÍ se manda (como ""): el server
 * lo guarda como null, y así borrar un link en el panel lo borra de verdad.
 * Solo se omite lo que no vino (undefined), para las ediciones parciales como
 * activar/desactivar o cambiar el orden.
 */
const toFormData = (member) => {
  const formData = new FormData();

  TEAM_FIELDS.forEach((field) => {
    const value = member[field];
    if (value !== undefined) {
      formData.append(field, value === null ? '' : String(value));
    }
  });

  if (member.image instanceof File) {
    formData.append('image', member.image);
  }

  return formData;
};

// Público: va por el CDN de Vercel en producción, igual que artists y releases.
export const getTeamRequest = ({ fresh = false } = {}) =>
  catalogo.get('/team', {
    params: { limit: 100, ...(fresh ? { t: Date.now() } : {}) },
  });

// Admin: incluye inactivos y va directo a la API, nunca por el CDN.
export const getAllTeamRequest = () => api.get('/team/all');

export const getTeamMemberRequest = (id) => api.get(`/team/${id}`);

export const createTeamMemberRequest = (member) => api.post('/team', toFormData(member));

export const updateTeamMemberRequest = (id, member) => api.put(`/team/${id}`, toFormData(member));

export const deleteTeamMemberRequest = (id) => api.delete(`/team/${id}`);
