// Crea las tablas radar_* (y las que referencian) sin levantar el server.
// Es el mismo sync({ force: false }) del arranque: no borra ni altera nada que
// ya exista. Uso: pnpm --dir server db:radar-tablas
import sequelize from '../db/sequelize.js'
import '../src/models/associations.js'

try {
  await sequelize.sync({ force: false })
  const tablas = (await sequelize.getQueryInterface().showAllTables())
    .map((t) => (typeof t === 'string' ? t : t.tableName))
    .filter((t) => t.startsWith('radar_'))
    .sort()
  console.log(`Tablas de Radar: ${tablas.join(', ')}`)
} catch (error) {
  console.error(`No se pudieron crear las tablas: ${error.name}: ${error.message}`)
  process.exitCode = 1
} finally {
  await sequelize.close()
}
