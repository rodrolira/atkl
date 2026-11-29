/**
 * Agrega a team_members las columnas que falten. Idempotente.
 *
 * sync({ force: false }) crea una tabla que no existe, pero NO agrega columnas
 * a una que ya existe. Este script cubre ese caso sin alter/force globales.
 *
 *   node scripts/team-columnas.js           -> solo muestra qué haría
 *   node scripts/team-columnas.js --apply   -> lo aplica
 *
 * Si la tabla no existe no hace nada: el próximo arranque del server la crea
 * completa con sync().
 */
import { DataTypes } from 'sequelize'
import sequelize from '../db/sequelize.js'

const TABLA = 'team_members'
const COLUMNAS = {
  instagram_link: { type: DataTypes.STRING, allowNull: true },
  soundcloud_link: { type: DataTypes.STRING, allowNull: true },
  linkedin_link: { type: DataTypes.STRING, allowNull: true },
  email: { type: DataTypes.STRING, allowNull: true },
  display_order: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  // Mismo FK que crea sync() desde associations.js en una base nueva.
  artist_id: {
    type: DataTypes.INTEGER,
    allowNull: true,
    references: { model: 'artists', key: 'id' },
    onDelete: 'SET NULL',
    onUpdate: 'CASCADE',
  },
}

const aplicar = process.argv.includes('--apply')
const qi = sequelize.getQueryInterface()

try {
  const tablas = (await qi.showAllTables()).map((t) => (typeof t === 'string' ? t : t.tableName))
  if (!tablas.includes(TABLA)) {
    console.log(`${TABLA} no existe: la crea sync() al arrancar el server. Nada que hacer.`)
  } else {
    const actuales = await qi.describeTable(TABLA)
    const faltan = Object.keys(COLUMNAS).filter((c) => !actuales[c])

    if (faltan.length === 0) console.log('No falta ninguna columna.')
    for (const columna of faltan) {
      console.log(`${aplicar ? 'Agregando' : '[dry-run] faltaría'} ${TABLA}.${columna}`)
      // defaultValue en las NOT NULL: las filas existentes quedan con 0 / true.
      if (aplicar) await qi.addColumn(TABLA, columna, COLUMNAS[columna])
    }
  }
} finally {
  await sequelize.close()
}
