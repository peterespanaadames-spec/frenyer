import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sparkles, AlertCircle } from 'lucide-react';
import { setSessionHandle, withSessionInit } from '../../lib/supabase/api';

/**
 * Detecta si el callback trae un enlace de recuperación de clave. Supabase
 * puede caer en esta ruta (Site URL) si /recuperar-clave no está en su lista
 * de Redirect URLs; en ese caso se traslada el token a la pantalla correcta.
 */
function recoveryLandingUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash || '';
  const search = window.location.search || '';
  const combined = `${search}&${hash}`;
  const isRecovery =
    combined.includes('type=recovery') ||
    combined.includes('error_code=otp_expired') ||
    combined.includes('recovery_token=');
  if (!isRecovery || window.location.pathname.startsWith('/recuperar-clave')) return null;
  return `/recuperar-clave${search}${hash}`;
}

export function AuthCallback() {
  const navigate = useNavigate();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isRecoveryRedirect] = useState(() => recoveryLandingUrl() !== null);

  useEffect(() => {
    let isMounted = true;

    const recoveryTarget = recoveryLandingUrl();
    if (recoveryTarget) {
      window.location.replace(recoveryTarget);
      return () => {
        isMounted = false;
      };
    }

    const processAuth = async () => {
      try {
        // El intercambio con Google lo resuelve el servidor: aqui solo se
        // consulta la sesion ya establecida en la cookie httpOnly.
        const res = await fetch('/api/auth/session', withSessionInit());

        if (!res.ok) {
          if (isMounted) setErrorMsg('No se pudo completar el inicio de sesión.');
          return;
        }

        const json = await res.json();
        if (json?.data?.sessionId) {
          setSessionHandle(json.data.sessionId);
        }
        const role = (json?.data?.role || '').toLowerCase();

        if (isMounted) {
          if (role === 'cliente' || role === 'customer') {
            navigate('/', { replace: true });
          } else {
            navigate('/dashboard', { replace: true });
          }
        }
      } catch (err: any) {
        if (isMounted) setErrorMsg(err?.message || 'Error procesando la autenticación.');
      }
    };

    processAuth();

    const timeout = setTimeout(() => {
      if (isMounted) {
        navigate('/login', { replace: true });
      }
    }, 6000);

    return () => {
      isMounted = false;
      clearTimeout(timeout);
    };
  }, [navigate]);

  return (
    <div className="min-h-screen bg-[#0b0f19] flex flex-col items-center justify-center p-4">
      <div className="bg-[#121827] border border-slate-800 rounded-2xl p-8 max-w-md w-full shadow-2xl flex flex-col items-center text-center">
        {errorMsg ? (
          <>
            <div className="w-12 h-12 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center mb-4 text-red-400">
              <AlertCircle className="w-6 h-6" />
            </div>
            <h3 className="text-white font-medium text-lg mb-2">Error de autenticación</h3>
            <p className="text-slate-400 text-sm mb-6">{errorMsg}</p>
            <button
              onClick={() => navigate('/login', { replace: true })}
              className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white text-sm font-medium rounded-xl transition-all"
            >
              Volver al inicio de sesión
            </button>
          </>
        ) : (
          <>
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-violet-600 to-indigo-500 flex items-center justify-center mb-4 shadow-lg shadow-violet-500/20 animate-pulse">
              <Sparkles className="w-7 h-7 text-white" />
            </div>
            <h3 className="text-white font-medium text-lg mb-1">
              {isRecoveryRedirect ? 'Abriendo recuperación de clave' : 'Completando autenticación'}
            </h3>
            <p className="text-slate-400 text-sm">
              {isRecoveryRedirect
                ? 'Te llevamos a la pantalla para restablecer tu contraseña...'
                : 'Validando credenciales y preparando tu sesión...'}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
