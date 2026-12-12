// services/radarWorker.js
// El timbre: avisa al worker de Python que hay trabajo en radar_jobs. No lleva
// datos (el job ya está en la tabla), así que si falla no se pierde nada: el
// worker revisa la cola al arrancar. Ver radar/PLAN.md, D2.
const TIMBRE_TIMEOUT_MS = 10_000

/** true si el worker contestó 202. Nunca lanza: el job ya quedó encolado. */
export const tocarTimbre = async () => {
  const { RADAR_WORKER_URL, RADAR_WAKE_TOKEN } = process.env
  if (!RADAR_WORKER_URL || !RADAR_WAKE_TOKEN) return false
  try {
    const res = await fetch(new URL('/wake', RADAR_WORKER_URL), {
      method: 'POST',
      headers: { Authorization: `Bearer ${RADAR_WAKE_TOKEN}` },
      redirect: 'error', // una redirección no se lleva el token a otro host

      signal: AbortSignal.timeout(TIMBRE_TIMEOUT_MS),
    })
    if (res.status !== 202) console.error('[radar] el worker respondió', res.status, 'al timbre')
    return res.status === 202
  } catch (error) {
    // Railway serverless tarda en despertar; el job lo toma igual al arrancar.
    console.error('[radar] timbre sin respuesta:', error?.name)
    return false
  }
}
