// Piezas compartidas del panel de Radar.
import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { subirAudio } from '@/app/api/radar';
import { ACCEPT_AUDIO, tipoDeAudio } from '@/utils/radar';
import { mensajeDeError } from '@/utils/errores';

export const claseCampo =
  'h-11 w-full border border-muted/30 bg-bg px-3 text-text focus:border-accent focus:outline-none';
export const claseBoton =
  'min-h-11 px-4 font-bold border border-muted/40 text-text hover:bg-surface disabled:opacity-50';
export const claseBotonPrincipal = 'min-h-11 px-4 font-bold bg-text text-bg hover:opacity-90 disabled:opacity-50';
// text-left explícito: el CSS global centra los td.
export const claseCelda = 'px-3 py-2 text-left align-middle';

/** Estados "vivos" llevan un punto que late; el texto siempre dice el estado. */
const VIVOS = new Set(['indexing', 'queued', 'scanning', 'pending']);

export const Estado: React.FC<{ grupo: 'track' | 'set'; valor: string; error?: string | null }> = ({ grupo, valor, error }) => {
  const { t } = useTranslation();
  const fallo = valor === 'failed';
  return (
    <span
      className={`inline-flex items-center gap-2 text-xs uppercase tracking-wider ${fallo ? 'text-accent' : 'text-muted'}`}
      title={error ?? undefined}
    >
      <span
        aria-hidden="true"
        className={`h-2 w-2 rounded-full ${fallo ? 'bg-accent' : valor === 'indexed' || valor === 'done' ? 'bg-text' : 'bg-muted'} ${VIVOS.has(valor) ? 'motion-safe:animate-pulse' : ''}`}
      />
      {t(`radar.estado.${grupo}.${valor}`)}
    </span>
  );
};

interface SubirAudioProps {
  destino: 'tracks' | 'sets';
  id: number;
  etiqueta: string;
  onSubido: () => void;
}

/** Elegir archivo → barra de progreso → "en cola". El archivo va directo al bucket. */
export const SubirAudio: React.FC<SubirAudioProps> = ({ destino, id, etiqueta, onSubido }) => {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [progreso, setProgreso] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const elegir = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const archivo = e.target.files?.[0];
    e.target.value = '';
    if (!archivo) return;
    const tipo = tipoDeAudio(archivo);
    if (!tipo) {
      setError(t('radar.subida.formato'));
      return;
    }
    setError(null);
    setProgreso(0);
    try {
      await subirAudio(destino, id, archivo, tipo, setProgreso);
      onSubido();
    } catch (err) {
      setError(mensajeDeError(err, t('radar.subida.error')));
    } finally {
      setProgreso(null);
    }
  };

  return (
    <div className="flex flex-col gap-1">
      <input ref={input} type="file" accept={ACCEPT_AUDIO} className="sr-only" tabIndex={-1} onChange={elegir} aria-hidden="true" />
      {progreso === null ? (
        <button type="button" className={claseBoton} onClick={() => input.current?.click()}>
          {etiqueta}
        </button>
      ) : (
        <div className="min-w-40" role="status" aria-live="polite">
          <div className="h-2 w-full bg-surface" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progreso * 100)} aria-label={t('radar.subida.subiendo')}>
            <div className="h-full bg-text transition-[width]" style={{ width: `${progreso * 100}%` }} />
          </div>
          <span className="text-xs text-muted">
            {t('radar.subida.subiendo')} {Math.round(progreso * 100)} %
          </span>
        </div>
      )}
      {error && (
        <span className="text-xs text-accent" role="alert">
          {error}
        </span>
      )}
    </div>
  );
};
