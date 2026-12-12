-- Rol de Postgres del worker: sólo lo que usa radar/src/radar/db.py.
-- Correr UNA vez como dueño de la base (el mismo rol de DATABASE_URL de
-- Express, que es el dueño de las tablas), DESPUÉS de crearlas
-- (pnpm --dir server db:radar-tablas):
--
--   psql "<DATABASE_URL del dueño>" -v pw="<contraseña nueva>" -f radar/sql/rol-worker.sql
--
-- Después, en Railway:
--   RADAR_DATABASE_URL=postgresql://radar_worker:<contraseña>@<host>/<base>?sslmode=require
-- Si el worker se ve comprometido no puede leer admins, usuarios ni releases,
-- no puede reescribir títulos ni créditos y no puede borrar detecciones que un
-- humano ya revisó.

CREATE ROLE radar_worker LOGIN PASSWORD :'pw';
GRANT USAGE ON SCHEMA public TO radar_worker;

-- UPDATE por columna: exactamente las que escribe db.py.
GRANT SELECT ON radar_jobs, radar_tracks, radar_sets TO radar_worker;
GRANT UPDATE (status, attempts, progress, error, started_at, heartbeat_at, finished_at)
  ON radar_jobs TO radar_worker;
GRANT UPDATE (status, error, audio_key, master_key, n_hashes, algo_version, duration_s, updated_at)
  ON radar_tracks TO radar_worker;
GRANT UPDATE (status, error, duration_s, updated_at, audio_key, audio_deleted_at) ON radar_sets TO radar_worker;

-- Detecciones: el worker reemplaza las `pendiente`; las revisadas son evidencia.
-- RLS sólo restringe a radar_worker: el dueño de la tabla (Express) no está
-- sujeto a las políticas mientras no se use FORCE ROW LEVEL SECURITY.
GRANT SELECT, INSERT, DELETE ON radar_detections TO radar_worker;
GRANT USAGE ON SEQUENCE radar_detections_id_seq TO radar_worker;
ALTER TABLE radar_detections ENABLE ROW LEVEL SECURITY;
CREATE POLICY worker_lee ON radar_detections FOR SELECT TO radar_worker USING (true);
CREATE POLICY worker_inserta_pendientes ON radar_detections FOR INSERT TO radar_worker
  WITH CHECK (review_status = 'pendiente');
CREATE POLICY worker_borra_pendientes ON radar_detections FOR DELETE TO radar_worker
  USING (review_status = 'pendiente');

-- Clips de evidencia (Fase 5): el worker anota el clip UNA vez. Con USING
-- (clip_key IS NULL) no puede reemplazar el clip de una detección que ya lo
-- tiene, ni tocar otra columna (el GRANT es sólo de clip_key y updated_at).
GRANT UPDATE (clip_key, updated_at) ON radar_detections TO radar_worker;
CREATE POLICY worker_anota_clip ON radar_detections FOR UPDATE TO radar_worker
  USING (clip_key IS NULL) WITH CHECK (clip_key = 'clips/' || set_id || '/' || id || '.mp3');
