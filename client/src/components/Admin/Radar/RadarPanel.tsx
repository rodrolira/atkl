// Panel de ATKL Radar: catálogo, sets y revisión de detecciones.
// Se carga con React.lazy desde AdminDashboard: no pesa en el resto del panel.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { listarJobs, RadarJob } from '@/app/api/radar';
import { hayJobsActivos } from '@/utils/radar';
import CatalogoRadar from './CatalogoRadar';
import SetsRadar from './SetsRadar';
import SetDetalle from './SetDetalle';
import RankingsRadar from './RankingsRadar';

/** La cola se consulta cada 5 s solo mientras haya algo pendiente o corriendo. */
const CONSULTA_MS = 5000;

type Pestana = 'catalogo' | 'sets' | 'rankings';

const ColaRadar: React.FC<{ jobs: RadarJob[] }> = ({ jobs }) => {
  const { t } = useTranslation();
  const activos = jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  if (activos.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 border border-muted/30 bg-surface p-3 text-sm" role="status" aria-live="polite">
      {activos.map((j) => (
        <div key={j.id} className="flex items-center gap-3">
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-text motion-safe:animate-pulse" />
          <span className="text-text">
            {t(`radar.cola.${j.type}`, { id: j.payload.track_id ?? j.payload.set_id ?? '' })}
          </span>
          <span className="tabular-nums text-muted">
            {j.status === 'queued' ? t('radar.cola.enCola') : `${j.progress} %`}
          </span>
        </div>
      ))}
    </div>
  );
};

const RadarPanel: React.FC = () => {
  const { t } = useTranslation();
  const [pestana, setPestana] = useState<Pestana>('sets');
  const [setAbierto, setSetAbierto] = useState<number | null>(null);
  const [jobs, setJobs] = useState<RadarJob[]>([]);
  const [recarga, setRecarga] = useState(0);
  const activosAntes = useRef(0);

  const consultar = useCallback(async () => {
    try {
      const lista = await listarJobs();
      const activos = lista.filter((j) => j.status === 'queued' || j.status === 'running').length;
      // Terminó algo: las tablas muestran estados nuevos (indexed, done, detecciones).
      if (activos < activosAntes.current) setRecarga((r) => r + 1);
      activosAntes.current = activos;
      setJobs(lista);
    } catch {
      // La cola es informativa: si falla, las tablas siguen funcionando.
    }
  }, []);

  useEffect(() => {
    consultar();
  }, [consultar]);

  const hayActivos = hayJobsActivos(jobs);
  useEffect(() => {
    if (!hayActivos) return undefined;
    const id = window.setInterval(consultar, CONSULTA_MS);
    return () => window.clearInterval(id);
  }, [hayActivos, consultar]);

  /** Después de subir o re-escanear: refresca filas y arranca la consulta. */
  const alEncolar = useCallback(() => {
    setRecarga((r) => r + 1);
    consultar();
  }, [consultar]);

  const cambiarPestana = (p: Pestana) => {
    setPestana(p);
    setSetAbierto(null);
  };

  return (
    <div className="flex w-full min-w-0 flex-col gap-6 text-left">
      <p className="max-w-3xl text-muted">{t('radar.intro')}</p>

      <div role="tablist" aria-label="Radar" className="flex gap-1 border-b border-muted/30">
        {(['sets', 'catalogo', 'rankings'] as Pestana[]).map((p) => (
          <button
            key={p}
            type="button"
            role="tab"
            aria-selected={pestana === p}
            onClick={() => cambiarPestana(p)}
            className={`min-h-11 px-4 font-bold ${pestana === p ? 'border-b-2 border-text text-text' : 'text-muted hover:text-text'}`}
          >
            {t(`radar.tabs.${p}`)}
          </button>
        ))}
      </div>

      <ColaRadar jobs={jobs} />

      <div role="tabpanel">
        {pestana === 'catalogo' && <CatalogoRadar recarga={recarga} onEncolado={alEncolar} />}
        {pestana === 'rankings' && <RankingsRadar />}
        {pestana === 'sets' && setAbierto === null && (
          <SetsRadar recarga={recarga} onEncolado={alEncolar} onAbrir={setSetAbierto} />
        )}
        {pestana === 'sets' && setAbierto !== null && (
          <SetDetalle setId={setAbierto} recarga={recarga} onVolver={() => setSetAbierto(null)} onEncolado={alEncolar} />
        )}
      </div>
    </div>
  );
};

export default RadarPanel;
