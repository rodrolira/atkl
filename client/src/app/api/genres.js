import api, { catalogo } from './axios';

// Por el CDN como el resto del catálogo: GenreProvider se monta global, así
// que esto salía en cada visita pública aunque los géneros solo se usen en los
// formularios del panel.
export const getGenresRequest = () => catalogo.get('/genres');

export const getGenreRequest = (id) => api.get(`/genres/${id}`);
