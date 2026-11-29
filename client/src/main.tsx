// client/src/main.tsx
import ReactDOM from 'react-dom/client';
import { Provider } from 'react-redux';
import React from 'react';
import store from './app/store';
// i18n se auto-inicializa al importarse (ver ./i18n)
import './i18n';
import AppThemeProvider from './themes/AppThemeProvider';
import App from './App';
import './main.css';
import { AdminAuthProvider } from '@/contexts/AdminAuthContext';
import { ArtistProvider } from '@/contexts/ArtistContext';
import { GenreProvider } from '@/contexts/GenreContext';
import { ReleaseProvider } from '@/contexts/ReleaseContext';
import { TeamProvider } from '@/contexts/TeamContext';
import { LanguageProvider } from '@/contexts/LanguageContext';
import ErrorBoundary from './components/Error/ErrorBoundary';

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <Provider store={store}>
        <AppThemeProvider>
          <LanguageProvider>
            <AdminAuthProvider>
              <ArtistProvider>
                <ReleaseProvider>
                  <TeamProvider>
                  <GenreProvider>
                    <ErrorBoundary>
                      <App />
                    </ErrorBoundary>
                  </GenreProvider>
                  </TeamProvider>
                </ReleaseProvider>
              </ArtistProvider>
            </AdminAuthProvider>
          </LanguageProvider>
        </AppThemeProvider>
      </Provider>
    </React.StrictMode>,
  );
} else {
  console.error('Root element not found');
}