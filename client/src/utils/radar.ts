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

export interface PuntoMensual {
  mes: string; // AAAA-MM
  detecciones: number;
  sets: number;
}

/** Del primer al último mes con datos, sin huecos: un mes en cero también es un dato. */
export const mesesContinuos = (serie: PuntoMensual[]): PuntoMensual[] => {
  if (serie.length === 0) return [];
  const porMes = new Map(serie.map((p) => [p.mes, p]));
  const [anio0, mes0] = serie[0].mes.split('-').map(Number);
  const [anio1, mes1] = serie[serie.length - 1].mes.split('-').map(Number);
  const salida: PuntoMensual[] = [];
  for (let i = anio0 * 12 + mes0 - 1; i <= anio1 * 12 + mes1 - 1; i += 1) {
    const mes = `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
    salida.push(porMes.get(mes) ?? { mes, detecciones: 0, sets: 0 });
  }
  return salida;
};

/** Marcas del eje Y en números redondos (paso 1, 2 o 5 × 10ⁿ), a lo más 5 tramos. Conteos: nunca decimales. */
export const ticksLimpios = (max: number): number[] => {
  if (max <= 0) return [0, 1];
  const base = 10 ** Math.floor(Math.log10(max));
  // El paso más fino que deja ≤ 4 tramos, probando desde un orden de magnitud abajo.
  const paso = [0.1, 0.2, 0.5, 1, 2, 5, 10].map((m) => m * base).find((p) => p >= 1 && Math.ceil(max / p) <= 4) ?? base * 10;
  const tope = Math.ceil(max / paso) * paso;
  return Array.from({ length: tope / paso + 1 }, (_, i) => i * paso);
};

export interface DatosFicha {
  track: string;
  artista: string;
  isrc: string | null;
  dj: string | null;
  set: string;
  evento: string | null;
  fecha: string | null;
  inicio_s: number;
  fin_s: number;
  enlace: string | null;
}

type Traducir = (clave: string, opciones?: Record<string, unknown>) => string;

/** Texto plano para pegar en un mail o una nota de prensa: una frase y los datos, sin los vacíos. */
export const fichaPrensa = (d: DatosFicha, t: Traducir): string => {
  const minuto = formatoTiempo(d.inicio_s);
  const lineas = [
    t('radar.ficha.titulo'),
    t('radar.ficha.frase', { track: d.track, artista: d.artista, set: d.set, dj: d.dj ?? t('radar.ficha.sinDj'), minuto }),
    '',
    t('radar.ficha.trackLinea', { track: d.track, artista: d.artista }),
    d.isrc && t('radar.ficha.isrc', { isrc: d.isrc }),
    d.dj && t('radar.ficha.dj', { dj: d.dj }),
    t('radar.ficha.set', { set: d.set }),
    d.evento && t('radar.ficha.evento', { evento: d.evento }),
    d.fecha && t('radar.ficha.fecha', { fecha: d.fecha }),
    t('radar.ficha.tramo', { inicio: minuto, fin: formatoTiempo(d.fin_s) }),
    d.enlace && t('radar.ficha.enlace', { enlace: d.enlace }),
  ];
  return lineas.filter((l): l is string => typeof l === 'string').join('\n');
};

/** 1.04 → "+4,0 %": cuánto aceleró el DJ el track. */
export const cambioDeTempo = (ratio: number): string => {
  const pct = (ratio - 1) * 100;
  const signo = pct > 0.05 ? '+' : pct < -0.05 ? '−' : '±';
  return `${signo}${Math.abs(pct).toFixed(1).replace('.', ',')} %`;
};
