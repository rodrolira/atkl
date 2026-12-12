/**
 * Funciones puras del panel de Radar (sin React): se prueban en
 * utils/__tests__/radar.test.ts.
 */

/** 3723.4 → "1:02:03"; 75 → "1:15". Los sets duran horas, los tracks minutos. */
export const formatoTiempo = (segundos: number): string => {
  const total = Math.max(0, Math.floor(segundos));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
};

/**
 * Posición de una detección en la línea de tiempo, en % del set. Un ancho
 * mínimo de 0,6 % deja visible (y clickeable) un tramo de pocos segundos en
 * un set de dos horas.
 */
export const tramoEnLinea = (inicio: number, fin: number, duracion: number) => {
  if (!(duracion > 0)) return { left: 0, width: 0 };
  const width = Math.min(100, Math.max(0.6, ((fin - inicio) / duracion) * 100));
  // Si el ancho mínimo lo empuja fuera, se corre hacia la izquierda.
  const left = Math.min(100 - width, Math.max(0, (inicio / duracion) * 100));
  return { left, width };
};

/**
 * MIME que el servidor acepta. Windows no siempre informa el tipo de un .flac
 * o .aiff (file.type llega vacío), así que se cae a la extensión. null = no se
 * sube.
 */
const POR_EXTENSION: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
};
const ACEPTADOS = new Set([
  'audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/flac', 'audio/x-flac',
  'audio/aiff', 'audio/x-aiff', 'audio/aac', 'audio/mp4', 'audio/x-m4a',
]);

export const tipoDeAudio = (archivo: { name: string; type: string }): string | null => {
  if (ACEPTADOS.has(archivo.type)) return archivo.type;
  const extension = archivo.name.split('.').pop()?.toLowerCase() ?? '';
  return POR_EXTENSION[extension] ?? null;
};

export const ACCEPT_AUDIO = Object.keys(POR_EXTENSION).map((e) => `.${e}`).join(',');

/** ¿Hay que seguir consultando la cola? Solo mientras algo esté pendiente o corriendo. */
export const hayJobsActivos = (jobs: Array<{ status: string }>): boolean =>
  jobs.some((j) => j.status === 'queued' || j.status === 'running');

/** 0.873 → "87 %". */
export const porcentaje = (valor: number): string => `${Math.round(valor * 100)} %`;

/** 1.04 → "+4,0 %": cuánto aceleró el DJ el track. */
export const cambioDeTempo = (ratio: number): string => {
  const pct = (ratio - 1) * 100;
  const signo = pct > 0.05 ? '+' : pct < -0.05 ? '−' : '±';
  return `${signo}${Math.abs(pct).toFixed(1).replace('.', ',')} %`;
};
