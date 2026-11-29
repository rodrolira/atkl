import { TeamMember } from '@/types/interfaces/TeamMember';

export interface AddTeamMemberFormProps {
  open: boolean;
  closePopup: () => void;
  onTeamMemberAdded?: (member: TeamMember) => void;
}

export interface EditTeamMemberModalProps {
  /** Sin id es un alta. */
  id?: number;
  onClose: () => void;
  onSaved?: (member: TeamMember) => void;
}
