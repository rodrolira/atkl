import React from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faInstagram, faSoundcloud, faLinkedin } from '@fortawesome/free-brands-svg-icons';
import { faEnvelope } from '@fortawesome/free-solid-svg-icons';
import { TeamMember } from '@/types/interfaces/TeamMember';
import { safeExternalUrl } from '@/utils/utils';

interface TeamMemberLinksProps {
  member: TeamMember;
}

// Mismo criterio de formato que el server: algo simple, el server ya valida.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Misma presentación que ArtistLinks: íconos con área táctil de 44px. */
const TeamMemberLinks: React.FC<TeamMemberLinksProps> = ({ member }) => {
  const links = [
    { url: safeExternalUrl(member.instagram_link), label: 'Instagram', icon: faInstagram },
    { url: safeExternalUrl(member.soundcloud_link), label: 'SoundCloud', icon: faSoundcloud },
    { url: safeExternalUrl(member.linkedin_link), label: 'LinkedIn', icon: faLinkedin },
    {
      url: member.email && EMAIL.test(member.email) ? `mailto:${member.email}` : null,
      label: 'Email',
      icon: faEnvelope,
    },
  ].filter((link) => link.url);

  if (links.length === 0) return null;

  return (
    <div className="flex flex-wrap space-x-2 text-2xl items-center justify-center py-2 z-10 relative">
      {links.map((link) => (
        <a
          key={link.label}
          href={link.url as string}
          {...(link.label === 'Email' ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
          aria-label={`${member.name} — ${link.label}`}
          title={link.label}
          className="inline-flex min-h-11 min-w-11 items-center justify-center text-muted transition-colors hover:text-accent focus-visible:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <FontAwesomeIcon icon={link.icon} />
        </a>
      ))}
    </div>
  );
};

export default React.memo(TeamMemberLinks);
