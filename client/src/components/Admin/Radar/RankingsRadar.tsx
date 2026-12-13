// Rankings y exportes. Todo lo que se cuenta acá es lo CONFIRMADO por una
// persona: una detección pendiente no es evidencia todavía.
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { descargarCsv, obtenerRankings, RadarRankings, Rango } from '@/app/api/radar';
import { mensajeDeError } from '@/utils/errores';
import { claseBoton, claseCampo, claseCelda } from './radarUi';
import GraficoMensual from './GraficoMensual';

type Atajo = '30d' | '12m' | 'todo';
type Orden = 'sets' | 'djs';

const haceDias = (dias: number) => new Date(Date.now() - dias * 86_400_000).toISOString().slice(0, 10);
const ATAJOS: Record<Atajo, () => Rango> = {
  '30d': () => ({ desde: haceDias(30) }),
  '12m': () => ({ desde: haceDias(365) }),
  todo: () => ({}),
};

const RankingsRadar: React.FC = () => {
  const { t } = useTranslation();
  const [rango, setRango] = useState<Rango>({});
  const [datos, setDatos] = useState<RadarRankings | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [orden, setOrden] = useState<Orden>('sets');
  const [exportando, setExportando] = useState(false);

  useEffect(() => {
    let vigente = true;
    setCargando(true);
    obtenerRankings(rango)
      .then((r) => vigente && (setDatos(r), setError(null)))
      .catch((e) => vigente && setError(mensajeDeError(e, t('radar.errores.cargar'))))
      .finally(() => vigente && setCargando(false));
    return () => {
      vigente = false;
    };
  }, [rango, t]);

  const exportar = async () => {
    setExportando(true);
    try {
      await descargarCsv(rango);
    } catch (e) {
      setError(mensajeDeError(e, t('radar.errores.exportar')));
    } finally {
      setExportando(false);
    }
  };

  const tracks = [...(datos?.tracks ?? [])].sort((a, b) =>
    orden === 'djs' ? b.djs - a.djs || b.sets - a.sets : b.sets - a.sets || b.djs - a.djs
  );

  return (
    <div className="flex flex-col gap-6 text-left">
      {/* Una sola fila de filtros, arriba de todo lo que filtran. */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-1" role="group" aria-label={t('radar.rankings.periodo')}>
          {(Object.keys(ATAJOS) as Atajo[]).map((a) => (
            <button key={a} type="button" className={claseBoton} onClick={() => setRango(ATAJOS[a]())}>
              {t(`radar.rankings.atajos.${a}`)}
            </button>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-sm text-muted">
          {t('radar.rankings.desde')}
          <input type="date" className={claseCampo} value={rango.desde ?? ''} max={rango.hasta}
            onChange={(e) => setRango((r) => ({ ...r, desde: e.target.value || undefined }))} />
        </label>
        <label className="flex flex-col gap-1 text-sm text-muted">
          {t('radar.rankings.hasta')}
          <input type="date" className={claseCampo} value={rango.hasta ?? ''} min={rango.desde}
            onChange={(e) => setRango((r) => ({ ...r, hasta: e.target.value || undefined }))} />
        </label>
        <button type="button" className={`${claseBoton} ml-auto`} onClick={exportar} disabled={exportando}>
          {exportando ? t('radar.rankings.exportando') : t('radar.rankings.exportarCsv')}
        </button>
      </div>
      <p className="text-sm text-muted">{t('radar.rankings.nota')}</p>

      {error && <p role="alert" className="text-accent">{error}</p>}

      {/* Al refiltrar se conserva lo anterior, atenuado: sin saltos ni esqueletos. */}
      <div className={`flex flex-col gap-8 transition-opacity ${cargando ? 'opacity-50' : ''}`} aria-busy={cargando}>
        {datos && <GraficoMensual serie={datos.evolucion} />}

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
          <section aria-labelledby="ranking-tracks" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="ranking-tracks" className="text-sm font-bold uppercase tracking-wide text-muted">
                {t('radar.rankings.tracks')}
              </h3>
              <label className="flex items-center gap-2 text-sm text-muted">
                {t('radar.rankings.ordenar')}
                <select className={claseCampo} value={orden} onChange={(e) => setOrden(e.target.value as Orden)}>
                  <option value="sets">{t('radar.rankings.porSets')}</option>
                  <option value="djs">{t('radar.rankings.porDjs')}</option>
                </select>
              </label>
            </div>
            <Tabla
              vacia={t('radar.rankings.sinDatos')}
              columnas={['#', t('radar.campos.track'), t('radar.rankings.sets'), t('radar.rankings.djs')]}
              filas={tracks.map((r, i) => ({
                id: r.id,
                celdas: [i + 1, <Nombre key="n" principal={r.title} secundario={r.artist_credit} />, r.sets, r.djs],
              }))}
            />
          </section>

          <section aria-labelledby="ranking-djs" className="flex flex-col gap-2">
            <h3 id="ranking-djs" className="text-sm font-bold uppercase tracking-wide text-muted">
              {t('radar.rankings.djsTitulo')}
            </h3>
            <Tabla
              vacia={t('radar.rankings.sinDatos')}
              columnas={['#', t('radar.campos.dj'), t('radar.rankings.tracksDistintos'), t('radar.rankings.sets')]}
              filas={(datos?.djs ?? []).map((r, i) => ({
                id: r.id,
                celdas: [i + 1, <Nombre key="n" principal={r.name} secundario={r.country ?? ''} />, r.tracks, r.sets],
              }))}
            />
          </section>
        </div>
      </div>
    </div>
  );
};

const Nombre: React.FC<{ principal: string; secundario: string }> = ({ principal, secundario }) => (
  <>
    <span className="block text-text">{principal}</span>
    {secundario && <span className="block text-sm text-muted">{secundario}</span>}
  </>
);

/** Columnas numéricas a la derecha y con cifras tabulares, para que se comparen de un vistazo. */
const Tabla: React.FC<{
  columnas: string[];
  filas: Array<{ id: number; celdas: React.ReactNode[] }>;
  vacia: string;
}> = ({ columnas, filas, vacia }) => {
  if (filas.length === 0) return <p className="border border-muted/30 p-4 text-muted">{vacia}</p>;
  const numerica = (i: number) => i !== 1;
  return (
    <div className="overflow-x-auto border border-muted/30">
      <table className="w-full border-collapse">
        <thead className="text-sm text-muted">
          <tr>
            {columnas.map((c, i) => (
              <th key={c} scope="col" className={`${claseCelda} ${numerica(i) ? 'text-right' : ''}`}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => (
            <tr key={f.id} className="border-t border-muted/20">
              {f.celdas.map((c, i) => (
                <td key={i} className={`${claseCelda} ${numerica(i) ? 'text-right tabular-nums' : ''}`}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default RankingsRadar;
