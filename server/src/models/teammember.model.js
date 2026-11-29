// models/teammember.model.js
import { DataTypes } from 'sequelize'
import sequelize from '../../db/sequelize.js'

const TeamMember = sequelize.define(
  'TeamMember',
  {
    name: { type: DataTypes.STRING, allowNull: false },
    position: { type: DataTypes.STRING, allowNull: true },
    image_url: { type: DataTypes.STRING, allowNull: true },
    bio: { type: DataTypes.TEXT, allowNull: true },
    instagram_link: { type: DataTypes.STRING, allowNull: true },
    soundcloud_link: { type: DataTypes.STRING, allowNull: true },
    linkedin_link: { type: DataTypes.STRING, allowNull: true },
    // Público a propósito: solo se carga si el miembro quiere mostrarlo.
    email: { type: DataTypes.STRING, allowNull: true },
    display_order: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // Ocultar sin borrar: el público solo ve los activos.
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    // Opcional: el miembro que además es artista del sello enlaza a su ficha.
    // La FK (ON DELETE SET NULL) la declara la asociación en associations.js.
    artist_id: { type: DataTypes.INTEGER, allowNull: true },
  },
  {
    timestamps: true,
    tableName: 'team_members',
  }
)

export default TeamMember
