import { ArrowLeft, CircleAlert, Eye, EyeOff, Lock, Mail, User } from 'lucide-react';
import registerImage from '../../../imagensystem/bienvenida-la-ñapa.webp';
import './mobileLogin.css';

interface MobileRegisterProps {
  fullName: string;
  onFullNameChange: (value: string) => void;
  email: string;
  onEmailChange: (value: string) => void;
  password: string;
  onPasswordChange: (value: string) => void;
  confirmPassword: string;
  onConfirmPasswordChange: (value: string) => void;
  showPassword: boolean;
  onTogglePassword: () => void;
  loading: boolean;
  error: string | null;
  successMessage: string | null;
  onSubmit: (event: React.FormEvent) => void;
  onBack: () => void;
  onLogin: () => void;
}

/**
 * Registro en el teléfono: mismo fondo amarillo y la misma ilustración de
 * bienvenida que el inicio de sesión móvil. Solo se usa en pantallas pequeñas.
 */
export function MobileRegister({
  fullName,
  onFullNameChange,
  email,
  onEmailChange,
  password,
  onPasswordChange,
  confirmPassword,
  onConfirmPasswordChange,
  showPassword,
  onTogglePassword,
  loading,
  error,
  successMessage,
  onSubmit,
  onBack,
  onLogin
}: MobileRegisterProps) {
  return (
    <div className="ml-screen">
      <header className="ml-top">
        <button type="button" className="ml-back" onClick={onBack} aria-label="Volver al inicio">
          <ArrowLeft size={24} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </header>

      <div className="ml-hero">
        <img className="ml-hero__img" src={registerImage} alt="" decoding="async" />
      </div>

      <h1 className="ml-title">Crea tu cuenta</h1>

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
          <label className="ml-label" htmlFor="mr-name">
            Nombre completo
          </label>
          <div className="ml-input">
            <User size={20} aria-hidden="true" />
            <input
              id="mr-name"
              type="text"
              required
              autoComplete="name"
              value={fullName}
              onChange={(event) => onFullNameChange(event.target.value)}
              placeholder="Ej. Juan Pérez"
            />
          </div>
        </div>

        <div className="ml-field">
          <label className="ml-label" htmlFor="mr-email">
            Correo electrónico
          </label>
          <div className="ml-input">
            <Mail size={20} aria-hidden="true" />
            <input
              id="mr-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => onEmailChange(event.target.value)}
              placeholder="contacto@tunegocio.com"
            />
          </div>
        </div>

        <div className="ml-field">
          <label className="ml-label" htmlFor="mr-password">
            Contraseña
          </label>
          <div className="ml-input">
            <Lock size={20} aria-hidden="true" />
            <input
              id="mr-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="new-password"
              value={password}
              onChange={(event) => onPasswordChange(event.target.value)}
              placeholder="Mínimo 6 caracteres"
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

        <div className="ml-field">
          <label className="ml-label" htmlFor="mr-confirm">
            Confirmar contraseña
          </label>
          <div className="ml-input">
            <Lock size={20} aria-hidden="true" />
            <input
              id="mr-confirm"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => onConfirmPasswordChange(event.target.value)}
              placeholder="Repite tu contraseña"
            />
          </div>
        </div>

        <button type="submit" className="ml-submit" disabled={loading}>
          {loading ? 'Creando…' : 'Crear cuenta'}
        </button>
      </form>

      <p className="ml-register">
        ¿Ya tienes cuenta?{' '}
        <button type="button" onClick={onLogin}>
          Inicia sesión
        </button>
      </p>
    </div>
  );
}
