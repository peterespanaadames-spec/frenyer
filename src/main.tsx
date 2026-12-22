import React from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { router } from './app/router';
import { AuthProvider } from './context/AuthContext';
import { AppExitGuard } from './app/ExitGuard';
import './styles/globals.css';

// Si el enlace de recuperación de Supabase aterriza en otra ruta (por ejemplo,
// la Site URL configurada), se traslada a /recuperar-clave conservando el token.
(() => {
  if (typeof window === 'undefined') return;
  const hash = window.location.hash || '';
  const query = window.location.search || '';
  const isRecovery =
    hash.includes('type=recovery') ||
    (query.includes('token_hash=') && query.includes('type=recovery'));
  if (isRecovery && !window.location.pathname.startsWith('/recuperar-clave')) {
    window.location.replace(`/recuperar-clave${query}${hash}`);
  }
})();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AuthProvider>
      <AppExitGuard />
      <RouterProvider router={router} />
    </AuthProvider>
  </React.StrictMode>
);
