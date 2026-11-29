import React, { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import AddTeamMemberForm from '@/components/Team/AddTeamMemberForm';

/** Mismo estilo que el botón "Agregar artista" del panel. */
const AddTeamMemberButton: React.FC = () => {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();

  const abrir = useCallback(() => setOpen(true), []);
  const cerrar = useCallback(() => setOpen(false), []);

  return (
    <>
      <button
        type="button"
        onClick={abrir}
        className="btn btn-save h-10 px-4 font-bold bg-metallic-gray text-black hover:bg-white"
      >
        {t('addTeamMember.title')}
      </button>
      <AddTeamMemberForm open={open} closePopup={cerrar} />
    </>
  );
};

export default React.memo(AddTeamMemberButton);
