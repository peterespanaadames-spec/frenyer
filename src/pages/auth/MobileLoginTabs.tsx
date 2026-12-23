import { KeyRound, Lock } from 'lucide-react';
import type { LoginMethod } from '../../lib/auth/otp';
import './mobileLogin.css';

interface MobileLoginTabsProps {
  value: LoginMethod;
  onChange: (method: LoginMethod) => void;
}

/**
 * Selector de método de acceso en el teléfono:
 * Login A (contraseña) y Login B (código enviado al correo).
 */
export function MobileLoginTabs({ value, onChange }: MobileLoginTabsProps) {
  return (
    <div className="ml-tabs" role="group" aria-label="Forma de inicio de sesión">
      <button
        type="button"
        className={`ml-tab${value === 'password' ? ' is-active' : ''}`}
        aria-pressed={value === 'password'}
        onClick={() => onChange('password')}
      >
        <Lock size={16} aria-hidden="true" />
        <span>Contraseña</span>
      </button>
      <button
        type="button"
        className={`ml-tab${value === 'code' ? ' is-active' : ''}`}
        aria-pressed={value === 'code'}
        onClick={() => onChange('code')}
      >
        <KeyRound size={16} aria-hidden="true" />
        <span>Código al correo</span>
      </button>
    </div>
  );
}
