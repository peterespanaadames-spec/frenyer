import { ArrowLeft, CircleAlert, CheckCircle2, Eye, EyeOff, Lock, Mail } from 'lucide-react';
import './mobileLogin.css';

interface MobileRecoveryProps {
  mode: 'request' | 'reset';
  verifying?: boolean;
  email: string;
  onEmailChange?: (value: string) => void;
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
}

/**
 * Recuperación de clave en el teléfono con el estilo de La Ñapa:
 * primero se pide el correo y luego se fija la nueva contraseña.
 */
export function MobileRecovery({
  mode,
  verifying = false,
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
  onBack
}: MobileRecoveryProps) {
  const isReset = mode === 'reset';

  return (
    <div className="ml-screen">
      <header className="ml-top">
        <button type="button" className="ml-back" onClick={onBack} aria-label="Volver al inicio de sesión">
          <ArrowLeft size={24} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </header>

      <h1 className="ml-title">{isReset ? 'Nueva contraseña' : 'Recupera tu acceso'}</h1>
      <p className="ml-hint">
        {isReset
          ? `Elige una clave nueva para ${email || 'tu cuenta'}. Mínimo 8 caracteres, con letras y números.`
          : 'Escribe el correo de tu cuenta y te enviaremos un enlace para restablecer la clave.'}
      </p>

      {error ? (
        <div className="ml-error" role="alert">
          <CircleAlert size={19} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      {successMessage ? (
        <div className="mr-success" role="status">
          <CheckCircle2 size={19} aria-hidden="true" style={{ verticalAlign: 'middle', marginRight: 6 }} />
          {successMessage}
        </div>
      ) : null}

      <form className="ml-form" onSubmit={onSubmit}>
        {verifying ? (
          <p className="ml-hint">Validando el enlace de recuperación…</p>
        ) : isReset ? (
          <>
            <div className="ml-field">
              <label className="ml-label" htmlFor="ml-recovery-pass">
                Nueva contraseña
              </label>
              <div className="ml-input">
                <Lock size={20} aria-hidden="true" />
                <input
                  id="ml-recovery-pass"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => onPasswordChange(event.target.value)}
                  placeholder="Mínimo 8 caracteres"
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
              <label className="ml-label" htmlFor="ml-recovery-confirm">
                Confirmar contraseña
              </label>
              <div className="ml-input">
                <Lock size={20} aria-hidden="true" />
                <input
                  id="ml-recovery-confirm"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => onConfirmPasswordChange(event.target.value)}
                  placeholder="Repite tu clave"
                />
              </div>
            </div>
          </>
        ) : (
          <div className="ml-field">
            <label className="ml-label" htmlFor="ml-recovery-email">
              Correo electrónico
            </label>
            <div className="ml-input">
              <Mail size={20} aria-hidden="true" />
              <input
                id="ml-recovery-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(event) => onEmailChange?.(event.target.value)}
                placeholder="admin@tunegocio.com"
              />
            </div>
          </div>
        )}

        {!verifying && (
          <button type="submit" className="ml-submit" disabled={loading}>
            {loading ? 'Enviando…' : isReset ? 'Guardar nueva clave' : 'Enviar enlace'}
          </button>
        )}
      </form>

      <p className="ml-register">
        <button type="button" onClick={onBack}>
          Volver a iniciar sesión
        </button>
      </p>
    </div>
  );
}
