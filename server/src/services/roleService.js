import Role from '../models/role.model.js'
import ArtistRoles from '../models/artist_role.model.js'

/**
 * ABM del catálogo de roles. Mismo rol que genreService para los géneros: la
 * tabla era de solo lectura y los roles se cargaban corriendo
 * `scripts/seed-roles.js` a mano contra la base.
 *
 * `label` es UNIQUE en la tabla, así que un duplicado explota con
 * SequelizeUniqueConstraintError y sin este traductor volvía como 500 genérico.
 */
const normalizarLabel = (label) => {
  if (typeof label !== 'string' || label.trim() === '') {
    const error = new Error('label es obligatorio')
    error.status = 400
    throw error
  }
  return label.trim()
}

const esDuplicado = (error) => error?.name === 'SequelizeUniqueConstraintError'

const errorDuplicado = (label) => {
  const error = new Error(`Ya existe un rol con la etiqueta "${label}"`)
  error.status = 409
  return error
}

export const getAllRoles = async () => {
  return await Role.findAll({ attributes: ['id', 'label'], order: [['label', 'ASC']] })
}

export const createRole = async (data) => {
  const label = normalizarLabel(data?.label)
  try {
    return await Role.create({ label })
  } catch (error) {
    if (esDuplicado(error)) throw errorDuplicado(label)
    throw error
  }
}

export const updateRole = async (id, data) => {
  const label = normalizarLabel(data?.label)

  let actualizados
  try {
    ;[actualizados] = await Role.update({ label }, { where: { id } })
  } catch (error) {
    if (esDuplicado(error)) throw errorDuplicado(label)
    throw error
  }

  if (!actualizados) {
    const error = new Error('Role not found')
    error.status = 404
    throw error
  }
  return await Role.findByPk(id)
}

/**
 * Borra el rol y lo desasigna de todos los artistas que lo tenían.
 *
 * Las asignaciones se borran ANTES que el rol: el modelo declara onDelete
 * CASCADE, pero la tabla la creó `sequelize.sync()` y no está verificado que la
 * FK haya quedado con la regla. Si no quedó, borrar el rol primero falla por
 * violación de clave foránea mientras existan filas en artist_roles. Mismo
 * orden que usa deleteArtist en artistService.
 */
export const deleteRole = async (id) => {
  const rol = await Role.findByPk(id)
  if (!rol) {
    const error = new Error('Role not found')
    error.status = 404
    throw error
  }

  await ArtistRoles.destroy({ where: { role_id: id } })
  await Role.destroy({ where: { id } })
  return { message: 'Role deleted successfully' }
}
