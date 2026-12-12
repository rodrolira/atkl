-- Parche para un rol radar_worker creado antes de la Fase 5 (rol-worker.sql
-- ya lo incluye para instalaciones nuevas). Idempotente. Correr como dueño:
--
--   psql "<DATABASE_URL del dueño>" -f radar/sql/rol-worker-fase5.sql
--
-- Sin esto el escaneo falla con "permission denied for table radar_detections"
-- al anotar el clip, y el borrado opcional del audio no puede limpiar audio_key.

GRANT UPDATE (audio_key, audio_deleted_at) ON radar_sets TO radar_worker;
GRANT UPDATE (clip_key, updated_at) ON radar_detections TO radar_worker;
DROP POLICY IF EXISTS worker_anota_clip ON radar_detections;
CREATE POLICY worker_anota_clip ON radar_detections FOR UPDATE TO radar_worker
  USING (clip_key IS NULL) WITH CHECK (clip_key = 'clips/' || set_id || '/' || id || '.mp3');
