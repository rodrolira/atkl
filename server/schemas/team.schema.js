import { z } from 'zod'

/**
 * Validación de POST y PUT /team. Llegan por multipart (multer), así que todo
 * es string: el orden y el activo se convierten acá.
 *
 * A diferencia de artistas, un campo opcional vacío ("") pasa a null y no a
 * undefined: el formulario de edición manda todos los campos, y así borrar un
 * link en el panel lo borra de verdad en vez de ignorarse.
 *
 * Zod descarta las claves no declaradas: lo que el cliente mande de más
 * (id, createdAt, image_url) no llega al modelo.
 */

const texto = z.string().trim()

const vacioANull = (schema) =>
  z
    .union([schema, z.literal('')])
    .optional()
    .transform((v) => (v === '' ? null : v))

const esHttps = (valor) => {
  try {
    return new URL(valor).protocol === 'https:'
  } catch {
    return false
  }
}

// Solo https: corta javascript:, data: y http plano antes de llegar a un href.
const link = vacioANull(texto.refine(esHttps, 'Tiene que ser un link https://'))

const booleano = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1')

const base = {
  name: texto.min(1, 'El nombre es obligatorio').max(255),
  position: vacioANull(texto.max(255)),
  bio: vacioANull(texto.max(5000)),
  email: vacioANull(texto.email('El correo no es válido')),
  instagram_link: link,
  soundcloud_link: link,
  linkedin_link: link,
  display_order: z.coerce
    .number({ invalid_type_error: 'El orden tiene que ser un número' })
    .int('El orden tiene que ser un entero')
    .min(0, 'El orden no puede ser negativo')
    .optional(),
  is_active: booleano.optional(),
  // "" desvincula (null). Que el artista exista lo comprueba el servicio.
  artist_id: z.preprocess(
    (v) => (v === '' ? null : v),
    z.coerce
      .number({ invalid_type_error: 'El artista no es válido' })
      .int('El artista no es válido')
      .positive('El artista no es válido')
      .nullable()
      .optional()
  ),
  // La pone el servidor con la URL de Cloudinary, nunca el cliente.
  image_url: texto.optional(),
}

export const crearMiembroSchema = z.object(base)

export const actualizarMiembroSchema = z.object(base).partial()
