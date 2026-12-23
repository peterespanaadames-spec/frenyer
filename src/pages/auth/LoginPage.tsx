import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { isInternalRole } from '../../lib/auth/roles';
import { getActiveExchangeRate } from '../../lib/currency';
import { getMobileVersion, resolveMobileLanding, useIsMobileViewport, useIsPhoneViewport } from '../../lib/mobileExperience';
import { MobileWelcome } from './MobileWelcome';
import { MobileLogin } from './MobileLogin';
import { MobileOtpLogin } from './MobileOtpLogin';
import { MobileRegister } from './MobileRegister';
import { MobileRecovery } from './MobileRecovery';
import {
  normalizeOtpCode,
  requestLoginCode,
  validateOtpCode,
  validateOtpEmail,
  type LoginMethod
} from '../../lib/auth/otp';
import {
  completePasswordRecovery,
  consumeRecoveryLink,
  requestPasswordRecovery,
  validateRecoveryPassword,
  verifyRecoveryLink
} from '../../lib/auth/recovery';
import {
  Sparkles,
  Mail,
  Lock,
  User,
  Eye,
  EyeOff,
  ArrowLeft,
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Zap,
  Coins,
  BarChart3,
  TrendingUp,
  TrendingDown
} from 'lucide-react';

// Paleta fiel a la referencia de Frenyer (HTML)
const C = {
  dark: '#18181B',
  charcoal: '#111827',
  gold: '#FACC15',
  goldSoft: '#FEF08A',
  goldLight: '#FEFCE8',
  surface: '#F8FAFC',
  border: '#E2E8F0',
  green: '#16A34A',
  red: '#EF4444',
  slate500: '#64748B',
  slate600: '#475569',
  zinc900: '#18181B'
};

const font = "'Plus Jakarta Sans', system-ui, -apple-system, sans-serif";

// Orden de las pestañas del mockup que el login rota automáticamente.
const PREVIEW_ORDER = ['dashboard', 'ventas', 'tienda'] as const;

// Frases que se intercambian bajo el titular del hero.
const HERO_PHRASES = ['Sin estrés', 'Sin complicaciones'] as const;

// Vistas del panel derecho del acceso.
type AuthView = 'welcome' | 'login' | 'register' | 'recovery' | 'reset';

export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { signInWithEmail, signInWithEmailCode, signUpWithEmail } = useAuth();
  const isPhoneViewport = useIsMobileViewport();
  const isPhoneAnyOrientation = useIsPhoneViewport();
  // Si la versión elegida es Móvil 2, girar el teléfono no debe cambiar a la
  // interfaz de escritorio/tablet: se mantiene la variante móvil.
  const showMobileLogin =
    getMobileVersion() === 'movil2' ? isPhoneAnyOrientation : isPhoneViewport;

  const isRegisterInitial = location.pathname.includes('registro');
  const isRecoveryInitial = location.pathname.startsWith('/recuperar-clave');
  const [isRegister, setIsRegister] = useState(isRegisterInitial);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // Recuperación de clave: correo verificado y estado del enlace.
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoveryChecking, setRecoveryChecking] = useState(false);
  // Login A (contraseña) y Login B (código de acceso al correo).
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('password');
  const [otpCode, setOtpCode] = useState('');
  const [otpSentEmail, setOtpSentEmail] = useState<string | null>(null);
  const otpSent = Boolean(otpSentEmail && otpSentEmail === email.trim().toLowerCase());
  const [view, setView] = useState<AuthView>(
    isRegisterInitial ? 'register' : isRecoveryInitial ? 'recovery' : 'welcome'
  );

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [preview, setPreview] = useState<'dashboard' | 'ventas' | 'tienda'>('dashboard');
  // Rotación automática de las pestañas del mockup: se detiene cuando el visitante elige una.
  const [previewAuto, setPreviewAuto] = useState(true);
  const [heroPhrase, setHeroPhrase] = useState(0);
  // Tasa BCV: se muestra la última vista en este navegador y se cambia a la actual.
  const [bcvRate, setBcvRate] = useState<number | null>(() => {
    const stored = getActiveExchangeRate();
    return stored > 0 ? stored : null;
  });
  const [previousBcvRate, setPreviousBcvRate] = useState<number | null>(null);
  const [showPreviousRate, setShowPreviousRate] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setHeroPhrase((prev) => (prev + 1) % HERO_PHRASES.length);
    }, 2600);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let active = true;
    let swapTimer: number | undefined;
    fetch('/api/bcv/rates')
      .then((res) => res.json())
      .then((json) => {
        const current = Number(json?.appliedRate) || Number(json?.usdRate) || Number(json?.currentRate) || 0;
        if (!active || !current) return;
        let stored = 0;
        try {
          stored = parseFloat(localStorage.getItem('frenyer_login_bcv_rate') || '') || 0;
        } catch {
          stored = 0;
        }
        setBcvRate(current);
        if (stored > 0 && Math.abs(stored - current) > 0.0001) {
          setPreviousBcvRate(stored);
          setShowPreviousRate(true);
          swapTimer = window.setTimeout(() => setShowPreviousRate(false), 1800);
        }
        try {
          localStorage.setItem('frenyer_login_bcv_rate', String(current));
        } catch {
          // Sin almacenamiento: solo se muestra la tasa actual.
        }
      })
      .catch(() => {
        // La tasa es informativa: si falla, queda el texto «Bs. / USD».
      });
    return () => {
      active = false;
      if (swapTimer) window.clearTimeout(swapTimer);
    };
  }, []);

  useEffect(() => {
    if (!previewAuto) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setPreview((prev) => {
        const idx = PREVIEW_ORDER.indexOf(prev);
        return PREVIEW_ORDER[(idx + 1) % PREVIEW_ORDER.length];
      });
    }, 3500);
    return () => window.clearInterval(id);
  }, [previewAuto]);

  const selectPreview = (next: 'dashboard' | 'ventas' | 'tienda') => {
    setPreview(next);
    setPreviewAuto(false);
  };

  useEffect(() => {
    fetch('/api/public/config')
      .then((r) => r.json())
      .then((json) => {
        if (json?.success && json?.data?.logo) setLogo(json.data.logo);
      })
      .catch(() => {});
  }, []);

  // Enlace de recuperación: se lee una sola vez, se limpia de la URL y se
  // canjea en el servidor antes de mostrar el formulario de nueva clave.
  useEffect(() => {
    if (!isRecoveryInitial) return;
    const link = consumeRecoveryLink();
    if (link.error) {
      setError('El enlace de recuperación es inválido o expiró. Solicita uno nuevo.');
      setView('recovery');
      return;
    }
    if (!link.accessToken && !link.tokenHash) {
      setView('recovery');
      return;
    }
    setView('recovery');
    setRecoveryChecking(true);
    verifyRecoveryLink({ accessToken: link.accessToken, tokenHash: link.tokenHash })
      .then(({ email: accountEmail }) => {
        setRecoveryEmail(accountEmail);
        setView('reset');
      })
      .catch((err: any) => {
        setError(err?.message || 'El enlace de recuperación es inválido o expiró.');
        setView('recovery');
      })
      .finally(() => setRecoveryChecking(false));
  }, [isRecoveryInitial]);

  const navigateAfterLogin = () => {
    // Móvil en teléfono: primero se elige la versión (Móvil 1 o Móvil 2).
    // En escritorio resolveMobileLanding() devuelve null y nada cambia.
    const nextParam = new URLSearchParams(location.search).get('next');
    if (nextParam && nextParam.startsWith('/movil')) {
      navigate(nextParam, { replace: true });
    } else {
      const mobileLanding = resolveMobileLanding();
      if (mobileLanding) {
        navigate(mobileLanding, { replace: true });
      } else if (isInternalRole(localStorage.getItem('frenyer_user_role'))) {
        navigate('/dashboard', { replace: true });
      } else {
        navigate('/', { replace: true });
      }
    }
  };

  const switchLoginMethod = (method: LoginMethod) => {
    setLoginMethod(method);
    setError(null);
    setSuccessMessage(null);
  };

  const handleRequestOtpCode = async () => {
    const cleanEmail = email.trim().toLowerCase();
    const emailError = validateOtpEmail(cleanEmail);
    if (emailError) {
      setError(emailError);
      return;
    }
    setError(null);
    setSuccessMessage(null);
    setLoading(true);
    try {
      const message = await requestLoginCode(cleanEmail);
      setOtpSentEmail(cleanEmail);
      setOtpCode('');
      setSuccessMessage(message);
    } catch (err: any) {
      setError(err?.message || 'No se pudo enviar el código de acceso.');
    } finally {
      setLoading(false);
    }
  };

  const resetOtpRequest = () => {
    setOtpSentEmail(null);
    setOtpCode('');
    setError(null);
    setSuccessMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);

    const cleanEmail = email.trim();
    const cleanPassword = password.trim();

    // --- Recuperación de clave: solicitar enlace ---
    if (view === 'recovery') {
      if (!cleanEmail) {
        setError('Ingresa el correo de tu cuenta.');
        return;
      }
      setLoading(true);
      try {
        const message = await requestPasswordRecovery(cleanEmail);
        setSuccessMessage(message);
      } catch (err: any) {
        setError(err?.message || 'No se pudo enviar la solicitud de recuperación.');
      } finally {
        setLoading(false);
      }
      return;
    }

    // --- Recuperación de clave: fijar la nueva clave ---
    if (view === 'reset') {
      const passwordError = validateRecoveryPassword(password);
      if (passwordError) {
        setError(passwordError);
        return;
      }
      if (password !== confirmPassword) {
        setError('Las contraseñas no coinciden.');
        return;
      }
      setLoading(true);
      try {
        const message = await completePasswordRecovery(password);
        setPassword('');
        setConfirmPassword('');
        setLoginMethod('password');
        setOtpSentEmail(null);
        setOtpCode('');
        setView('login');
        setIsRegister(false);
        setSuccessMessage(message);
      } catch (err: any) {
        setError(err?.message || 'No se pudo actualizar la contraseña.');
      } finally {
        setLoading(false);
      }
      return;
    }

    // --- Login B: código OTP de un solo uso enviado al correo ---
    if (view === 'login' && loginMethod === 'code') {
      const otpEmail = cleanEmail.toLowerCase();
      if (!otpSent) {
        await handleRequestOtpCode();
        return;
      }
      const cleanCode = normalizeOtpCode(otpCode);
      const codeError = validateOtpCode(cleanCode);
      if (codeError) {
        setError(codeError);
        return;
      }
      setLoading(true);
      try {
        const { error: signInError } = await signInWithEmailCode(otpEmail, cleanCode);
        if (signInError) {
          setError(signInError.message || 'El código es incorrecto o expiró. Solicita uno nuevo.');
        } else {
          navigateAfterLogin();
        }
      } catch (err: any) {
        setError(err?.message || 'Error inesperado al iniciar sesión.');
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!cleanEmail || !cleanPassword) {
      setError('Por favor completa el correo y la contraseña.');
      return;
    }

    if (isRegister) {
      if (!fullName.trim()) {
        setError('Por favor introduce tu nombre completo.');
        return;
      }
      if (cleanPassword !== confirmPassword.trim()) {
        setError('Las contraseñas no coinciden.');
        return;
      }
      if (cleanPassword.length < 6) {
        setError('La contraseña debe tener al menos 6 caracteres.');
        return;
      }

      setLoading(true);
      try {
        const { error: signUpError } = await signUpWithEmail(
          cleanEmail,
          cleanPassword,
          fullName.trim(),
          'gerente'
        );
        if (signUpError) {
          setError(signUpError.message || 'Error al crear la cuenta.');
        } else {
          navigate('/', { replace: true });
        }
      } catch (err: any) {
        setError(err?.message || 'Error inesperado durante el registro.');
      } finally {
        setLoading(false);
      }
    } else {
      setLoading(true);
      try {
        const { error: signInError } = await signInWithEmail(cleanEmail, cleanPassword);
        if (signInError) {
          setError(signInError.message || 'Error al iniciar sesión. Verifica tu correo y contraseña.');
        } else {
          navigateAfterLogin();
        }
      } catch (err: any) {
        setError(err?.message || 'Error inesperado al iniciar sesión.');
      } finally {
        setLoading(false);
      }
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 14px',
    borderRadius: 10,
    background: C.surface,
    border: `1px solid ${C.border}`,
    outline: 'none',
    fontSize: 13.5,
    fontFamily: font,
    transition: 'all 0.2s ease',
    color: C.charcoal
  };

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: 12,
    fontWeight: 700,
    color: '#334155',
    marginBottom: 4
  };

  const otpSubmitStyle: React.CSSProperties = {
    width: '100%',
    padding: '12px 20px',
    borderRadius: 11,
    background: C.zinc900,
    color: '#FFFFFF',
    fontWeight: 700,
    fontSize: 14,
    border: 'none',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    boxShadow: '0 8px 24px -8px rgba(15,23,42,0.16)',
    transition: 'all 0.2s',
    marginTop: 2
  };

  const goTo = (v: AuthView) => {
    setView(v);
    setError(null);
    setSuccessMessage(null);
    if (v === 'register') setIsRegister(true);
    if (v === 'login') setIsRegister(false);
  };

  // En el teléfono, la bienvenida usa la pantalla de La Ñapa.
  // En escritorio no cambia nada: sigue el diseño actual.
  if (showMobileLogin && view === 'welcome') {
    return <MobileWelcome onStart={() => goTo('register')} onLogin={() => goTo('login')} />;
  }

  // En el teléfono, el inicio de sesión usa la variante amarilla de letras
  // grandes. Escritorio y tablet (768 px o más) siguen con el diseño actual.
  if (showMobileLogin && view === 'login') {
    if (loginMethod === 'code') {
      return (
        <MobileOtpLogin
          email={email}
          onEmailChange={setEmail}
          code={otpCode}
          onCodeChange={setOtpCode}
          codeSent={otpSent}
          codeSentEmail={otpSentEmail}
          loginMethod={loginMethod}
          onLoginMethodChange={switchLoginMethod}
          loading={loading}
          error={error}
          successMessage={successMessage}
          onSubmit={handleSubmit}
          onResend={handleRequestOtpCode}
          onChangeEmail={resetOtpRequest}
          onBack={() => goTo('welcome')}
          onRegister={() => goTo('register')}
          onForgotPassword={() => goTo('recovery')}
        />
      );
    }
    return (
      <MobileLogin
        email={email}
        onEmailChange={setEmail}
        password={password}
        onPasswordChange={setPassword}
        showPassword={showPassword}
        onTogglePassword={() => setShowPassword((visible) => !visible)}
        loginMethod={loginMethod}
        onLoginMethodChange={switchLoginMethod}
        loading={loading}
        error={error}
        successMessage={successMessage}
        onSubmit={handleSubmit}
        onBack={() => goTo('welcome')}
        onRegister={() => goTo('register')}
        onForgotPassword={() => goTo('recovery')}
      />
    );
  }

  // Registro en el teléfono: mismo fondo amarillo e ilustración del acceso.
  if (showMobileLogin && view === 'register') {
    return (
      <MobileRegister
        fullName={fullName}
        onFullNameChange={setFullName}
        email={email}
        onEmailChange={setEmail}
        password={password}
        onPasswordChange={setPassword}
        confirmPassword={confirmPassword}
        onConfirmPasswordChange={setConfirmPassword}
        showPassword={showPassword}
        onTogglePassword={() => setShowPassword((visible) => !visible)}
        loading={loading}
        error={error}
        successMessage={successMessage}
        onSubmit={handleSubmit}
        onBack={() => goTo('welcome')}
        onLogin={() => goTo('login')}
      />
    );
  }

  // Recuperación de clave en el teléfono: mismo estilo amarillo de La Ñapa.
  if (showMobileLogin && (view === 'recovery' || view === 'reset')) {
    return (
      <MobileRecovery
        mode={view === 'reset' ? 'reset' : 'request'}
        verifying={recoveryChecking}
        email={view === 'reset' ? recoveryEmail : email}
        onEmailChange={setEmail}
        password={password}
        onPasswordChange={setPassword}
        confirmPassword={confirmPassword}
        onConfirmPasswordChange={setConfirmPassword}
        showPassword={showPassword}
        onTogglePassword={() => setShowPassword((visible) => !visible)}
        loading={loading}
        error={error}
        successMessage={successMessage}
        onSubmit={handleSubmit}
        onBack={() => goTo('login')}
      />
    );
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'row',
        fontFamily: font,
        background: '#FFFFFF',
        overflowX: 'hidden'
      }}
      className="auth-page-v2"
    >
      {/* ============ COLUMNA IZQUIERDA: HERO (PC) ============ */}
      <section
        className="auth-hero-col"
        style={{
          width: '100%',
          background:
            'radial-gradient(circle at 0% 0%, rgba(253,224,71,0.62) 0%, rgba(254,240,138,0.42) 28%, rgba(254,249,195,0.25) 52%, rgba(255,255,255,0.95) 82%, #FFFFFF 100%), linear-gradient(135deg, #FEF08A 0%, #FEF9C3 35%, #FEFCE8 65%, #FFFFFF 100%)',
          padding: 'clamp(20px, 4vh, 44px) clamp(24px, 3vw, 48px)',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          position: 'relative',
          overflow: 'hidden'
        }}
      >
        <div
          style={{
            width: '100%',
            maxWidth: 740,
            margin: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: 'clamp(14px, 1.7vw, 22px)',
            zIndex: 10
          }}
        >
          {/* Bloque superior: Pill + Tasa BCV + Título + Descripción */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 15px',
                  borderRadius: 9999,
                  background: 'rgba(255,255,255,0.92)',
                  border: '1px solid rgba(226,232,240,0.9)',
                  boxShadow: '0 1px 2px rgba(15,23,42,0.04)'
                }}
              >
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#10B981', animation: 'pulse 2s infinite' }} />
                <span style={{ fontSize: 12.5, fontWeight: 600, color: '#374151', letterSpacing: '0.02em' }}>
                  Gestión Administrativa + Punto de Venta + Tienda Online
                </span>
              </div>
            </div>

            <h1
              style={{
                fontSize: 'clamp(27px, 3vw, 42px)',
                fontWeight: 800,
                color: C.zinc900,
                letterSpacing: '-0.025em',
                lineHeight: 1.18,
                margin: '0 0 10px 0'
              }}
            >
              Tu sistema de{' '}
              <span
                style={{
                  display: 'inline-block',
                  background: C.gold,
                  color: C.zinc900,
                  padding: '2px 13px',
                  borderRadius: 12,
                  border: '1px solid rgba(250,204,21,0.6)',
                  boxShadow: '0 1px 2px rgba(15,23,42,0.04)'
                }}
              >
                Punto de Venta
              </span>{' '}
              y gestión total{' '}
              <span
                key={heroPhrase}
                style={{
                  display: 'inline-block',
                  whiteSpace: 'nowrap',
                  padding: '2px 10px',
                  borderRadius: 12,
                  background: C.zinc900,
                  color: C.gold,
                  border: '1px solid rgba(250,204,21,0.5)',
                  fontSize: 'clamp(16px, 1.5vw, 22px)',
                  lineHeight: 1.25,
                  verticalAlign: 'middle',
                  animation: 'fadeInUp 0.35s cubic-bezier(0.16,1,0.3,1) forwards'
                }}
              >
                {HERO_PHRASES[heroPhrase]}
              </span>
            </h1>

            <p style={{ color: '#475569', fontSize: 'clamp(14px, 1.15vw, 16.5px)', lineHeight: 1.6, margin: 0, maxWidth: 680 }}>
              Digitaliza tu negocio con <strong style={{ fontWeight: 600, color: C.zinc900 }}>Frenyer</strong> todo en un solo Lugar. Controla tus Ventas, inventario multimoneda{' '}
              <span style={{ fontWeight: 600, color: '#1F2937' }}>(Bs. / USD)</span>, CXC, CXP y tu propia tienda online desde cualquier dispositivo.
            </p>
          </div>

          {/* 3 Pilares en una fila compacta */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
            {[
              { icon: <Zap size={17} />, title: 'Ventas Flash & POS', desc: 'Facturación rápida sincronizada con tu tienda.', bg: C.zinc900, fg: '#FACC15', border: 'none' },
              { icon: <Coins size={17} />, title: 'Multimoneda Bs. / USD', desc: 'Conversión automática con tasa diaria.', bg: C.goldSoft, fg: C.zinc900, border: '1px solid #FDE047' },
              { icon: <BarChart3 size={17} />, title: 'Control en Tiempo Real', desc: 'Alertas de stock, utilidades y cobranzas.', bg: '#D1FAE5', fg: '#047857', border: '1px solid #A7F3D0' }
            ].map((p, i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 11,
                  background: 'rgba(255,255,255,0.9)',
                  backdropFilter: 'blur(4px)',
                  padding: '13px 14px',
                  borderRadius: 12,
                  border: '1px solid rgba(226,232,240,0.85)'
                }}
              >
                <div
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 9,
                    background: p.bg,
                    color: p.fg,
                    border: p.border,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    marginTop: 1
                  }}
                >
                  {p.icon}
                </div>
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: 13.5, fontWeight: 700, color: C.zinc900, lineHeight: 1.3, margin: 0 }}>{p.title}</p>
                  <p style={{ fontSize: 12, color: '#64748B', margin: '3px 0 0 0', lineHeight: 1.35 }}>{p.desc}</p>
                </div>
              </div>
            ))}
          </div>

          {/* Mockup interactivo compacto */}
          <div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: '#475569' }}>Explora la interfaz real de Frenyer:</span>
              <div style={{ display: 'inline-flex', padding: 4, borderRadius: 10, background: '#FFFFFF', border: '1px solid #E2E8F0' }}>
                {(['dashboard', 'ventas', 'tienda'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => selectPreview(v)}
                    style={{
                      padding: '5px 13px',
                      borderRadius: 8,
                      fontSize: 12,
                      fontWeight: 600,
                      border: 'none',
                      cursor: 'pointer',
                      background: preview === v ? C.zinc900 : 'transparent',
                      color: preview === v ? '#FFFFFF' : '#475569',
                      transition: 'all 0.2s'
                    }}
                  >
                    {v === 'dashboard' ? 'Dashboard' : v === 'ventas' ? 'Ventas Flash' : 'Tienda Online'}
                  </button>
                ))}
              </div>
            </div>

            <div style={{ background: '#FFFFFF', borderRadius: 14, boxShadow: '0 22px 48px -12px rgba(15,23,42,0.18), 0 0 0 1px rgba(226,232,240,0.9)', overflow: 'hidden' }}>
              <div style={{ background: 'rgba(248,250,252,0.9)', borderBottom: '1px solid rgba(226,232,240,0.8)', padding: '8px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'rgba(248,113,113,0.85)' }} />
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'rgba(251,191,36,0.85)' }} />
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'rgba(52,211,153,0.85)' }} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => {
                      if (previousBcvRate) setShowPreviousRate((prev) => !prev);
                    }}
                    title={previousBcvRate ? 'Ver tasa BCV anterior / actual' : 'Tasa BCV actual'}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '3px 10px',
                      borderRadius: 9999,
                      fontSize: 11,
                      fontWeight: 700,
                      background: showPreviousRate ? '#FFFFFF' : C.goldSoft,
                      color: C.zinc900,
                      border: '1px solid rgba(253,224,71,0.8)',
                      cursor: previousBcvRate ? 'pointer' : 'default',
                      transition: 'background 0.25s ease'
                    }}
                  >
                    <span
                      key={showPreviousRate ? 'prev' : 'current'}
                      style={{
                        fontVariantNumeric: 'tabular-nums',
                        animation: 'fadeInUp 0.35s cubic-bezier(0.16,1,0.3,1) forwards'
                      }}
                    >
                      Bs.{' '}
                      {(showPreviousRate && previousBcvRate ? previousBcvRate : bcvRate ?? 0).toLocaleString('es-VE', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2
                      })}
                    </span>
                    {showPreviousRate ? (
                      <span style={{ fontSize: 9, fontWeight: 600, color: '#64748B' }}>ant.</span>
                    ) : previousBcvRate && bcvRate ? (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 1,
                          fontSize: 9,
                          color: bcvRate >= previousBcvRate ? '#047857' : '#B91C1C'
                        }}
                      >
                        {bcvRate >= previousBcvRate ? <TrendingUp size={10} /> : <TrendingDown size={10} />}
                        {Math.abs(bcvRate - previousBcvRate).toFixed(2)}
                      </span>
                    ) : null}
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', height: 'clamp(205px, 26vh, 268px)', background: '#F8FAFC' }}>
                <aside style={{ width: 136, background: '#FFFFFF', borderRight: '1px solid rgba(226,232,240,0.8)', padding: '10px 9px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', flexShrink: 0 }}>
                  <div>
                    <div style={{ padding: '0 4px 6px', marginBottom: 5, borderBottom: '1px solid #F1F5F9' }}>
                      <span style={{ fontWeight: 800, fontSize: 13.5, letterSpacing: '-0.02em', color: C.zinc900 }}>
                        Frenyer<span style={{ display: 'inline-block', width: 5, height: 5, borderRadius: '50%', background: C.gold, marginLeft: 3, verticalAlign: 'middle' }} />
                      </span>
                    </div>
                    <p style={{ padding: '0 4px', fontSize: 9, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#94A3B8', margin: '0 0 4px 0' }}>Principal</p>
                    <nav style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11.5, fontWeight: 500 }}>
                      {[
                        { id: 'dashboard', label: 'Dashboard' },
                        { id: 'ventas', label: 'Ventas Flash' },
                        { id: 'tienda', label: 'Tienda Online' }
                      ].map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => selectPreview(item.id as 'dashboard' | 'ventas' | 'tienda')}
                          style={{
                            width: '100%',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 7,
                            padding: '6px 8px',
                            borderRadius: 7,
                            border: 'none',
                            cursor: 'pointer',
                            background: preview === item.id ? C.zinc900 : 'transparent',
                            color: preview === item.id ? '#FFFFFF' : '#475569',
                            fontWeight: preview === item.id ? 600 : 500,
                            transition: 'all 0.2s',
                            textAlign: 'left'
                          }}
                        >
                          {item.label}
                        </button>
                      ))}
                    </nav>
                  </div>
                  <div style={{ borderTop: '1px solid #F1F5F9', padding: '5px 4px 0' }}>
                    <div style={{ fontSize: 9.5, fontWeight: 700, color: C.zinc900 }}>Frenyer<span style={{ color: C.gold }}>•</span></div>
                    <div style={{ fontSize: 8.5, color: '#94A3B8' }}>Bs. / USD Sincronizado</div>
                  </div>
                </aside>

                <div style={{ flex: 1, padding: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                  {preview === 'dashboard' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, animation: 'fadeInUp 0.3s cubic-bezier(0.16,1,0.3,1) forwards' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div>
                          <h3 style={{ fontSize: 12, fontWeight: 800, color: C.zinc900, margin: 0 }}>Resumen operativo</h3>
                          <p style={{ fontSize: 9, color: '#64748B', margin: 0 }}>Indicadores clave de tu organización.</p>
                        </div>
                        <span style={{ fontSize: 8.5, fontWeight: 600, padding: '3px 7px', borderRadius: 5, background: '#ECFDF5', color: '#047857', border: '1px solid #A7F3D0' }}>● En línea</span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 7 }}>
                        {[
                          { label: 'Ventas (7 días)', value: '$373.61', color: '#059669', sub: 'Recibos' },
                          { label: 'Utilidad Mes', value: '$1,240.80', color: C.zinc900, sub: '+18.4%', subColor: '#059669' },
                          { label: 'Inventario', value: '63.054', color: C.zinc900, sub: 'En almacén' },
                          { label: 'Bajo mínimo', value: '37', color: '#EF4444', sub: 'Reponer' }
                        ].map((k, i) => (
                          <div key={i} style={{ background: '#FFFFFF', padding: '7px 8px', borderRadius: 6, border: '1px solid rgba(226,232,240,0.85)' }}>
                            <p style={{ fontSize: 8.5, fontWeight: 600, color: '#64748B', margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{k.label}</p>
                            <p style={{ fontSize: 13, fontWeight: 800, color: k.color, margin: '1px 0 0 0' }}>{k.value}</p>
                            <p style={{ fontSize: 7.5, color: k.subColor || '#94A3B8', margin: '1px 0 0 0', fontWeight: k.subColor ? 600 : 400 }}>{k.sub}</p>
                          </div>
                        ))}
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }}>
                        <div style={{ background: '#FFFFFF', padding: '7px 9px', borderRadius: 7, border: '1px solid rgba(226,232,240,0.85)' }}>
                          <p style={{ fontSize: 10, fontWeight: 700, color: C.zinc900, margin: '0 0 4px 0' }}>Top productos más vendidos</p>
                          {['Multi examen — 85 uds.', 'IMPRESION B/NEGRO — 65 uds.', 'Copias carta — 54 uds.'].map((t, i) => (
                            <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '3px 0', borderBottom: i < 2 ? '1px solid #F1F5F9' : 'none', fontSize: 8.5 }}>
                              <span style={{ fontWeight: 500, color: '#334155', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', paddingRight: 3 }}>{t.split(' — ')[0]}</span>
                              <span style={{ padding: '1px 4px', borderRadius: 9999, background: C.zinc900, color: '#FFFFFF', fontWeight: 700, fontSize: 7.5, flexShrink: 0 }}>{t.split(' — ')[1]}</span>
                            </div>
                          ))}
                        </div>
                        <div style={{ background: '#FFFFFF', padding: '5px 7px', borderRadius: 6, border: '1px solid rgba(226,232,240,0.85)' }}>
                          <p style={{ fontSize: 8.5, fontWeight: 700, color: C.zinc900, margin: '0 0 3px 0' }}>Productos con bajo stock</p>
                          {['CAUCHO 90-90-18 TT 8PR', 'Embobinado 5 cables', 'Hoja de examen'].map((t, i) => (
                            <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 0', borderBottom: i < 2 ? '1px solid #F1F5F9' : 'none', fontSize: 7.5 }}>
                              <span style={{ fontWeight: 500, color: '#334155', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', paddingRight: 3 }}>{t}</span>
                              <span style={{ padding: '1px 4px', borderRadius: 9999, background: '#FEF2F2', color: '#DC2626', fontWeight: 700, fontSize: 6.5, flexShrink: 0 }}>Stock: 0</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}

                  {preview === 'ventas' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, animation: 'fadeInUp 0.3s cubic-bezier(0.16,1,0.3,1) forwards' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div>
                          <h3 style={{ fontSize: 10.5, fontWeight: 800, color: C.zinc900, margin: 0 }}>Ventas Flash — Caja Rápida</h3>
                          <p style={{ fontSize: 7.5, color: '#64748B', margin: 0 }}>Cobra en USD o Bolívares al instante.</p>
                        </div>
                        <span style={{ padding: '3px 7px', borderRadius: 5, background: C.goldSoft, color: C.zinc900, fontWeight: 700, fontSize: 8.5 }}>1 USD = 926.36 Bs.</span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1.35fr 1fr', gap: 8, alignItems: 'stretch' }}>
                        <div style={{ background: '#FFFFFF', padding: 6, borderRadius: 7, border: '1px solid rgba(226,232,240,0.85)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {[
                            { name: 'Kit Embobinado 5 Cables', disp: 'Disp: 24 uds • SKU-104', price: '$14.50' },
                            { name: 'Caucho 90-90-18 Reforzado', disp: 'Disp: 12 uds • SKU-209', price: '$38.00' },
                            { name: 'Resma Papel Carta 500h', disp: 'Disp: 90 uds • SKU-012', price: '$5.20' }
                          ].map((p, i) => (
                            <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#F8FAFC', padding: '6px 8px', borderRadius: 6, border: '1px solid rgba(226,232,240,0.7)' }}>
                              <div style={{ minWidth: 0 }}>
                                <p style={{ fontSize: 10, fontWeight: 700, color: C.zinc900, margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</p>
                                <p style={{ fontSize: 7.5, color: '#64748B', margin: 0 }}>{p.disp}</p>
                              </div>
                              <span style={{ fontSize: 11, fontWeight: 800, color: '#059669', flexShrink: 0, marginLeft: 4 }}>{p.price}</span>
                            </div>
                          ))}
                        </div>
                        <div style={{ background: C.zinc900, color: '#FFFFFF', padding: 9, borderRadius: 7, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                          <div>
                            <p style={{ fontSize: 8.5, color: '#94A3B8', textTransform: 'uppercase', fontWeight: 600, margin: 0 }}>Total a cobrar</p>
                            <p style={{ fontSize: 18, fontWeight: 800, color: C.gold, margin: '3px 0 1px 0' }}>$57.70 USD</p>
                            <p style={{ fontSize: 9.5, color: '#CBD5E1', fontWeight: 500, margin: 0 }}>Bs. 53,450.97</p>
                          </div>
                          <div style={{ paddingTop: 6, borderTop: '1px solid #27272A' }}>
                            <div style={{ width: '100%', padding: '7px 0', borderRadius: 6, background: '#10B981', color: '#022C22', fontWeight: 800, fontSize: 9, textAlign: 'center' }}>
                              ✓ Cobrar y Emitir Recibo
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {preview === 'tienda' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, animation: 'fadeInUp 0.3s cubic-bezier(0.16,1,0.3,1) forwards' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <div>
                          <h3 style={{ fontSize: 10.5, fontWeight: 800, color: C.zinc900, margin: 0 }}>Catálogo Tienda Online</h3>
                          <p style={{ fontSize: 7.5, color: '#64748B', margin: 0 }}>Inventario sincronizado automáticamente con tu almacén.</p>
                        </div>
                        <span style={{ padding: '3px 7px', borderRadius: 5, background: C.zinc900, color: C.gold, fontWeight: 700, fontSize: 8.5 }}>frenyer.store/tu-negocio</span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                        {[
                          { emoji: '⚡', name: 'Repuesto Motor', price: '$24.00', badge: 'En stock', badgeBg: '#F1F5F9', badgeFg: '#475569', bg: '#FEF3C7', fg: '#B45309' },
                          { emoji: '📦', name: 'Pack Papelería', price: '$11.50', badge: 'En stock', badgeBg: '#F1F5F9', badgeFg: '#475569', bg: '#D1FAE5', fg: '#047857' },
                          { emoji: '🛠️', name: 'Kit Herramientas', price: '$45.00', badge: 'Pedido WhatsApp', badgeBg: '#ECFDF5', badgeFg: '#047857', bg: C.zinc900, fg: C.gold }
                        ].map((p, i) => (
                          <div key={i} style={{ background: '#FFFFFF', padding: '12px 8px', borderRadius: 8, border: '1px solid rgba(226,232,240,0.85)', textAlign: 'center' }}>
                            <div style={{ width: 32, height: 32, margin: '0 auto 6px', borderRadius: 8, background: p.bg, color: p.fg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 13 }}>
                              {p.emoji}
                            </div>
                            <p style={{ fontSize: 10, fontWeight: 700, color: C.zinc900, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</p>
                            <p style={{ fontSize: 13, fontWeight: 800, color: '#059669', margin: '2px 0 0 0' }}>{p.price}</p>
                            <span style={{ display: 'inline-block', marginTop: 5, fontSize: 7.5, padding: '3px 7px', borderRadius: 9999, background: p.badgeBg, color: p.badgeFg, fontWeight: 600 }}>{p.badge}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Tarjeta flotante compacta */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                background: 'rgba(255,255,255,0.96)',
                backdropFilter: 'blur(8px)',
                padding: '10px 16px',
                borderRadius: 14,
                boxShadow: '0 12px 26px -8px rgba(15,23,42,0.14), 0 0 0 1px rgba(226,232,240,0.85)',
                width: 'fit-content',
                marginTop: 14,
                position: 'relative',
                zIndex: 20
              }}
              className="auth-float-card"
            >
              <div style={{ width: 36, height: 36, borderRadius: 10, background: 'rgba(16,185,129,0.12)', color: '#059669', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <CheckCircle2 size={20} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontSize: 14, fontWeight: 800, color: C.zinc900 }}>Venta registrada #1048</span>
                  <span style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 8px', borderRadius: 5, background: C.goldSoft, color: C.zinc900 }}>Bs. / USD</span>
                </div>
                <p style={{ fontSize: 12, color: '#64748B', margin: '1px 0 0 0' }}>+$42.50 USD • Inventario actualizado al instante</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ============ COLUMNA DERECHA: PANEL DE ACCESO ============ */}
      <main
        style={{
          width: '100%',
          background: '#FFFFFF',
          padding: '20px 32px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          minHeight: '100vh'
        }}
        className="auth-right-col"
      >
        <div
          style={{
            width: '100%',
            maxWidth: 440,
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            flex: 1
          }}
        >
          {/* Barra superior derecha */}
          <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 10px', borderRadius: 9999, background: 'rgba(254,240,138,0.85)', border: '1px solid rgba(253,224,71,0.9)', fontSize: 11, fontWeight: 700, color: C.zinc900 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#059669' }} />
              Bs. / USD
            </div>
          </header>

          {/* Contenedor central */}
          <div style={{ width: '100%', padding: '12px 0', margin: 'auto 0' }}>
            {/* Logotipo */}
            <div style={{ marginBottom: 16 }}>
              {logo ? (
                <img src={logo} alt="Frenyer" style={{ maxWidth: 170, maxHeight: 68, objectFit: 'contain' }} />
              ) : (
                <div style={{ display: 'inline-flex', alignItems: 'baseline', fontWeight: 800, fontSize: 28, letterSpacing: '-0.02em', color: C.zinc900 }}>
                  Frenyer<span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: C.gold, marginLeft: 3, verticalAlign: 'middle' }} />
                </div>
              )}
            </div>

            {/* --- VISTA BIENVENIDA --- */}
            {view === 'welcome' && (
              <div style={{ animation: 'fadeInUp 0.35s cubic-bezier(0.16,1,0.3,1) forwards' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <button
                    type="button"
                    onClick={() => goTo('register')}
                    style={{ width: '100%', padding: '12px 20px', borderRadius: 11, background: C.zinc900, color: '#FFFFFF', fontWeight: 700, fontSize: 14, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, boxShadow: '0 8px 24px -8px rgba(15,23,42,0.16)', transition: 'all 0.2s' }}
                  >
                    <span>Empezar ahora</span>
                    <ArrowLeft style={{ width: 15, height: 15, color: C.gold, transform: 'rotate(180deg)' }} />
                  </button>

                  <button
                    type="button"
                    onClick={() => goTo('login')}
                    style={{ width: '100%', padding: '12px 20px', borderRadius: 11, background: '#FFFFFF', color: C.zinc900, fontWeight: 700, fontSize: 14, border: '1px solid #CBD5E1', cursor: 'pointer', transition: 'all 0.2s' }}
                  >
                    Ya tengo una cuenta
                  </button>
                </div>
              </div>
            )}

            {/* --- VISTA LOGIN --- */}
            {view === 'login' && (
              <div style={{ animation: 'fadeInUp 0.35s cubic-bezier(0.16,1,0.3,1) forwards' }}>
                <button
                  type="button"
                  onClick={() => goTo('welcome')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#64748B', background: 'none', border: 'none', cursor: 'pointer', marginBottom: 12, padding: 0 }}
                >
                  <ArrowLeft style={{ width: 14, height: 14 }} />
                  Volver al inicio
                </button>

                <h2 style={{ fontSize: 22, fontWeight: 800, color: C.zinc900, letterSpacing: '-0.02em', margin: '0 0 14px 0' }}>
                  Bienvenido de nuevo
                </h2>

                <div className="auth-login-tabs" role="group" aria-label="Forma de inicio de sesión">
                  <button
                    type="button"
                    className={`auth-login-tab${loginMethod === 'password' ? ' is-active' : ''}`}
                    aria-pressed={loginMethod === 'password'}
                    onClick={() => switchLoginMethod('password')}
                  >
                    <Lock style={{ width: 15, height: 15 }} aria-hidden="true" />
                    <span>Contraseña</span>
                  </button>
                  <button
                    type="button"
                    className={`auth-login-tab${loginMethod === 'code' ? ' is-active' : ''}`}
                    aria-pressed={loginMethod === 'code'}
                    onClick={() => switchLoginMethod('code')}
                  >
                    <KeyRound style={{ width: 15, height: 15 }} aria-hidden="true" />
                    <span>Código al correo</span>
                  </button>
                </div>

                {error && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '1px solid #FECACA', color: '#B91C1C', fontSize: 12.5, marginBottom: 12 }}>
                    <AlertCircle style={{ width: 15, height: 15, flexShrink: 0 }} />
                    <span>{error}</span>
                  </div>
                )}

                {successMessage && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10, background: '#ECFDF5', border: '1px solid #A7F3D0', color: '#047857', fontSize: 12.5, marginBottom: 12 }}>
                    <CheckCircle2 style={{ width: 15, height: 15, flexShrink: 0 }} />
                    <span>{successMessage}</span>
                  </div>
                )}

                {loginMethod === 'password' ? (
                  <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <label style={labelStyle} htmlFor="login-email">Correo electrónico</label>
                      <div style={{ position: 'relative' }}>
                        <Mail style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                        <input
                          id="login-email"
                          type="email"
                          required
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="admin@tunegocio.com"
                          style={{ ...inputStyle, paddingLeft: 38 }}
                        />
                      </div>
                    </div>

                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                        <label style={{ ...labelStyle, marginBottom: 0 }} htmlFor="login-pass">Contraseña</label>
                        <button type="button" onClick={() => goTo('recovery')} style={{ fontSize: 11.5, fontWeight: 600, color: '#64748B', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
                          ¿Olvidaste tu contraseña?
                        </button>
                      </div>
                      <div style={{ position: 'relative' }}>
                        <Lock style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                        <input
                          id="login-pass"
                          type={showPassword ? 'text' : 'password'}
                          required
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="••••••••"
                          style={{ ...inputStyle, paddingLeft: 38, paddingRight: 38 }}
                        />
                        <button type="button" onClick={() => setShowPassword(!showPassword)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#64748B', padding: 4 }} title={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}>
                          {showPassword ? <EyeOff style={{ width: 15, height: 15 }} /> : <Eye style={{ width: 15, height: 15 }} />}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      style={{ ...otpSubmitStyle, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.7 : 1 }}
                    >
                      {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>Iniciar Sesión</span>
                      {!loading && <ArrowLeft style={{ width: 15, height: 15, color: C.gold, transform: 'rotate(180deg)' }} />}
                    </button>
                  </form>
                ) : !otpSent ? (
                  <form key="otp-request" onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <p style={{ margin: 0, fontSize: 12.5, color: '#64748B', lineHeight: 1.5 }}>
                      Te enviaremos un código de acceso a tu correo. Con ese código entras sin necesitar tu contraseña.
                    </p>

                    <div>
                      <label style={labelStyle} htmlFor="login-otp-email">Correo electrónico</label>
                      <div style={{ position: 'relative' }}>
                        <Mail style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                        <input
                          id="login-otp-email"
                          type="email"
                          required
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="admin@tunegocio.com"
                          style={{ ...inputStyle, paddingLeft: 38 }}
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      style={{ ...otpSubmitStyle, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.7 : 1 }}
                    >
                      {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>Enviar código</span>
                      {!loading && <ArrowLeft style={{ width: 15, height: 15, color: C.gold, transform: 'rotate(180deg)' }} />}
                    </button>
                  </form>
                ) : (
                  <form key="otp-verify" onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <p style={{ margin: 0, fontSize: 12.5, color: '#64748B', lineHeight: 1.5 }}>
                      Escribe el código que enviamos a{' '}
                      <strong style={{ color: C.zinc900 }}>{otpSentEmail}</strong>. Es de un solo uso y vence automáticamente.
                    </p>

                    <div>
                      <label style={labelStyle} htmlFor="login-otp-code">Código de acceso</label>
                      <div style={{ position: 'relative' }}>
                        <KeyRound style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                        <input
                          id="login-otp-code"
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          maxLength={10}
                          required
                          autoComplete="one-time-code"
                          value={otpCode}
                          onChange={(e) => setOtpCode(normalizeOtpCode(e.target.value))}
                          placeholder="000000"
                          style={{
                            ...inputStyle,
                            paddingLeft: 38,
                            textAlign: 'center',
                            letterSpacing: '0.3em',
                            fontWeight: 800,
                            fontSize: 20,
                            fontVariantNumeric: 'tabular-nums'
                          }}
                        />
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      style={{ ...otpSubmitStyle, cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.7 : 1 }}
                    >
                      {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>Entrar con código</span>
                      {!loading && <ArrowLeft style={{ width: 15, height: 15, color: C.gold, transform: 'rotate(180deg)' }} />}
                    </button>

                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '4px 12px' }}>
                      <button
                        type="button"
                        className="auth-link-btn"
                        onClick={() => void handleRequestOtpCode()}
                        disabled={loading}
                      >
                        Reenviar código
                      </button>
                      <button
                        type="button"
                        className="auth-link-btn"
                        onClick={resetOtpRequest}
                        disabled={loading}
                      >
                        Usar otro correo
                      </button>
                    </div>
                  </form>
                )}

                <p style={{ marginTop: 16, marginBottom: 0, textAlign: 'center', fontSize: 12, color: '#64748B' }}>
                  ¿Aún no tienes cuenta en Frenyer?{' '}
                  <button type="button" onClick={() => goTo('register')} style={{ fontWeight: 700, color: C.zinc900, background: 'none', border: 'none', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}>
                    Créala gratis aquí
                  </button>
                </p>
              </div>
            )}

            {/* --- VISTA RECUPERAR CLAVE --- */}
            {view === 'recovery' && (
              <div style={{ animation: 'fadeInUp 0.35s cubic-bezier(0.16,1,0.3,1) forwards' }}>
                <button
                  type="button"
                  onClick={() => goTo('login')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#64748B', background: 'none', border: 'none', cursor: 'pointer', marginBottom: 12, padding: 0 }}
                >
                  <ArrowLeft style={{ width: 14, height: 14 }} />
                  Volver a iniciar sesión
                </button>

                <h2 style={{ fontSize: 22, fontWeight: 800, color: C.zinc900, letterSpacing: '-0.02em', margin: '0 0 8px 0' }}>
                  Recupera tu acceso
                </h2>
                <p style={{ fontSize: 12.5, color: '#64748B', lineHeight: 1.5, margin: '0 0 14px' }}>
                  Escribe el correo de tu cuenta. Te enviaremos un enlace de un solo uso para restablecer la clave.
                </p>

                {error && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '1px solid #FECACA', color: '#B91C1C', fontSize: 12.5, marginBottom: 12 }}>
                    <AlertCircle style={{ width: 15, height: 15, flexShrink: 0 }} />
                    <span>{error}</span>
                  </div>
                )}
                {successMessage && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10, background: '#ECFDF5', border: '1px solid #A7F3D0', color: '#047857', fontSize: 12.5, marginBottom: 12 }}>
                    <CheckCircle2 style={{ width: 15, height: 15, flexShrink: 0 }} />
                    <span>{successMessage}</span>
                  </div>
                )}

                {recoveryChecking ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#475569', padding: '10px 0' }}>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Validando el enlace de recuperación…</span>
                  </div>
                ) : (
                  <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <label style={labelStyle} htmlFor="recovery-email">Correo electrónico</label>
                      <div style={{ position: 'relative' }}>
                        <Mail style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                        <input
                          id="recovery-email"
                          type="email"
                          required
                          autoComplete="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="admin@tunegocio.com"
                          style={{ ...inputStyle, paddingLeft: 38 }}
                        />
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={loading}
                      style={{ width: '100%', padding: '12px 20px', borderRadius: 11, background: C.zinc900, color: '#FFFFFF', fontWeight: 700, fontSize: 14, border: 'none', cursor: loading ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, boxShadow: '0 8px 24px -8px rgba(15,23,42,0.16)', opacity: loading ? 0.7 : 1, transition: 'all 0.2s', marginTop: 2 }}
                    >
                      {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>Enviar enlace</span>
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* --- VISTA NUEVA CLAVE (enlace de recuperación) --- */}
            {view === 'reset' && (
              <div style={{ animation: 'fadeInUp 0.35s cubic-bezier(0.16,1,0.3,1) forwards' }}>
                <button
                  type="button"
                  onClick={() => goTo('login')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#64748B', background: 'none', border: 'none', cursor: 'pointer', marginBottom: 12, padding: 0 }}
                >
                  <ArrowLeft style={{ width: 14, height: 14 }} />
                  Volver a iniciar sesión
                </button>

                <h2 style={{ fontSize: 22, fontWeight: 800, color: C.zinc900, letterSpacing: '-0.02em', margin: '0 0 8px 0' }}>
                  Nueva contraseña
                </h2>
                <p style={{ fontSize: 12.5, color: '#64748B', lineHeight: 1.5, margin: '0 0 14px' }}>
                  {recoveryEmail ? `Cuenta: ${recoveryEmail}. ` : ''}
                  Mínimo 8 caracteres, con letras y números.
                </p>

                {error && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '1px solid #FECACA', color: '#B91C1C', fontSize: 12.5, marginBottom: 12 }}>
                    <AlertCircle style={{ width: 15, height: 15, flexShrink: 0 }} />
                    <span>{error}</span>
                  </div>
                )}

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div>
                    <label style={labelStyle} htmlFor="reset-pass">Nueva contraseña</label>
                    <div style={{ position: 'relative' }}>
                      <Lock style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                      <input
                        id="reset-pass"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Mínimo 8 caracteres"
                        style={{ ...inputStyle, paddingLeft: 38, paddingRight: 38 }}
                      />
                      <button type="button" onClick={() => setShowPassword(!showPassword)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#64748B', padding: 4 }} title={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}>
                        {showPassword ? <EyeOff style={{ width: 15, height: 15 }} /> : <Eye style={{ width: 15, height: 15 }} />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="reset-confirm">Confirmar contraseña</label>
                    <div style={{ position: 'relative' }}>
                      <Lock style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                      <input
                        id="reset-confirm"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Repite tu clave"
                        style={{ ...inputStyle, paddingLeft: 38 }}
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    style={{ width: '100%', padding: '12px 20px', borderRadius: 11, background: C.zinc900, color: '#FFFFFF', fontWeight: 700, fontSize: 14, border: 'none', cursor: loading ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, boxShadow: '0 8px 24px -8px rgba(15,23,42,0.16)', opacity: loading ? 0.7 : 1, transition: 'all 0.2s', marginTop: 2 }}
                  >
                    {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Guardar nueva clave</span>
                  </button>
                </form>
              </div>
            )}

            {/* --- VISTA REGISTRO --- */}
            {view === 'register' && (
              <div style={{ animation: 'fadeInUp 0.35s cubic-bezier(0.16,1,0.3,1) forwards' }}>
                <button
                  type="button"
                  onClick={() => goTo('welcome')}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: '#64748B', background: 'none', border: 'none', cursor: 'pointer', marginBottom: 10, padding: 0 }}
                >
                  <ArrowLeft style={{ width: 14, height: 14 }} />
                  Volver al inicio
                </button>

                <h2 style={{ fontSize: 21, fontWeight: 800, color: C.zinc900, letterSpacing: '-0.02em', margin: '0 0 12px 0' }}>
                  Crea tu cuenta en Frenyer
                </h2>

                {error && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderRadius: 10, background: '#FEF2F2', border: '1px solid #FECACA', color: '#B91C1C', fontSize: 12.5, marginBottom: 10 }}>
                    <AlertCircle style={{ width: 15, height: 15, flexShrink: 0 }} />
                    <span>{error}</span>
                  </div>
                )}

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                  <div>
                    <label style={labelStyle} htmlFor="reg-name">Nombre Completo</label>
                    <div style={{ position: 'relative' }}>
                      <User style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                      <input
                        id="reg-name"
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Ej. Juan Pérez"
                        style={{ ...inputStyle, padding: '9px 14px 9px 38px' }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="reg-email">Correo electrónico</label>
                    <div style={{ position: 'relative' }}>
                      <Mail style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                      <input
                        id="reg-email"
                        type="email"
                        required
                        autoComplete="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="contacto@tunegocio.com"
                        style={{ ...inputStyle, padding: '9px 14px 9px 38px' }}
                      />
                    </div>
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="reg-pass">Contraseña</label>
                    <div style={{ position: 'relative' }}>
                      <Lock style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                      <input
                        id="reg-pass"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Mínimo 6 caracteres"
                        style={{ ...inputStyle, padding: '9px 38px' }}
                      />
                      <button type="button" onClick={() => setShowPassword(!showPassword)} style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#64748B', padding: 4 }} title={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}>
                        {showPassword ? <EyeOff style={{ width: 15, height: 15 }} /> : <Eye style={{ width: 15, height: 15 }} />}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label style={labelStyle} htmlFor="reg-confirm">Confirmar Contraseña</label>
                    <div style={{ position: 'relative' }}>
                      <Lock style={{ position: 'absolute', left: 13, top: '50%', transform: 'translateY(-50%)', width: 15, height: 15, color: '#94A3B8' }} />
                      <input
                        id="reg-confirm"
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder="Repite tu contraseña"
                        style={{ ...inputStyle, padding: '9px 14px 9px 38px' }}
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    style={{ width: '100%', padding: '11px 20px', borderRadius: 11, background: C.zinc900, color: '#FFFFFF', fontWeight: 700, fontSize: 13.5, border: 'none', cursor: loading ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, boxShadow: '0 8px 24px -8px rgba(15,23,42,0.16)', opacity: loading ? 0.7 : 1, transition: 'all 0.2s', marginTop: 4 }}
                  >
                    {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Crear mi espacio de trabajo</span>
                    {!loading && <ArrowLeft style={{ width: 15, height: 15, color: C.gold, transform: 'rotate(180deg)' }} />}
                  </button>
                </form>

                <p style={{ marginTop: 12, marginBottom: 0, textAlign: 'center', fontSize: 12, color: '#64748B' }}>
                  ¿Ya tienes una cuenta?{' '}
                  <button type="button" onClick={() => goTo('login')} style={{ fontWeight: 700, color: C.zinc900, background: 'none', border: 'none', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}>
                    Inicia sesión
                  </button>
                </p>
              </div>
            )}
          </div>

          {/* Pie de página */}
          <footer style={{ paddingTop: 12, borderTop: '1px solid #F1F5F9', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 11, color: '#94A3B8' }}>
            <span>© 2026 Frenyer ERP & POS. Todos los derechos reservados.</span>
          </footer>
        </div>
      </main>

      <style>{`
        @keyframes fadeInUp {
          from { opacity: 0; transform: translateY(8px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.5; }
        }
        @media (min-width: 1024px) {
          .auth-page-v2 { height: 100vh !important; min-height: 620px !important; overflow-y: auto !important; }
          .auth-hero-col { width: 56% !important; height: 100% !important; overflow-y: auto !important; border-right: 1px solid #F1F5F9; border-bottom: none !important; }
          .auth-hero-col::-webkit-scrollbar { width: 6px; }
          .auth-hero-col::-webkit-scrollbar-thumb { background: rgba(24,24,27,0.18); border-radius: 9999px; }
          .auth-right-col { width: 44% !important; height: 100% !important; min-height: 0 !important; }
          .auth-float-card { margin-left: 8px !important; }
        }
        @media (max-width: 1023px) {
          .auth-hero-col { display: none !important; }
          .auth-right-col { width: 100% !important; min-height: 100vh !important; display: flex !important; flex-direction: column !important; justify-content: center !important; align-items: center !important; padding: 20px 16px !important; }
        }
        input:focus {
          background: #FFFFFF !important;
          border-color: #18181B !important;
          box-shadow: 0 0 0 2px rgba(24,24,27,0.1) !important;
        }
        .auth-login-tabs {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 4px;
          margin: 0 0 14px;
          padding: 4px;
          background: #F8FAFC;
          border: 1px solid #E2E8F0;
          border-radius: 12px;
        }
        .auth-login-tab {
          min-width: 0;
          min-height: 40px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          padding: 8px 6px;
          border: 0;
          border-radius: 9px;
          background: transparent;
          color: #64748B;
          font-family: inherit;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
          transition: background 0.2s, color 0.2s;
        }
        .auth-login-tab.is-active {
          background: #18181B;
          color: #FFFFFF;
        }
        .auth-login-tab:focus-visible,
        .auth-link-btn:focus-visible {
          outline: 3px solid #FACC15;
          outline-offset: 2px;
        }
        .auth-link-btn {
          min-height: 36px;
          padding: 6px 2px;
          border: 0;
          border-radius: 4px;
          background: none;
          color: #18181B;
          font-family: inherit;
          font-size: 12.5px;
          font-weight: 700;
          text-decoration: underline;
          cursor: pointer;
        }
        .auth-link-btn:disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }
        button:hover { opacity: 0.92; }
      `}</style>
    </div>
  );
}
