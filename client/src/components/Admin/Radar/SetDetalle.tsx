// Detalle de un set: reproductor, línea de tiempo de detecciones y revisión.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  audioDelSet, detalleSet, EstadoRevision, RadarDeteccion, RadarSetDetalle, reescanearSet, revisarDeteccion, urlClip,
} from '@/app/api/radar';
import { mensajeDeError } from '@/utils/errores';
import { cambioDeTempo, fichaPrensa, formatoTiempo, porcentaje, tramoEnLinea } from '@/utils/radar';
import { claseBoton, claseCelda, Estado, SubirAudio } from './radarUi';

/** Cada estado se distingue por forma además de tono: borde punteado, relleno, rayado. */
const ESTILO_TRAMO: Record<EstadoRevision, string> = {
  pendiente: 'border-2 border-dashed border-text/80 bg-text/15',
  confirmada: 'bg-text border-2 border-text',
  descartada: 'border border-muted/50 opacity-60',
};
const RAYADO = { backgroundImage: 'repeating-linear-gradient(135deg, rgb(var(--muted) / .5) 0 2px, transparent 2px 6px)' };

interface Props {
  setId: number;
  recarga: number;
  onVolver: () => void;
  onEncolado: () => void;
}

const SetDetalle: React.FC<Props> = ({ setId, recarga, onVolver, onEncolado }) => {
  const { t } = useTranslation();
  const audio = useRef<HTMLAudioElement>(null);
  const [set, setSet] = useState<RadarSetDetalle | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reintentoUrl = useRef(false);

  const cargar = useCallback(async () => {
    try {
      setSet(await detalleSet(setId));
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.cargar')));
    }
  }, [setId, t]);

  useEffect(() => {
    cargar();
  }, [cargar, recarga]);

  const pedirUrl = useCallback(async () => {
    try {
      setUrl((await audioDelSet(setId)).url);
    } catch {
      setUrl(null);
    }
  }, [setId]);

  useEffect(() => {
    if (set?.tiene_audio && !url) pedirUrl();
  }, [set?.tiene_audio, url, pedirUrl]);

  /** La URL firmada vence a los 10 min: si el reproductor falla, se pide otra una vez. */
  const alFallarAudio = () => {
    if (reintentoUrl.current) return;
    reintentoUrl.current = true;
    pedirUrl();
  };

  const escuchar = (d: RadarDeteccion) => {
    if (!audio.current) return;
    audio.current.currentTime = d.start_s;
    audio.current.play().catch(() => undefined);
  };

  const revisar = async (d: RadarDeteccion, estado: EstadoRevision) => {
    try {
      const nueva = await revisarDeteccion(d.id, estado);
      setSet((s) => s && { ...s, detecciones: s.detecciones.map((x) => (x.id === d.id ? { ...x, ...nueva, track: x.track } : x)) });
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.guardar')));
    }
  };

  /** La URL firmada ya trae Content-Disposition: attachment, así que navegar a ella descarga sin salir del panel. */
  const descargarClip = async (d: RadarDeteccion) => {
    try {
      window.location.assign((await urlClip(d.id)).url);
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.clip')));
    }
  };

  const [copiada, setCopiada] = useState<number | null>(null);
  const copiarFicha = async (d: RadarDeteccion) => {
    if (!set) return;
    const texto = fichaPrensa(
      {
        track: d.track?.title ?? `#${d.track_id}`, artista: d.track?.artist_credit ?? '', isrc: d.track?.isrc ?? null,
        dj: set.dj?.name ?? null, set: set.title, evento: set.event, fecha: set.played_on,
        inicio_s: d.start_s, fin_s: d.end_s, enlace: set.source_url,
      },
      t
    );
    try {
      await navigator.clipboard.writeText(texto);
      setCopiada(d.id);
      window.setTimeout(() => setCopiada((c) => (c === d.id ? null : c)), 2000);
    } catch {
      setError(t('radar.errores.copiar'));
    }
  };

  const reescanear = async () => {
    try {
      await reescanearSet(setId);
      onEncolado();
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.guardar')));
    }
  };

  if (!set) {
    return <p className="text-muted">{error ?? t('radar.cargando')}</p>;
  }

  const duracion = set.duration_s ?? Math.max(0, ...set.detecciones.map((d) => d.end_s));
  const marcas = [0, 0.25, 0.5, 0.75, 1].map((f) => f * duracion);
  const ocupado = set.status === 'queued' || set.status === 'scanning';

  const textoVacio = !set.tiene_audio ? 'radar.detalle.sinAudio' : ocupado ? 'radar.detalle.escaneando' : 'radar.detalle.vacio';

  return (
    <div className="flex flex-col gap-6 text-left">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <button type="button" onClick={onVolver} className="min-h-11 text-sm text-muted hover:text-text">
            ← {t('radar.sets.volver')}
          </button>
          <h3 className="text-2xl font-bold text-text">{set.title}</h3>
          <p className="text-muted">
            {[set.dj?.name, set.event, set.played_on, duracion ? formatoTiempo(duracion) : null].filter(Boolean).join(' · ')}
          </p>
          <div className="mt-2">
            <Estado grupo="set" valor={set.status} error={set.error} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {set.audio_deleted_at ? (
            <p className="max-w-xs text-sm text-muted">{t('radar.detalle.audioBorrado')}</p>
          ) : set.tiene_audio ? (
            <button type="button" className={claseBoton} disabled={ocupado} onClick={reescanear}>
              {t('radar.sets.reescanear')}
            </button>
          ) : (
            <SubirAudio destino="sets" id={set.id} etiqueta={t('radar.sets.subirAudio')} onSubido={onEncolado} />
          )}
        </div>
      </div>

      {error && (
        <div className="border border-accent p-3 text-accent" role="alert">
          {error}
        </div>
      )}

      {url && (
        // Sin <track> de subtítulos: es un set de DJ, no hay voz que transcribir.
        <audio ref={audio} controls preload="metadata" src={url} onError={alFallarAudio} className="w-full" />
      )}

      <section aria-labelledby="linea-titulo" className="flex flex-col gap-2">
        <h4 id="linea-titulo" className="text-sm uppercase tracking-wider text-muted">
          {t('radar.detalle.linea', { n: set.detecciones.length })}
        </h4>
        <div className="relative h-16 w-full border border-muted/30 bg-surface">
          {set.detecciones.map((d) => {
            const { left, width } = tramoEnLinea(d.start_s, d.end_s, duracion);
            const nombre = d.track?.title ?? `#${d.track_id}`;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => escuchar(d)}
                className={`absolute top-2 bottom-2 overflow-hidden px-1 text-left text-[11px] leading-tight focus:outline focus:outline-2 focus:outline-accent ${ESTILO_TRAMO[d.review_status]} ${d.review_status === 'confirmada' ? 'text-bg' : 'text-text'}`}
                style={{ left: `${left}%`, width: `${width}%`, ...(d.review_status === 'descartada' ? RAYADO : {}) }}
                aria-label={t('radar.detalle.tramo', {
                  track: nombre,
                  desde: formatoTiempo(d.start_s),
                  hasta: formatoTiempo(d.end_s),
                  estado: t(`radar.revision.${d.review_status}`),
                })}
                title={`${nombre} · ${formatoTiempo(d.start_s)}–${formatoTiempo(d.end_s)}`}
              >
                <span className="block truncate">{nombre}</span>
              </button>
            );
          })}
        </div>
        <div className="flex justify-between text-xs tabular-nums text-muted" aria-hidden="true">
          {marcas.map((m) => (
            <span key={m}>{formatoTiempo(m)}</span>
          ))}
        </div>
        <ul className="flex flex-wrap gap-4 text-xs text-muted" aria-label={t('radar.detalle.leyenda')}>
          {(Object.keys(ESTILO_TRAMO) as EstadoRevision[]).map((estado) => (
            <li key={estado} className="flex items-center gap-2">
              <span aria-hidden="true" className={`inline-block h-3 w-6 ${ESTILO_TRAMO[estado]}`} style={estado === 'descartada' ? RAYADO : undefined} />
              {t(`radar.revision.${estado}`)}
            </li>
          ))}
        </ul>
      </section>

      <div className="w-full overflow-x-auto border border-muted/30">
        {set.detecciones.length === 0 ? (
          <p className="p-4 text-muted">{t(textoVacio)}</p>
        ) : (
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{t('radar.detalle.tabla')}</caption>
            <thead>
              <tr className="text-left text-muted">
                <th className={claseCelda}>{t('radar.detalle.tiempo')}</th>
                <th className={claseCelda}>{t('radar.campos.track')}</th>
                <th className={claseCelda}>{t('radar.detalle.confianza')}</th>
                <th className={claseCelda}>{t('radar.detalle.tempo')}</th>
                <th className={claseCelda}>{t('radar.campos.estado')}</th>
                <th className={claseCelda}>{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {set.detecciones.map((d) => (
                <tr key={d.id} className={`border-t border-muted/30 ${d.review_status === 'descartada' ? 'opacity-60' : ''}`}>
                  <td className={`${claseCelda} whitespace-nowrap tabular-nums`}>
                    {formatoTiempo(d.start_s)}–{formatoTiempo(d.end_s)}
                  </td>
                  <td className={claseCelda}>
                    <span className="block text-text">{d.track?.title ?? `#${d.track_id}`}</span>
                    <span className="text-muted">{d.track?.artist_credit}</span>
                  </td>
                  <td className={`${claseCelda} tabular-nums`}>{porcentaje(d.confidence)}</td>
                  <td className={`${claseCelda} whitespace-nowrap tabular-nums text-muted`}>
                    {cambioDeTempo(d.tempo_ratio)} · {d.mode}
                  </td>
                  <td className={`${claseCelda} text-xs uppercase tracking-wider`}>{t(`radar.revision.${d.review_status}`)}</td>
                  <td className={`${claseCelda} flex flex-wrap gap-2`}>
                    {url && (
                      <button type="button" className={claseBoton} onClick={() => escuchar(d)}>
                        {t('radar.detalle.escuchar')}
                      </button>
                    )}
                    {d.review_status === 'confirmada' && (
                      <>
                        {d.tiene_clip && (
                          <button type="button" className={claseBoton} onClick={() => descargarClip(d)}>
                            {t('radar.detalle.clip')}
                          </button>
                        )}
                        <button type="button" className={claseBoton} onClick={() => copiarFicha(d)}>
                          {copiada === d.id ? t('radar.detalle.fichaCopiada') : t('radar.detalle.ficha')}
                        </button>
                      </>
                    )}
                    {d.review_status === 'pendiente' ? (
                      <>
                        <button type="button" className={claseBoton} onClick={() => revisar(d, 'confirmada')}>
                          {t('radar.detalle.confirmar')}
                        </button>
                        <button type="button" className={claseBoton} onClick={() => revisar(d, 'descartada')}>
                          {t('radar.detalle.descartar')}
                        </button>
                      </>
                    ) : (
                      <button type="button" className={claseBoton} onClick={() => revisar(d, 'pendiente')}>
                        {t('radar.detalle.deshacer')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export default SetDetalle;
