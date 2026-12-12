// api/radar.ts — /api/radar (solo admin). El audio no pasa por la API: se
// pide una URL firmada, se sube directo al bucket y se confirma.
import axios from 'axios';
import api from './axios';

export type EstadoTrack = 'pending' | 'indexing' | 'indexed' | 'failed';
export type EstadoSet = 'draft' | 'uploaded' | 'queued' | 'scanning' | 'done' | 'failed';
export type EstadoRevision = 'pendiente' | 'confirmada' | 'descartada';

export interface RadarTrack {
  id: number;
  title: string;
  artist_credit: string;
  release_id: number | null;
  release?: { id: number; title: string } | null;
  isrc: string | null;
  bpm: number | null;
  musical_key: string | null;
  duration_s: number | null;
  status: EstadoTrack;
  error: string | null;
  n_hashes: number | null;
  algo_version: string | null;
}

export interface RadarDj {
  id: number;
  name: string;
  country: string | null;
  instagram_url?: string | null;
  soundcloud_url?: string | null;
  ra_url?: string | null;
}

export interface RadarSet {
  id: number;
  title: string;
  dj_id: number | null;
  dj?: RadarDj | null;
  event: string | null;
  played_on: string | null;
  source_url: string | null;
  size_bytes: number | null;
  duration_s: number | null;
  status: EstadoSet;
  error: string | null;
  delete_audio_after_scan: boolean;
  audio_deleted_at: string | null;
  created_at: string;
}

export interface RadarDeteccion {
  id: number;
  track_id: number;
  track: { id: number; title: string; artist_credit: string; isrc: string | null } | null;
  start_s: number;
  end_s: number;
  confidence: number;
  tempo_ratio: number;
  pitch_semitones: number;
  mode: string;
  n_matches: number;
  review_status: EstadoRevision;
  reviewed_at: string | null;
  tiene_clip: boolean;
}

export interface Rango {
  desde?: string;
  hasta?: string;
}

export interface RadarRankings {
  tracks: Array<{ id: number; title: string; artist_credit: string; sets: number; djs: number; detecciones: number }>;
  djs: Array<{ id: number; name: string; country: string | null; sets: number; tracks: number; detecciones: number }>;
  evolucion: Array<{ mes: string; detecciones: number; sets: number }>;
}

export interface RadarSetDetalle extends RadarSet {
  tiene_audio: boolean;
  detecciones: RadarDeteccion[];
}

export interface RadarJob {
  id: number;
  type: 'index_track' | 'scan_set' | 'reindex_all';
  payload: { track_id?: number; set_id?: number };
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: number;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

interface Firma {
  key: string;
  url: string;
  headers: Record<string, string>;
}

export type DatosTrack = Partial<Pick<RadarTrack, 'title' | 'artist_credit' | 'release_id' | 'isrc' | 'bpm' | 'musical_key'>>;
export type DatosDj = Partial<Omit<RadarDj, 'id'>>;
export type DatosSet = Partial<
  Pick<RadarSet, 'title' | 'dj_id' | 'event' | 'played_on' | 'source_url' | 'delete_audio_after_scan'>
>;

const datos = <T,>(p: Promise<{ data: T }>) => p.then((r) => r.data);

export const listarTracks = () => datos<RadarTrack[]>(api.get('/radar/tracks'));
export const crearTrack = (t: DatosTrack) => datos<RadarTrack>(api.post('/radar/tracks', t));
export const borrarTrack = (id: number) => api.delete(`/radar/tracks/${id}`);

export const listarDjs = () => datos<RadarDj[]>(api.get('/radar/djs'));
export const crearDj = (d: DatosDj) => datos<RadarDj>(api.post('/radar/djs', d));

export const listarSets = () => datos<RadarSet[]>(api.get('/radar/sets'));
export const crearSet = (s: DatosSet) => datos<RadarSet>(api.post('/radar/sets', s));
export const borrarSet = (id: number) => api.delete(`/radar/sets/${id}`);
export const detalleSet = (id: number) => datos<RadarSetDetalle>(api.get(`/radar/sets/${id}`));
export const audioDelSet = (id: number) => datos<{ url: string }>(api.get(`/radar/sets/${id}/audio`));
export const reescanearSet = (id: number) => api.post(`/radar/sets/${id}/rescan`);

export const revisarDeteccion = (id: number, review_status: EstadoRevision) =>
  datos<RadarDeteccion>(api.put(`/radar/detections/${id}`, { review_status }));

export const listarJobs = () => datos<RadarJob[]>(api.get('/radar/jobs'));

/** Fechas vacías no viajan: el servidor las toma como "sin límite". */
const sinVacios = (r: Rango) => Object.fromEntries(Object.entries(r).filter(([, v]) => v));

export const obtenerRankings = (rango: Rango) =>
  datos<RadarRankings>(api.get('/radar/rankings', { params: sinVacios(rango) }));
export const urlClip = (id: number) => datos<{ url: string }>(api.get(`/radar/detections/${id}/clip`));

/** El CSV viene con JWT (axios), no por un <a href>: se baja como blob y se guarda con un link temporal. */
export const descargarCsv = async (rango: Rango) => {
  const r = await api.get<Blob>('/radar/detections.csv', { params: sinVacios(rango), responseType: 'blob' });
  // El nombre se arma acá: leer Content-Disposition entre orígenes exigiría exponerlo en CORS.
  const nombre = `atkl-radar-detecciones-${new Date().toISOString().slice(0, 10)}.csv`;
  const url = URL.createObjectURL(r.data);
  Object.assign(document.createElement('a'), { href: url, download: nombre }).click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
};

/**
 * Firma → PUT directo al bucket → confirmación. El PUT usa axios "pelado":
 * la instancia de la API agrega el JWT, y el token no tiene por qué viajar
 * al bucket.
 */
export const subirAudio = async (
  destino: 'tracks' | 'sets',
  id: number,
  archivo: File,
  contentType: string,
  alProgresar: (fraccion: number) => void
): Promise<{ despierto: boolean }> => {
  const firma = await datos<Firma>(
    api.post(`/radar/${destino}/${id}/upload`, { content_type: contentType, size: archivo.size })
  );
  await axios.put(firma.url, archivo, {
    headers: firma.headers,
    onUploadProgress: (e) => alProgresar(e.total ? e.loaded / e.total : 0),
  });
  return datos(api.post(`/radar/${destino}/${id}/upload/confirm`, { key: firma.key }));
};
