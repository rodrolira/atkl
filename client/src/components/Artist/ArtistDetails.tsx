import React from 'react';
import ArtistImage from './ArtistImage';
import ArtistLinks from './ArtistLinks';
import { Artist } from '@/types/interfaces/Artist';
import { Role } from '@/types/interfaces/Role';
import { imagenRecortada } from '@/utils/utils';


interface ArtistDetailsProps {
  artist: Artist;
  adminAuthenticated: boolean;
  openEditModal: () => void;
}

const ArtistDetails: React.FC<{ artist: Artist; adminAuthenticated: boolean; openEditModal: () => void }> = ({ artist, adminAuthenticated, openEditModal }) => {
  const rolesText = artist.Roles && artist.Roles.length > 0
    ? artist.Roles.map((role) => (role as Role).label).join(' / ')
    : 'No roles assigned';

  return (
    <div className="sm:w-1/3 sm:px-4 sm:pt-4 sm:border-r border-metallic-gray text-center text-white">
      {/* Acá la foto es protagonista, así que va más grande que en la tarjeta,
          pero igual pasa por Cloudinary: sin esto se bajaba el original tal
          como salió de la cámara en vez de un WebP del ancho de la columna. */}
      <ArtistImage
        imageUrl={imagenRecortada(artist.imageUrl, 1000) ?? undefined}
        alt={artist.artist_name}
        adminAuthenticated={adminAuthenticated}
        openEditModal={openEditModal}
      />
      <div className="px-4">
        <div className="bg-black w-full h-auto relative rounded-b-lg">
          <h1 className="text-2xl font-semibold tracking-tight text-white text-center py-1 border-y border-metallic-gray">
            {rolesText}
          </h1>
          <ArtistLinks artist={artist} />
        </div>
      </div>
    </div>
  );
};

export default ArtistDetails;
