import TeamMember from '../models/teammember.model.js'
import Artist from '../models/artist.model.js'

const TEAM_FIELDS = [
  'name',
  'position',
  'image_url',
  'bio',
  'instagram_link',
  'soundcloud_link',
  'linkedin_link',
  'email',
  'display_order',
  'is_active',
  'artist_id',
]

/** Lista blanca contra mass assignment, igual que pickArtistFields. */
const pickTeamFields = (data) => {
  const fields = {}
  for (const key of TEAM_FIELDS) {
    if (data[key] !== undefined) fields[key] = data[key]
  }
  return fields
}

const ORDEN = [
  ['display_order', 'ASC'],
  ['name', 'ASC'],
]

// Solo lo necesario para el link a /artists/:id: el email del artista no es
// público y no tiene por qué viajar en la respuesta del equipo.
const CON_ARTISTA = { include: [{ model: Artist, as: 'artist', attributes: ['id', 'artist_name'] }] }

const noEncontrado = () => {
  const error = new Error('Team member not found')
  error.status = 404
  return error
}

/**
 * Un artist_id que no existe se corta con 400: si no, la FK lo rechazaba en
 * Postgres y el panel recibía un 500 sin explicación.
 */
const validarArtista = async (fields) => {
  if (fields.artist_id == null) return
  if (!(await Artist.findByPk(fields.artist_id, { attributes: ['id'] }))) {
    const error = new Error('artist_id: el artista no existe')
    error.status = 400
    error.errores = [{ campo: 'artist_id', mensaje: 'El artista no existe' }]
    throw error
  }
}

/** Lista pública: solo los activos. */
export const getTeam = () =>
  TeamMember.findAll({ where: { is_active: true }, order: ORDEN, ...CON_ARTISTA })

/** Lista del panel: incluye los inactivos para poder reactivarlos. */
export const getAllTeam = () => TeamMember.findAll({ order: ORDEN, ...CON_ARTISTA })

/** Detalle público: un inactivo responde 404 igual que uno inexistente. */
export const getTeamMemberById = async (id) => {
  const member = await TeamMember.findOne({ where: { id, is_active: true }, ...CON_ARTISTA })
  if (!member) throw noEncontrado()
  return member
}

export const addTeamMember = async (data) => {
  const fields = pickTeamFields(data)
  await validarArtista(fields)
  const member = await TeamMember.create(fields)
  return TeamMember.findByPk(member.id, CON_ARTISTA)
}

/** Devuelve null si no existe, para que la ruta responda 404. */
export const updateTeamMember = async (id, data) => {
  const member = await TeamMember.findByPk(id)
  if (!member) return null
  const fields = pickTeamFields(data)
  await validarArtista(fields)
  await member.update(fields)
  return TeamMember.findByPk(id, CON_ARTISTA)
}

export const deleteTeamMember = async (id) => {
  const borrados = await TeamMember.destroy({ where: { id } })
  if (!borrados) throw noEncontrado()
}
