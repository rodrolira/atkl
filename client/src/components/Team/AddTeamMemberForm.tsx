import React from 'react';
import { Dialog, DialogContent, IconButton } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { useTranslation } from 'react-i18next';
import { AddTeamMemberFormProps } from '@/types/props/Form/TeamFormProps';
import EditTeamMemberModal from './EditTeamMemberModal';

/**
 * Alta de un miembro: el mismo formulario que la edición, dentro de un diálogo
 * con el tratamiento del de artistas (negro, esquinas rectas, borde gris).
 */
const AddTeamMemberForm: React.FC<AddTeamMemberFormProps> = ({ open, closePopup, onTeamMemberAdded }) => {
  const { t } = useTranslation();

  return (
    <Dialog
      open={open}
      onClose={closePopup}
      fullWidth
      maxWidth="sm"
      scroll="body"
      PaperProps={{
        sx: {
          borderRadius: 0,
          margin: 0,
          backgroundColor: 'rgb(var(--bg))',
          backgroundImage: 'none',
          border: '1px solid rgb(var(--muted) / 0.4)',
          color: 'rgb(var(--text))',
        },
      }}
    >
      <IconButton
        aria-label={t('cancel')}
        onClick={closePopup}
        sx={{
          position: 'absolute',
          right: 8,
          top: 8,
          zIndex: 60,
          color: 'rgb(var(--muted))',
          '&:hover': { color: 'rgb(var(--accent))', backgroundColor: 'transparent' },
        }}
      >
        <CloseIcon />
      </IconButton>
      <DialogContent>
        {/* Se monta solo abierto: así cada alta arranca con el formulario limpio. */}
        {open && <EditTeamMemberModal onClose={closePopup} onSaved={onTeamMemberAdded} />}
      </DialogContent>
    </Dialog>
  );
};

export default React.memo(AddTeamMemberForm);
