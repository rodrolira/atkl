import React, { useEffect, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faTrash, faEdit, faEye, faEyeSlash } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { useTeam } from '@/contexts/TeamContext';
import { TeamMember } from '@/types/interfaces/TeamMember';
import { mensajeDeError } from '@/utils/errores';
import Modal from '@/components/Modal/Modal';
import AddTeamMemberButton from '@/components/Button/AddTeamMemberButton';
import EditTeamMemberModal from '@/components/Team/EditTeamMemberModal';

/**
 * Gestión del equipo: alta, edición, borrado, orden y activo/inactivo.
 *
 * Trae la lista completa (`all`), con los inactivos, directo de la API y sin
 * pasar por el CDN. Lo que se cambia acá puede tardar hasta 5 minutos en verse
 * en el sitio público, que sí lee del caché.
 */
const TeamTable: React.FC = () => {
  const { t } = useTranslation();
  const { team, fetchTeam, updateTeamMember, deleteTeamMember, error: errorCarga } = useTeam();
  const [editando, setEditando] = useState<number | null>(null);
  const [ordenes, setOrdenes] = useState<Record<number, string>>({});
  const [ocupado, setOcupado] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchTeam({ all: true });
  }, [fetchTeam]);

  const accion = async (member: TeamMember, fn: () => Promise<unknown>, respaldo: string) => {
    setOcupado(member.id);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(mensajeDeError(err, respaldo));
    } finally {
      setOcupado(null);
    }
  };

  const guardarOrden = (member: TeamMember) => {
    const crudo = ordenes[member.id];
    if (crudo === undefined) return;
    const valor = Number(crudo);
    setOrdenes(({ [member.id]: _, ...resto }) => resto);
    if (!Number.isInteger(valor) || valor < 0 || valor === member.display_order) return;
    accion(member, () => updateTeamMember(member.id, { display_order: valor }), t('team.errors.save'));
  };

  const alternarActivo = (member: TeamMember) =>
    accion(member, () => updateTeamMember(member.id, { is_active: !member.is_active }), t('team.errors.save'));

  const borrar = (member: TeamMember) => {
    if (!window.confirm(t('team.confirmDelete', { name: member.name }))) return;
    accion(member, () => deleteTeamMember(member.id), t('team.errors.delete'));
  };

  const celda = 'px-4 py-3 text-sm';

  return (
    <div className="w-full">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <AddTeamMemberButton />
        <p className="text-xs text-metallic-gray">{t('team.cacheNotice')}</p>
      </div>

      {(error || errorCarga) && (
        <div className="bg-red-500 text-white p-4 mb-4 rounded" role="alert">{error || errorCarga}</div>
      )}

      <div className="w-full overflow-x-auto border border-metallic-gray/30 rounded">
        {team.length === 0 ? (
          <div className="text-white p-4">{t('team.empty')}</div>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-[#0A0A0A] text-white">
                <th className={`${celda} text-center font-medium`}>{t('team.label.order')}</th>
                <th className={`${celda} text-left font-medium`}>{t('label.name')}</th>
                <th className={`${celda} text-left font-medium`}>{t('team.label.position')}</th>
                <th className={`${celda} text-center font-medium text-metallic-gray`}>{t('actions')}</th>
              </tr>
            </thead>
            <tbody>
              {team.map((member) => (
                <tr
                  key={member.id}
                  className={`border-t border-t-metallic-gray/30 ${member.is_active ? '' : 'opacity-50'}`}
                >
                  <td className={`${celda} w-24 text-center`}>
                    <label htmlFor={`orden-${member.id}`} className="sr-only">
                      {t('team.label.order')} — {member.name}
                    </label>
                    <input
                      id={`orden-${member.id}`}
                      type="number"
                      min={0}
                      value={ordenes[member.id] ?? String(member.display_order)}
                      onChange={(e) => setOrdenes((prev) => ({ ...prev, [member.id]: e.target.value }))}
                      onBlur={() => guardarOrden(member)}
                      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                      disabled={ocupado === member.id}
                      className="h-10 w-16 border border-metallic-gray/30 bg-[#0A0A0A] px-2 text-center text-white focus:border-accent focus:outline-none"
                    />
                  </td>
                  <td className={`${celda} text-white`}>
                    {member.name}
                    {!member.is_active && (
                      <span className="ml-2 text-xs uppercase tracking-wider text-metallic-gray">
                        ({t('team.inactive')})
                      </span>
                    )}
                  </td>
                  <td className={`${celda} text-metallic-gray`}>{member.position}</td>
                  <td className={`${celda} whitespace-nowrap text-center`}>
                    <button
                      type="button"
                      onClick={() => alternarActivo(member)}
                      disabled={ocupado === member.id}
                      className="min-h-11 min-w-11 text-xl text-metallic-gray hover:text-white disabled:opacity-50"
                      title={member.is_active ? t('team.deactivate') : t('team.activate')}
                      aria-label={`${member.is_active ? t('team.deactivate') : t('team.activate')} — ${member.name}`}
                    >
                      <FontAwesomeIcon icon={member.is_active ? faEye : faEyeSlash} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditando(member.id)}
                      className="min-h-11 min-w-11 text-xl text-metallic-gray hover:text-white"
                      title={t('edit_member')}
                      aria-label={`${t('edit_member')} — ${member.name}`}
                    >
                      <FontAwesomeIcon icon={faEdit} />
                    </button>
                    <button
                      type="button"
                      onClick={() => borrar(member)}
                      disabled={ocupado === member.id}
                      className="min-h-11 min-w-11 text-xl text-gray-400 hover:text-white disabled:opacity-50"
                      title={t('delete_member')}
                      aria-label={`${t('delete_member')} — ${member.name}`}
                    >
                      <FontAwesomeIcon icon={faTrash} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {editando !== null && (
        <Modal onClose={() => setEditando(null)}>
          <EditTeamMemberModal id={editando} onClose={() => setEditando(null)} />
        </Modal>
      )}
    </div>
  );
};

export default TeamTable;
