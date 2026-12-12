// associations.js
import Artist from './artist.model.js'
import Release from './release.model.js'
import User from './user.model.js'
import Genre from './genre.model.js'
import Role from './role.model.js'
import ArtistRoles from './artist_role.model.js'
import TeamMember from './teammember.model.js'
// ATKL Radar: define sus tablas y asociaciones al importarse (sync las crea).
import './radar.model.js'

// Define associations

// Definir la asociación entre Artist y User (one-to-one)
Artist.belongsTo(User, { foreignKey: 'user_id', targetKey: 'id' })
User.hasOne(Artist, { foreignKey: 'user_id', sourceKey: 'id' })

// Definir la relación entre Release y Genre (many-to-one)
Release.belongsTo(Genre, { foreignKey: 'genre_id', as: 'genre' })
Genre.hasMany(Release, { foreignKey: 'genre_id', as: 'releases' })

// Definir la asociación entre Release y Artist (many-to-many)
Release.belongsToMany(Artist, { through: 'ReleaseArtists', foreignKey: 'release_id', as: 'artists' })
Artist.belongsToMany(Release, { through: 'ReleaseArtists', foreignKey: 'artist_id', as: 'releases' })

// Definir la relación entre Artist y Role (many-to-many)
Artist.belongsToMany(Role, { through: ArtistRoles, as: 'Roles', foreignKey: 'artist_id' })
Role.belongsToMany(Artist, { through: ArtistRoles, as: 'Artists', foreignKey: 'role_id' })

// Un miembro del equipo puede ser además artista del sello (opcional).
// SET NULL: borrar la ficha del artista no borra al miembro, solo el vínculo.
TeamMember.belongsTo(Artist, { foreignKey: 'artist_id', as: 'artist', onDelete: 'SET NULL' })
