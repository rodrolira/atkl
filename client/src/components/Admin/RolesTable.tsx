import React, { useCallback, useEffect, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faTrash, faEdit, faCheck, faXmark } from '@fortawesome/free-solid-svg-icons';
import { useTranslation } from 'react-i18next';
import { Role } from '@/types/interfaces/Role';
import {
  getRolesRequest,
  createRoleRequest,
  updateRoleRequest,
  deleteRoleRequest,
} from '@/app/api/roles';
import { mensajeDeError } from '@/utils/errores';

/**
 * ABM del catálogo de roles (DJ, Producer, Live Act...). Hasta ahora la tabla
 * `roles` era de solo lectura y para sumar uno había que correr
 * `scripts/seed-roles.js` contra la base.
 *
 * Estado local y no un contexto: el único otro consumidor del catálogo es el
 * desplegable de los formularios de artista, que ya lo pide por su cuenta con
 * getRolesRequest. Un contexto acá sería indirección sin segundo lector.
 */
const RolesTable: React.FC = () => {
  const { t } = useTranslation();
  const [roles, setRoles] = useState<Role[]>([]);
  const [nuevoLabel, setNuevoLabel] = useState('');
  const [editandoId, setEditandoId] = useState<number | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);

  const cargarRoles = useCallback(async () => {
    try {
      const { data } = await getRolesRequest();
      setRoles(data);
    } catch (err) {
      setError(mensajeDeError(err, t('errors.fetchRoles')));
    }
  }, [t]);

  useEffect(() => {
    cargarRoles();
  }, [cargarRoles]);

  const crear = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = nuevoLabel.trim();
    if (!label || guardando) return;

    setGuardando(true);
    setError(null);
    try {
      await createRoleRequest(label);
      setNuevoLabel('');
      await cargarRoles();
    } catch (err) {
      // El 409 por etiqueta repetida llega con su mensaje del servidor.
      setError(mensajeDeError(err, t('errors.createRole')));
    } finally {
      setGuardando(false);
    }
  };

  const guardarEdicion = async (id: number) => {
    const label = editLabel.trim();
    if (!label) return;

    setGuardando(true);
    setError(null);
    try {
      await updateRoleRequest(id, label);
      setEditandoId(null);
      await cargarRoles();
    } catch (err) {
      setError(mensajeDeError(err, t('errors.updateRole')));
    } finally {
      setGuardando(false);
    }
  };

  const borrar = async (rol: Role) => {
    // El borrado también desasigna el rol de todos los artistas que lo tenían;
    // se avisa porque desde esta pantalla no se ve a quiénes afecta.
    if (!window.confirm(t('admin.confirm_delete_role', { label: rol.label }))) {
      return;
    }
    setError(null);
    try {
      await deleteRoleRequest(rol.id);
      await cargarRoles();
    } catch (err) {
      setError(mensajeDeError(err, t('errors.deleteRole')));
    }
  };

  const campoClase =
    'h-10 w-full bg-[#0A0A0A] border border-metallic-gray/30 px-3 text-white text-sm focus:border-accent focus:outline-none';

  return (
    <div className="w-full">
      <form onSubmit={crear} className="mb-4 flex gap-2">
        <label htmlFor="nuevoRol" className="sr-only">
          {t('admin.new_role')}
        </label>
        <input
          id="nuevoRol"
          value={nuevoLabel}
          onChange={(e) => setNuevoLabel(e.target.value)}
          placeholder={t('admin.new_role')}
          maxLength={50}
          className={`${campoClase} max-w-xs`}
        />
        <button
          type="submit"
          disabled={!nuevoLabel.trim() || guardando}
          className="btn btn-save h-10 px-4 font-bold bg-metallic-gray text-black hover:bg-white disabled:opacity-50"
        >
          {guardando ? t('guardando') : t('admin.add_role')}
        </button>
      </form>

      {error && (
        <div className="bg-red-500 text-white p-4 mb-4 rounded" role="alert">
          {error}
        </div>
      )}

      <div className="w-full overflow-x-auto border border-metallic-gray/30 rounded">
        {roles.length === 0 ? (
          <div className="text-white p-4">{t('admin.no_roles')}</div>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr className="bg-[#0A0A0A]">
                <th className="px-4 py-3 text-center text-white text-sm font-medium">
                  {t('roles')}
                </th>
                <th className="px-4 py-3 text-center w-1/4 text-metallic-gray text-sm font-medium">
                  {t('actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {roles.map((rol) => (
                <tr key={rol.id} className="border-t border-t-metallic-gray/30">
                  <td className="px-4 py-3 text-white text-sm">
                    {editandoId === rol.id ? (
                      <>
                        <label htmlFor={`rol-${rol.id}`} className="sr-only">
                          {t('admin.rename_role')}
                        </label>
                        <input
                          id={`rol-${rol.id}`}
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          maxLength={50}
                          autoFocus
                          className={`${campoClase} max-w-xs`}
                        />
                      </>
                    ) : (
                      rol.label
                    )}
                  </td>
                  <td className="px-4 py-3 w-1/4 text-center">
                    {editandoId === rol.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => guardarEdicion(rol.id)}
                          disabled={!editLabel.trim() || guardando}
                          className="text-xl mx-2 text-metallic-gray hover:text-white disabled:opacity-50"
                          title={t('save')}
                          aria-label={t('save')}
                        >
                          <FontAwesomeIcon icon={faCheck} />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditandoId(null)}
                          className="text-xl mx-2 text-metallic-gray hover:text-white"
                          title={t('cancel')}
                          aria-label={t('cancel')}
                        >
                          <FontAwesomeIcon icon={faXmark} />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setEditandoId(rol.id);
                            setEditLabel(rol.label);
                          }}
                          className="text-xl mx-2 text-metallic-gray hover:text-white"
                          title={t('admin.rename_role')}
                          aria-label={t('admin.rename_role')}
                        >
                          <FontAwesomeIcon icon={faEdit} />
                        </button>
                        <button
                          type="button"
                          onClick={() => borrar(rol)}
                          className="text-gray-400 hover:text-white text-xl mx-2"
                          title={t('delete')}
                          aria-label={t('delete')}
                        >
                          <FontAwesomeIcon icon={faTrash} />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};

export default RolesTable;
