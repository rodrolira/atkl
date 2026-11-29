import React, { useCallback, useMemo } from 'react';
import NavbarMenu from './NavbarMenu';
import NavbarMenuMobile from './NavbarMenuMobile';
import Logo from '@/components/atoms/Logo/Logo';
import styles from './Navbar.module.css';
import {
  AddArtistButton,
  AddReleaseButton,
  AdminLogoutButton,
} from '@/components/Button/CircularButtons';
import { useAdminAuth } from '@/contexts/AdminAuthContext';

const Navbar: React.FC = React.memo(() => {
  const { isAuthenticated: adminAuthenticated } = useAdminAuth();

  const handleClose = useCallback(() => {
    // Your handleClose logic here
  }, []);

  const handleArtistAdded = useCallback(() => {
    // Your handleArtistAdded logic here
  }, []);

  const memoizedNavbarMenuMobile = useMemo(() => <NavbarMenuMobile />, []);

  return (
    <nav
      className={`${styles.navbarWrapper} shadow-lg min-h-16  sm:min-h-20 xs:min-h-12 lg:h-24 border-b border-b-metallic-gray`}
      style={{ zIndex: 1000 }}
    >
      <div className="h-full flex items-center justify-between">
        {/* Alto fijo hasta md: el contenedor ocupa un tercio del ancho y el
            logo tomaba la altura de su proporción, así que el navbar crecía
            con la pantalla (79px a 340, 176px a 767) y tapaba el título de
            las páginas. Desde md lo limita el menú de escritorio. */}
        <div
          className={`${styles.navbarLogoWrapper} flex h-20 md:h-full items-center justify-start w-1/3 sm:justify-center p-2`}
        >
          <Logo alt="Company Logo" />
        </div>

        {/* Circular buttons container */}
        <div className="flex md:hidden flex-col h-full w-auto sm:w-1/2 sm:flex-row sm:justify-end px-2">
          {adminAuthenticated && (
            <div className="flex md:hidden items-center justify-center space-x-2 sm:space-x-4 flex-grow h-1/2">
              <AddArtistButton />
              <AddReleaseButton />
              <AdminLogoutButton />
            </div>
          )}

          {/* Hasta md y no hasta sm: el menú de escritorio recién aparece en
              md, así que entre 640 y 767px no quedaba ningún menú. */}
          <div className="w-full flex items-center justify-end h-1/2 md:hidden">
            {memoizedNavbarMenuMobile}
          </div>
        </div>

        {/* Navbar menu for larger screens */}
        <div className="hidden md:flex md:flex-row md:items-center w-auto">
          <NavbarMenu
            isDialogOpen={false}
            handleClose={handleClose}
            handleArtistAdded={handleArtistAdded}
          />
        </div>
      </div>
    </nav>
  );
});

export default Navbar;
