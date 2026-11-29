// Cache del catálogo público en el CDN de Vercel.
//
// Vive en client/ y no en la raíz porque el proyecto de Vercel tiene el Root
// Directory en `client`: la raíz del repo queda fuera del deploy, y una
// función puesta allá no se construye (se comprobó en los logs de build, donde
// el install command es el de este archivo y no el de la raíz).
//
// .mjs y no .js porque client/package.json no declara "type": "module".
//
// La API vive en el plan free de Render, que duerme el servicio a los 15 min
// sin tráfico: medido contra producción, la primera petición después de eso
// tarda 27,8 s y la siguiente 0,29 s. Con el tráfico bajo del sello, esa
// espera la pagaba casi cada visitante antes de ver un artista o un
// lanzamiento.
//
// Esta función se pone delante de los dos endpoints públicos y deja que el CDN
// guarde la respuesta. El visitante lee del edge, y el arranque de Render solo
// lo paga una revalidación en segundo plano que nadie ve.
//
// Solo lectura y solo estos dos recursos a propósito: las escrituras suben
// imágenes, y meterlas por acá las dejaría contra el límite de 4,5 MB de body
// de una función. Siguen yendo directo a Render.

const API = 'https://atkl-api.onrender.com/api'
// genres entra aunque solo lo usen los formularios del panel: GenreProvider se
// monta global, así que cada visita publica lo pedía igual y despertaba a
// Render para nada. El endpoint ignora `limit`, no pagina.
// team: el admin edita y el sitio puede tardar hasta 5 min (s-maxage) en
// mostrarlo. La lista de inactivos (/team/all) no entra: es de admin.
const RECURSOS = new Set(['releases', 'artists', 'genres', 'team'])

// Fresco 5 min; después el CDN sirve la copia vieja al instante y revalida por
// detrás durante una semana. Ese stale-while-revalidate largo es lo que hace
// que el cold start deje de verse: aunque el sitio pase días sin visitas, la
// respuesta guardada sigue saliendo sin esperar a Render.
//
// max-age=0 para el navegador: que el CDN guarde, no cada browser. Si no, una
// edición del panel quedaría invisible en la máquina de quien ya había cargado
// la página hasta que venciera su copia local.
const CACHE = 'public, max-age=0, s-maxage=300, stale-while-revalidate=604800'

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const { recurso, limit } = req.query

  // Lista blanca y no un passthrough: si no, esto sería un proxy abierto a
  // cualquier ruta de la API, incluidas las de escritura y las de admin.
  if (!RECURSOS.has(recurso)) {
    return res.status(404).json({ error: 'Not found' })
  }

  // El limit viene del cliente, así que se valida acá en vez de reenviarlo tal
  // cual. 100 es el máximo que acepta la API y lo que pide el sitio.
  const cantidad = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 100)

  try {
    const respuesta = await fetch(`${API}/${recurso}?limit=${cantidad}`, {
      headers: { accept: 'application/json' },
    })

    if (!respuesta.ok) {
      // Un error no se guarda: cacheado, un hipo de Render dejaría el catálogo
      // roto en el CDN hasta que venciera la entrada.
      res.setHeader('Cache-Control', 'no-store')
      return res.status(respuesta.status).json({ error: 'Upstream error' })
    }

    res.setHeader('Cache-Control', CACHE)
    return res.status(200).json(await respuesta.json())
  } catch (error) {
    console.error('[cache]', recurso, error.message)
    res.setHeader('Cache-Control', 'no-store')
    return res.status(502).json({ error: 'Upstream unavailable' })
  }
}
