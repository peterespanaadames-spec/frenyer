import { ArrowLeft, CircleAlert, Eye, EyeOff, Lock, Mail } from 'lucide-react';
import welcomeImage from '../../../imagensystem/bienvenida-la-ñapa.webp';
import type { LoginMethod } from '../../lib/auth/otp';
import { MobileLoginTabs } from './MobileLoginTabs';
import './mobileLogin.css';

interface MobileLoginProps {
  email: string;
  onEmailChange: (value: string) => void;
  password: string;
  onPasswordChange: (value: string) => void;
  showPassword: boolean;
  onTogglePassword: () => void;
  loginMethod: LoginMethod;
  onLoginMethodChange: (method: LoginMethod) => void;
  loading: boolean;
  error: string | null;
  successMessage?: string | null;
  onSubmit: (event: React.FormEvent) => void;
  onBack: () => void;
  onRegister: () => void;
  onForgotPassword: () => void;
}

/**
 * Inicio de sesión en el teléfono (hasta 767 px): fondo amarillo, letras
 * grandes y botón de volver. No se usa en escritorio.
 */
export function MobileLogin({
  email,
  onEmailChange,
  password,
  onPasswordChange,
  showPassword,
  onTogglePassword,
  loginMethod,
  onLoginMethodChange,
  loading,
  error,
  successMessage,
  onSubmit,
  onBack,
  onRegister,
  onForgotPassword
}: MobileLoginProps) {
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
          {successMessage}
        </div>
      ) : null}

      <form className="ml-form" onSubmit={onSubmit}>
        <div className="ml-field">
          <label className="ml-label" htmlFor="ml-email">
            Correo electrónico
          </label>
          <div className="ml-input">
            <Mail size={20} aria-hidden="true" />
            <input
              id="ml-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => onEmailChange(event.target.value)}
              placeholder="admin@tunegocio.com"
            />
          </div>
        </div>

        <div className="ml-field">
          <label className="ml-label" htmlFor="ml-password">
            Contraseña
          </label>
          <div className="ml-input">
            <Lock size={20} aria-hidden="true" />
            <input
              id="ml-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              value={password}
              onChange={(event) => onPasswordChange(event.target.value)}
              placeholder="••••••••"
            />
            <button
              type="button"
              className="ml-eye"
              onClick={onTogglePassword}
              aria-label={showPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
            >
              {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
            </button>
          </div>
        </div>

        <button type="button" className="ml-forgot" onClick={onForgotPassword}>
          ¿Olvidaste tu contraseña?
        </button>

        <button type="submit" className="ml-submit" disabled={loading}>
          {loading ? 'Entrando…' : 'Iniciar Sesión'}
        </button>
      </form>

      <p className="ml-register">
        ¿Aún no tienes cuenta en La Ñapa?{' '}
        <button type="button" onClick={onRegister}>
          Créala gratis aquí
        </button>
      </p>
    </div>
  );
}
