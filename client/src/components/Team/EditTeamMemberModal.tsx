import React, { useMemo, useState } from 'react';
import { Formik, Form, Field, ErrorMessage } from 'formik';
import * as Yup from 'yup';
import { useTranslation } from 'react-i18next';
import Title from '../atoms/Title/Title';
import FileUploadComponent from '../Upload/FileUploadComponent';
import { useTeam } from '@/contexts/TeamContext';
import { useArtists } from '@/contexts/ArtistContext';
import { EditTeamMemberModalProps } from '@/types/props/Form/TeamFormProps';
import { mensajeDeError } from '@/utils/errores';
import { imagenRecortada } from '@/utils/utils';
import {
  TeamMemberFormValues,
  TEAM_LINK_FIELDS,
  emptyTeamMemberValues,
} from './TeamMemberFormInterfaces';

const esHttps = (valor?: string) => {
  if (!valor) return true;
  try {
    return new URL(valor).protocol === 'https:';
  } catch {
    return false;
  }
};

/** Mismas reglas que team.schema.js, para avisar antes de ir al server. */
const buildValidationSchema = (t: (key: string) => string) =>
  Yup.object().shape({
    name: Yup.string().trim().required(t('team.validation.nameRequired')),
    email: Yup.string().trim().email(t('validation.invalidEmail')),
    display_order: Yup.number()
      .typeError(t('team.validation.order'))
      .integer(t('team.validation.order'))
      .min(0, t('team.validation.order')),
    ...Object.fromEntries(
      TEAM_LINK_FIELDS.map((campo) => [
        campo,
        Yup.string().trim().test('https', t('team.validation.https'), esHttps),
      ])
    ),
  });

const FieldInput: React.FC<{ name: string; label: string; as?: string; type?: string }> = ({
  name,
  label,
  as,
  type = 'text',
}) => (
  <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-center">
    <label htmlFor={name} className="label-style block font-bold text-metallic-gray sm:w-1/3">
      {label}
    </label>
    <div className="w-full">
      <Field
        id={name}
        name={name}
        as={as}
        type={type}
        className="input-style w-full py-2 px-3 leading-tight"
      />
      <ErrorMessage name={name} component="div" className="error-message" />
    </div>
  </div>
);

/**
 * Alta y edición del miembro del equipo, con las mismas mejoras que los
 * formularios de artistas: error del server visible, botón bloqueado mientras
 * guarda, confirmación de guardado y preview de la imagen.
 */
const EditTeamMemberModal: React.FC<EditTeamMemberModalProps> = ({ id, onClose, onSaved }) => {
  const { t } = useTranslation();
  const { team, createTeamMember, updateTeamMember } = useTeam();
  // ArtistProvider ya los trae al arrancar la app: no hace falta pedirlos.
  const { artists } = useArtists();
  const [errorServidor, setErrorServidor] = useState<string | null>(null);
  const [guardado, setGuardado] = useState(false);

  const actual = id ? team.find((m) => m.id === id) : undefined;

  const initialValues = useMemo<TeamMemberFormValues>(() => {
    if (!actual) {
      // Alta: al final de la lista por defecto.
      const ultimo = team.reduce((max, m) => Math.max(max, m.display_order), -1);
      return { ...emptyTeamMemberValues, display_order: ultimo + 1 };
    }
    return {
      ...emptyTeamMemberValues,
      name: actual.name,
      position: actual.position ?? '',
      email: actual.email ?? '',
      bio: actual.bio ?? '',
      instagram_link: actual.instagram_link ?? '',
      soundcloud_link: actual.soundcloud_link ?? '',
      linkedin_link: actual.linkedin_link ?? '',
      display_order: actual.display_order,
      is_active: actual.is_active,
      artist_id: actual.artist_id ?? '',
    };
  }, [actual, team]);

  const handleSubmit = async (values: TeamMemberFormValues) => {
    setErrorServidor(null);
    const datos = {
      ...values,
      image: values.image || undefined,
      artist_id: values.artist_id === '' ? null : Number(values.artist_id),
    };

    try {
      const saved = id ? await updateTeamMember(id, datos) : await createTeamMember(datos);
      setGuardado(true);
      onSaved?.(saved);
      setTimeout(onClose, 900);
    } catch (error) {
      setErrorServidor(mensajeDeError(error, t('team.errors.save')));
    }
  };

  return (
    <div className="flex flex-col items-center justify-center z-50 relative">
      <Formik
        initialValues={initialValues}
        enableReinitialize
        validationSchema={buildValidationSchema(t)}
        onSubmit={handleSubmit}
      >
        {({ isSubmitting, setFieldValue, values }) => (
          <Form className="form-style w-full">
            <Title className="title-style">{id ? t('edit_member') : t('addTeamMember.title')}</Title>
            <FieldInput name="name" label={t('label.name')} />
            <FieldInput name="position" label={t('team.label.position')} />
            <FieldInput name="email" label={t('team.label.email')} type="email" />

            {actual?.image_url && !values.image && (
              <div className="mb-3 flex items-center gap-3">
                <img
                  src={imagenRecortada(actual.image_url, 256) ?? ''}
                  alt={t('team.label.currentImage')}
                  className="h-32 w-32 object-cover"
                />
                <span className="text-xs uppercase tracking-wider text-metallic-gray">
                  {t('team.label.currentImage')}
                </span>
              </div>
            )}
            <FileUploadComponent name="image" label={t('image')} setFieldValue={setFieldValue} />

            <FieldInput name="bio" label={t('biography')} as="textarea" />
            {TEAM_LINK_FIELDS.map((campo) => (
              <FieldInput key={campo} name={campo} label={t(`social_links.${campo}`)} />
            ))}
            <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-center">
              <label htmlFor="artist_id" className="label-style block font-bold text-metallic-gray sm:w-1/3">
                {t('team.label.artist')}
              </label>
              <Field as="select" id="artist_id" name="artist_id" className="input-style w-full py-2 px-3">
                <option value="">{t('team.label.noArtist')}</option>
                {artists.map((artist) => (
                  <option key={artist.id} value={artist.id}>{artist.artist_name}</option>
                ))}
              </Field>
            </div>
            <FieldInput name="display_order" label={t('team.label.order')} type="number" />

            <label className="mb-4 flex min-h-11 items-center gap-3 font-bold text-metallic-gray">
              <Field type="checkbox" name="is_active" className="h-5 w-5 accent-[rgb(var(--accent))]" />
              {t('team.label.active')}
            </label>

            {errorServidor && <div className="error-message" role="alert">{errorServidor}</div>}
            {guardado && <div className="exito-message" role="status">{t('addArtist.guardado')}</div>}

            <div className="flex items-center justify-between">
              <button type="button" onClick={onClose} className="btn btn-cancel h-10 mb-2">
                {t('cancel')}
              </button>
              <button type="submit" className="btn btn-save h-10 mb-2" disabled={isSubmitting || guardado}>
                {isSubmitting ? t('guardando') : t('save')}
              </button>
            </div>
          </Form>
        )}
      </Formik>
    </div>
  );
};

export default EditTeamMemberModal;
