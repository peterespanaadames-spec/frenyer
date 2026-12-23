import {
  ArrowLeft,
  CircleAlert,
  CheckCircle2,
  KeyRound,
  Mail,
  ShieldCheck
} from 'lucide-react';
import welcomeImage from '../../../imagensystem/bienvenida-la-ñapa.webp';
import { normalizeOtpCode, type LoginMethod } from '../../lib/auth/otp';
import { MobileLoginTabs } from './MobileLoginTabs';
import './mobileLogin.css';

interface MobileOtpLoginProps {
  email: string;
  onEmailChange: (value: string) => void;
  code: string;
  onCodeChange: (value: string) => void;
  codeSent: boolean;
  codeSentEmail: string | null;
  loginMethod: LoginMethod;
  onLoginMethodChange: (method: LoginMethod) => void;
  loading: boolean;
  error: string | null;
  successMessage?: string | null;
  onSubmit: (event: React.FormEvent) => void;
  onResend: () => void;
  onChangeEmail: () => void;
  onBack: () => void;
  onRegister: () => void;
  onForgotPassword: () => void;
}

/**
 * Login B en el teléfono (La Ñapa): se pide el correo, se envía un código de
 * un solo uso y se entra con él, sin necesidad de recordar la contraseña.
 */
export function MobileOtpLogin({
  email,
  onEmailChange,
  code,
  onCodeChange,
  codeSent,
  codeSentEmail,
  loginMethod,
  onLoginMethodChange,
  loading,
  error,
  successMessage,
  onSubmit,
  onResend,
  onChangeEmail,
  onBack,
  onRegister,
  onForgotPassword
}: MobileOtpLoginProps) {
  return (
    <div className="ml-screen">
      <header className="ml-top">
        <button type="button" className="ml-back" onClick={onBack} aria-label="Volver al inicio">
          <ArrowLeft size={24} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </header>

      <div className="ml-hero">
        <img className="ml-hero__img" src={welcomeImage} alt="" decoding="async" />
      </div>

      <h1 className="ml-title">Bienvenido de nuevo</h1>

      <MobileLoginTabs value={loginMethod} onChange={onLoginMethodChange} />

      {error ? (
        <div className="ml-error" role="alert">
          <CircleAlert size={19} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      {successMessage ? (
        <div className="mr-success" role="status">
          <CheckCircle2 size={18} aria-hidden="true" />
          <span>{successMessage}</span>
        </div>
      ) : null}

      <form className="ml-form" onSubmit={onSubmit}>
        {codeSent ? (
          <>
            <p className="ml-hint" id="ml-otp-hint">
              Escribe el código que enviamos a{' '}
              <strong>{codeSentEmail || email}</strong>. Es de un solo uso y vence automáticamente.
            </p>

            <div className="ml-field">
              <label className="ml-label" htmlFor="ml-otp-code">
                Código de acceso
              </label>
              <div className="ml-input ml-input--code">
                <KeyRound size={20} aria-hidden="true" />
                <input
                  id="ml-otp-code"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={10}
                  required
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(event) => onCodeChange(normalizeOtpCode(event.target.value))}
                  placeholder="000000"
                  aria-describedby="ml-otp-hint"
                />
              </div>
            </div>

            <button type="submit" className="ml-submit" disabled={loading}>
              {loading ? 'Validando…' : 'Entrar con código'}
            </button>

            <div className="ml-otp-actions">
              <button type="button" className="ml-link-btn" onClick={onResend} disabled={loading}>
                Reenviar código
              </button>
              <button type="button" className="ml-link-btn" onClick={onChangeEmail} disabled={loading}>
                Usar otro correo
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="ml-hint">
              Te enviaremos un código de acceso a tu correo. Con ese código entras sin necesitar tu
              contraseña.
            </p>

            <div className="ml-field">
              <label className="ml-label" htmlFor="ml-otp-email">
                Correo electrónico
              </label>
              <div className="ml-input">
                <Mail size={20} aria-hidden="true" />
                <input
                  id="ml-otp-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(event) => onEmailChange(event.target.value)}
                  placeholder="admin@tunegocio.com"
                />
              </div>
            </div>

            <button type="submit" className="ml-submit" disabled={loading}>
              {loading ? 'Enviando…' : 'Enviar código'}
            </button>
          </>
        )}
      </form>

      {!codeSent ? (
        <p className="ml-otp-note">
          <ShieldCheck size={16} aria-hidden="true" />
          <span>No necesitas tu contraseña. El código solo sirve para esta cuenta.</span>
        </p>
      ) : null}

      {!codeSent ? (
        <button type="button" className="ml-forgot ml-forgot--center" onClick={onForgotPassword}>
          ¿Olvidaste tu contraseña?
        </button>
      ) : null}

      <p className="ml-register">
        ¿Aún no tienes cuenta en La Ñapa?{' '}
        <button type="button" onClick={onRegister}>
          Créala gratis aquí
        </button>
      </p>
    </div>
  );
}
