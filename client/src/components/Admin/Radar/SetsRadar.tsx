// Sets de DJ: alta (con DJ nuevo al vuelo), subida del audio y entrada al detalle.
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FaTrash } from 'react-icons/fa';
import { borrarSet, crearDj, crearSet, listarDjs, listarSets, RadarDj, RadarSet } from '@/app/api/radar';
import { mensajeDeError } from '@/utils/errores';
import { formatoTiempo } from '@/utils/radar';
import { claseBoton, claseBotonPrincipal, claseCampo, claseCelda, Estado, SubirAudio } from './radarUi';

const VACIO = { title: '', dj_id: '', event: '', played_on: '', source_url: '' };
const NUEVO_DJ = 'nuevo';

interface Props {
  recarga: number;
  onEncolado: () => void;
  onAbrir: (id: number) => void;
}

const SetsRadar: React.FC<Props> = ({ recarga, onEncolado, onAbrir }) => {
  const { t } = useTranslation();
  const [sets, setSets] = useState<RadarSet[] | null>(null);
  const [djs, setDjs] = useState<RadarDj[]>([]);
  const [form, setForm] = useState(VACIO);
  const [djNuevo, setDjNuevo] = useState({ name: '', country: '' });
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [borrarAudio, setBorrarAudio] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const [s, d] = await Promise.all([listarSets(), listarDjs()]);
      setSets(s);
      setDjs(d);
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.cargar')));
    }
  }, [t]);

  useEffect(() => {
    cargar();
  }, [cargar, recarga]);

  const cambiar = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [e.target.name]: e.target.value }));

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    setGuardando(true);
    setError(null);
    try {
      let djId = form.dj_id && form.dj_id !== NUEVO_DJ ? Number(form.dj_id) : null;
      if (form.dj_id === NUEVO_DJ) djId = (await crearDj({ name: djNuevo.name, country: djNuevo.country })).id;
      const set = await crearSet({ ...form, dj_id: djId, delete_audio_after_scan: borrarAudio });
      setForm(VACIO);
      setBorrarAudio(false);
      setDjNuevo({ name: '', country: '' });
      await cargar();
      onAbrir(set.id);
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.guardar')));
    } finally {
      setGuardando(false);
    }
  };

  const borrar = async (set: RadarSet) => {
    if (!window.confirm(t('radar.sets.confirmarBorrar', { titulo: set.title }))) return;
    try {
      await borrarSet(set.id);
      await cargar();
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.borrar')));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={guardar} className="grid grid-cols-1 gap-3 border border-muted/30 p-4 md:grid-cols-6" aria-label={t('radar.sets.nuevo')}>
        <label className="md:col-span-3 text-sm text-muted">
          {t('radar.campos.titulo')}
          <input name="title" required value={form.title} onChange={cambiar} className={claseCampo} />
        </label>
        <label className="md:col-span-3 text-sm text-muted">
          DJ
          <select name="dj_id" value={form.dj_id} onChange={cambiar} className={claseCampo}>
            <option value="">{t('radar.sets.sinDj')}</option>
            {djs.map((dj) => (
              <option key={dj.id} value={dj.id}>
                {dj.name}
                {dj.country ? ` (${dj.country})` : ''}
              </option>
            ))}
            <option value={NUEVO_DJ}>{t('radar.sets.djNuevo')}</option>
          </select>
        </label>
        {form.dj_id === NUEVO_DJ && (
          <>
            <label className="md:col-span-4 text-sm text-muted">
              {t('radar.sets.nombreDj')}
              <input required value={djNuevo.name} onChange={(e) => setDjNuevo((d) => ({ ...d, name: e.target.value }))} className={claseCampo} />
            </label>
            <label className="md:col-span-2 text-sm text-muted">
              {t('radar.sets.pais')}
              <input maxLength={2} placeholder="CL" value={djNuevo.country} onChange={(e) => setDjNuevo((d) => ({ ...d, country: e.target.value }))} className={`${claseCampo} uppercase`} />
            </label>
          </>
        )}
        <label className="md:col-span-2 text-sm text-muted">
          {t('radar.sets.evento')}
          <input name="event" value={form.event} onChange={cambiar} className={claseCampo} />
        </label>
        <label className="md:col-span-2 text-sm text-muted">
          {t('radar.sets.fecha')}
          <input name="played_on" type="date" value={form.played_on} onChange={cambiar} className={claseCampo} />
        </label>
        <label className="md:col-span-2 text-sm text-muted">
          {t('radar.sets.fuente')}
          <input name="source_url" type="url" placeholder="https://" value={form.source_url} onChange={cambiar} className={claseCampo} />
        </label>
        <p className="md:col-span-4 text-xs text-muted">{t('radar.sets.fuenteNota')}</p>
        <label className="md:col-span-4 flex min-h-11 items-center gap-3 text-sm text-text">
          <input type="checkbox" checked={borrarAudio} onChange={(e) => setBorrarAudio(e.target.checked)} className="h-5 w-5 accent-accent" />
          {t('radar.sets.borrarAudio')}
        </label>
        <div className="md:col-span-2">
          <button type="submit" disabled={guardando} className={`${claseBotonPrincipal} w-full`}>
            {t('radar.sets.agregar')}
          </button>
        </div>
      </form>

      {error && (
        <div className="border border-accent p-3 text-accent" role="alert">
          {error}
        </div>
      )}

      <div className="w-full overflow-x-auto border border-muted/30">
        {sets === null ? (
          <p className="p-4 text-muted">{t('radar.cargando')}</p>
        ) : sets.length === 0 ? (
          <p className="p-4 text-muted">{t('radar.sets.vacio')}</p>
        ) : (
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{t('radar.tabs.sets')}</caption>
            <thead>
              <tr className="text-left text-muted">
                <th className={claseCelda}>Set</th>
                <th className={claseCelda}>{t('radar.sets.fecha')}</th>
                <th className={claseCelda}>{t('radar.campos.duracion')}</th>
                <th className={claseCelda}>{t('radar.campos.estado')}</th>
                <th className={claseCelda}>{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {sets.map((set) => (
                <tr key={set.id} className="border-t border-muted/30">
                  <td className={claseCelda}>
                    <button type="button" onClick={() => onAbrir(set.id)} className="min-h-11 text-left hover:underline">
                      <span className="block text-text">{set.title}</span>
                      <span className="text-muted">{[set.dj?.name, set.event].filter(Boolean).join(' · ') || '—'}</span>
                    </button>
                  </td>
                  <td className={`${claseCelda} tabular-nums text-muted`}>{set.played_on ?? '—'}</td>
                  <td className={`${claseCelda} tabular-nums text-muted`}>{set.duration_s ? formatoTiempo(set.duration_s) : '—'}</td>
                  <td className={claseCelda}>
                    <Estado grupo="set" valor={set.status} error={set.error} />
                  </td>
                  <td className={`${claseCelda} flex flex-wrap items-center gap-2`}>
                    {set.status === 'draft' || set.status === 'failed' ? (
                      <SubirAudio destino="sets" id={set.id} etiqueta={t('radar.sets.subirAudio')} onSubido={onEncolado} />
                    ) : (
                      <button type="button" className={claseBoton} onClick={() => onAbrir(set.id)}>
                        {t('radar.sets.ver')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => borrar(set)}
                      aria-label={t('radar.sets.borrar', { titulo: set.title })}
                      className="min-h-11 min-w-11 text-muted hover:text-text"
                    >
                      <FaTrash aria-hidden="true" className="mx-auto" />
                    </button>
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

export default SetsRadar;
