// api/axios.js
import axios from 'axios';

const instance = axios.create({
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:3000/api', // Usa VITE_API_URL en producción
  withCredentials: true,
});

// Cliente aparte para el catálogo público (artistas y lanzamientos). En el
// build de producción apunta a /api/cache, una función de Vercel cacheada en
// el CDN: el visitante lee del edge en vez de esperar a que el plan free de
// Render despierte el servicio. Ver api/cache/[recurso].js.
//
// El destino sale de import.meta.env.PROD y no de una variable propia a
// propósito: client/.env.production está en .gitignore, así que Vercel nunca
// lo ve y una variable nueva habría que acordarse de cargarla en el panel.
// VITE_CACHE_URL queda igual como escape para apuntarlo a mano.
//
// En desarrollo cae al mismo baseURL que el resto y se habla directo con la
// API local. No lleva token ni credenciales: son los dos endpoints públicos,
// y el CDN no debe guardar nada que dependa de una sesión.
export const catalogo = axios.create({
  baseURL:
    import.meta.env.VITE_CACHE_URL ||
    (import.meta.env.PROD ? '/api/cache' : instance.defaults.baseURL),
});

instance.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Si el token expiró o fue revocado, limpiamos la sesión en vez de dejar la UI
// como "logueada" con un token muerto.
instance.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const isAuthEndpoint = error?.config?.url?.includes('/login');

    if (status === 401 && !isAuthEndpoint && localStorage.getItem('token')) {
      localStorage.removeItem('token');
      if (window.location.pathname.startsWith('/admin')) {
        window.location.replace('/admin/login');
      }
    }

    return Promise.reject(error);
  }
);

export default instance;
