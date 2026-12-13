// Catálogo de Radar: los tracks del sello que se buscan en los sets.
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FaTrash } from 'react-icons/fa';
import { borrarTrack, crearTrack, listarTracks, RadarTrack } from '@/app/api/radar';
import { useReleases } from '@/contexts/ReleaseContext';
import { mensajeDeError } from '@/utils/errores';
import { formatoTiempo } from '@/utils/radar';
import { claseBotonPrincipal, claseCampo, claseCelda, Estado, SubirAudio } from './radarUi';

const VACIO = { title: '', artist_credit: '', release_id: '', isrc: '', bpm: '' };

const CatalogoRadar: React.FC<{ recarga: number; onEncolado: () => void }> = ({ recarga, onEncolado }) => {
  const { t } = useTranslation();
  const { releases } = useReleases();
  const [tracks, setTracks] = useState<RadarTrack[] | null>(null);
  const [form, setForm] = useState(VACIO);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    try {
      setTracks(await listarTracks());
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
      await crearTrack({
        title: form.title,
        artist_credit: form.artist_credit,
        release_id: form.release_id ? Number(form.release_id) : null,
        isrc: form.isrc,
        bpm: form.bpm ? Number(form.bpm) : null,
      });
      setForm(VACIO);
      await cargar();
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.guardar')));
    } finally {
      setGuardando(false);
    }
  };

  const borrar = async (track: RadarTrack) => {
    if (!window.confirm(t('radar.catalogo.confirmarBorrar', { titulo: track.title }))) return;
    try {
      await borrarTrack(track.id);
      await cargar();
    } catch (err) {
      setError(mensajeDeError(err, t('radar.errores.borrar')));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <form onSubmit={guardar} className="grid grid-cols-1 gap-3 border border-muted/30 p-4 md:grid-cols-6" aria-label={t('radar.catalogo.nuevo')}>
        <label className="md:col-span-2 text-sm text-muted">
          {t('radar.campos.titulo')}
          <input name="title" required value={form.title} onChange={cambiar} className={claseCampo} />
        </label>
        <label className="md:col-span-2 text-sm text-muted">
          {t('radar.campos.artista')}
          <input name="artist_credit" required value={form.artist_credit} onChange={cambiar} className={claseCampo} />
        </label>
        <label className="text-sm text-muted">
          ISRC
          <input name="isrc" value={form.isrc} onChange={cambiar} maxLength={12} className={claseCampo} />
        </label>
        <label className="text-sm text-muted">
          BPM
          <input name="bpm" type="number" min={40} max={250} step="0.1" value={form.bpm} onChange={cambiar} className={claseCampo} />
        </label>
        <label className="md:col-span-4 text-sm text-muted">
          {t('radar.campos.release')}
          <select name="release_id" value={form.release_id} onChange={cambiar} className={claseCampo}>
            <option value="">{t('radar.campos.sinRelease')}</option>
            {releases.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
              </option>
            ))}
          </select>
        </label>
        <div className="md:col-span-2 flex items-end">
          <button type="submit" disabled={guardando} className={`${claseBotonPrincipal} w-full`}>
            {t('radar.catalogo.agregar')}
          </button>
        </div>
      </form>

      {error && (
        <div className="border border-accent p-3 text-accent" role="alert">
          {error}
        </div>
      )}

      <div className="w-full overflow-x-auto border border-muted/30">
        {tracks === null ? (
          <p className="p-4 text-muted">{t('radar.cargando')}</p>
        ) : tracks.length === 0 ? (
          <p className="p-4 text-muted">{t('radar.catalogo.vacio')}</p>
        ) : (
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">{t('radar.tabs.catalogo')}</caption>
            <thead>
              <tr className="text-left text-muted">
                <th className={claseCelda}>{t('radar.campos.track')}</th>
                <th className={claseCelda}>{t('radar.campos.release')}</th>
                <th className={claseCelda}>{t('radar.campos.duracion')}</th>
                <th className={claseCelda}>{t('radar.campos.estado')}</th>
                <th className={claseCelda}>{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {tracks.map((track) => (
                <tr key={track.id} className="border-t border-muted/30">
                  <td className={claseCelda}>
                    <span className="block text-text">{track.title}</span>
                    <span className="text-muted">{track.artist_credit}</span>
                  </td>
                  <td className={`${claseCelda} text-muted`}>{track.release?.title ?? '—'}</td>
                  <td className={`${claseCelda} tabular-nums text-muted`}>{track.duration_s ? formatoTiempo(track.duration_s) : '—'}</td>
                  <td className={claseCelda}>
                    <Estado grupo="track" valor={track.status} error={track.error} />
                  </td>
                  <td className={`${claseCelda} flex flex-wrap items-center gap-2`}>
                    <SubirAudio
                      destino="tracks"
                      id={track.id}
                      etiqueta={track.status === 'indexed' ? t('radar.catalogo.reemplazar') : t('radar.catalogo.subirMaster')}
                      onSubido={onEncolado}
                    />
                    <button
                      type="button"
                      onClick={() => borrar(track)}
                      aria-label={t('radar.catalogo.borrar', { titulo: track.title })}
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

export default CatalogoRadar;
