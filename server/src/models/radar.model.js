// models/radar.model.js
// Tablas de ATKL Radar. Las crea el mismo sequelize.sync() del arranque; el
// worker de Python (radar/src/radar/db.py) las usa con SQL directo, así que:
//   - underscored: columnas en snake_case, iguales en los dos lados;
//   - estados como VARCHAR con `isIn` y no ENUM de Postgres: un ENUM no se
//     puede cambiar con sync({ force: false }) y desalinearía a Python.
// Si agregas o renombras una columna, actualiza db.py y corre
// `uv run pytest tests/test_db.py` contra una base con las tablas.
// Los fingerprints NO viven acá: son .npz en el bucket (ver radar/PLAN.md §4).
import { DataTypes } from 'sequelize'
import sequelize from '../../db/sequelize.js'
import Release from './release.model.js'
import Admin from './admin.model.js'

const opts = (tableName, extra = {}) => ({ tableName, underscored: true, timestamps: true, ...extra })
const estado = (valores, porDefecto) => ({
  type: DataTypes.STRING(20),
  allowNull: false,
  defaultValue: porDefecto,
  validate: { isIn: [valores] },
})

export const TRACK_STATUS = ['pending', 'indexing', 'indexed', 'failed']
// draft: creado en el panel, todavía sin audio.
export const SET_STATUS = ['draft', 'uploaded', 'queued', 'scanning', 'done', 'failed']
export const REVIEW_STATUS = ['pendiente', 'confirmada', 'descartada']
export const JOB_TYPES = ['index_track', 'scan_set', 'reindex_all']
export const JOB_STATUS = ['queued', 'running', 'done', 'failed']

export const RadarTrack = sequelize.define(
  'RadarTrack',
  {
    release_id: { type: DataTypes.INTEGER, allowNull: true },
    // Texto histórico: sobrevive a borrar o renombrar el release.
    title: { type: DataTypes.STRING, allowNull: false },
    artist_credit: { type: DataTypes.STRING, allowNull: false },
    isrc: { type: DataTypes.STRING(12), allowNull: true },
    duration_s: { type: DataTypes.FLOAT, allowNull: true },
    bpm: { type: DataTypes.FLOAT, allowNull: true },
    musical_key: { type: DataTypes.STRING(8), allowNull: true },
    // Original subido desde el panel; el worker lo borra al indexar (D5).
    master_key: { type: DataTypes.STRING, allowNull: true },
    // Copia mono 22,05 kHz FLAC: con ella se reindexa.
    audio_key: { type: DataTypes.STRING, allowNull: true },
    status: estado(TRACK_STATUS, 'pending'),
    error: { type: DataTypes.TEXT, allowNull: true },
    n_hashes: { type: DataTypes.INTEGER, allowNull: true },
    // Versión con la que está indexado HOY.
    algo_version: { type: DataTypes.STRING(16), allowNull: true },
  },
  opts('radar_tracks')
)

export const RadarDj = sequelize.define(
  'RadarDj',
  {
    name: { type: DataTypes.STRING, allowNull: false },
    instagram_url: { type: DataTypes.STRING, allowNull: true },
    soundcloud_url: { type: DataTypes.STRING, allowNull: true },
    ra_url: { type: DataTypes.STRING, allowNull: true },
    country: { type: DataTypes.STRING(2), allowNull: true }, // ISO 3166-1 alfa-2
  },
  opts('radar_djs')
)

export const RadarSet = sequelize.define(
  'RadarSet',
  {
    title: { type: DataTypes.STRING, allowNull: false },
    dj_id: { type: DataTypes.INTEGER, allowNull: true },
    event: { type: DataTypes.STRING, allowNull: true },
    played_on: { type: DataTypes.DATEONLY, allowNull: true },
    // Referencia escrita a mano (SoundCloud, YouTube...): nunca se descarga.
    source_url: { type: DataTypes.STRING(500), allowNull: true },
    audio_key: { type: DataTypes.STRING, allowNull: true }, // NULL si el audio se borró
    size_bytes: { type: DataTypes.BIGINT, allowNull: true },
    duration_s: { type: DataTypes.FLOAT, allowNull: true },
    status: estado(SET_STATUS, 'uploaded'),
    error: { type: DataTypes.TEXT, allowNull: true },
    delete_audio_after_scan: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    audio_deleted_at: { type: DataTypes.DATE, allowNull: true },
  },
  opts('radar_sets')
)

export const RadarDetection = sequelize.define(
  'RadarDetection',
  {
    set_id: { type: DataTypes.INTEGER, allowNull: false },
    track_id: { type: DataTypes.INTEGER, allowNull: false },
    start_s: { type: DataTypes.FLOAT, allowNull: false },
    end_s: { type: DataTypes.FLOAT, allowNull: false },
    confidence: { type: DataTypes.FLOAT, allowNull: false },
    tempo_ratio: { type: DataTypes.FLOAT, allowNull: false },
    pitch_semitones: { type: DataTypes.FLOAT, allowNull: false },
    mode: { type: DataTypes.STRING(12), allowNull: false }, // vinilo | keylock | pitch
    n_matches: { type: DataTypes.INTEGER, allowNull: false },
    algo_version: { type: DataTypes.STRING(16), allowNull: false },
    review_status: estado(REVIEW_STATUS, 'pendiente'),
    reviewed_by: { type: DataTypes.INTEGER, allowNull: true },
    reviewed_at: { type: DataTypes.DATE, allowNull: true },
    clip_key: { type: DataTypes.STRING, allowNull: true }, // Fase 5
  },
  opts('radar_detections', {
    indexes: [{ fields: ['set_id'] }, { fields: ['track_id', 'review_status'] }],
  })
)

export const RadarJob = sequelize.define(
  'RadarJob',
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    type: { type: DataTypes.STRING(20), allowNull: false, validate: { isIn: [JOB_TYPES] } },
    payload: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    status: estado(JOB_STATUS, 'queued'),
    progress: { type: DataTypes.SMALLINT, allowNull: false, defaultValue: 0 },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    max_attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 3 },
    error: { type: DataTypes.TEXT, allowNull: true },
    started_at: { type: DataTypes.DATE, allowNull: true },
    heartbeat_at: { type: DataTypes.DATE, allowNull: true },
    finished_at: { type: DataTypes.DATE, allowNull: true },
  },
  opts('radar_jobs', {
    updatedAt: false,
    // El worker busca "el queued más viejo": índice parcial, chico y exacto.
    indexes: [{ fields: ['created_at'], where: { status: 'queued' } }],
  })
)

// Borrar un release no borra la historia: el track queda con su texto.
RadarTrack.belongsTo(Release, { foreignKey: 'release_id', as: 'release', onDelete: 'SET NULL' })
RadarSet.belongsTo(RadarDj, { foreignKey: 'dj_id', as: 'dj', onDelete: 'SET NULL' })
RadarDj.hasMany(RadarSet, { foreignKey: 'dj_id', as: 'sets' })
RadarDetection.belongsTo(RadarSet, { foreignKey: 'set_id', as: 'set', onDelete: 'CASCADE' })
RadarSet.hasMany(RadarDetection, { foreignKey: 'set_id', as: 'detections' })
// RESTRICT: un track con detecciones no se borra (es evidencia).
RadarDetection.belongsTo(RadarTrack, { foreignKey: 'track_id', as: 'track', onDelete: 'RESTRICT' })
RadarTrack.hasMany(RadarDetection, { foreignKey: 'track_id', as: 'detections' })
RadarDetection.belongsTo(Admin, { foreignKey: 'reviewed_by', as: 'reviewer', onDelete: 'SET NULL' })
