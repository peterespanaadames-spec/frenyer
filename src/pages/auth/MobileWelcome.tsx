import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import heroImage from '../../../imagensystem/entrada-1-2.webp';
import './mobileWelcome.css';

interface MobileWelcomeProps {
  onStart: () => void;
  onLogin: () => void;
}

/**
 * Marca de La Ñapa si la ilustración no llega a cargar.
 */
function NapaMark() {
  return (
    <svg className="mw-mark" viewBox="0 0 220 180" role="img" aria-label="La Ñapa">
      <text
        x="30"
        y="154"
        fontFamily="'Plus Jakarta Sans', system-ui, sans-serif"
        fontWeight="800"
        fontSize="172"
        letterSpacing="-0.06em"
        fill="#141414"
      >
        N
      </text>
      <path
        d="M58 132 C 100 126, 132 100, 168 52"
        fill="none"
        stroke="#141414"
        strokeWidth="26"
        strokeLinecap="round"
      />
      <path
        d="M58 132 C 100 126, 132 100, 168 52"
        fill="none"
        stroke="#f2ef3f"
        strokeWidth="14"
        strokeLinecap="round"
      />
      <path d="M146 44 L 188 32 L 177 74 Z" fill="#141414" />
      <path d="M153 46 L 181 38 L 173 66 Z" fill="#f2ef3f" />
    </svg>
  );
}

/**
 * Bienvenida del login en el teléfono (hasta 767 px).
 * Reemplaza solo esa vista en pantallas pequeñas; el login de escritorio
 * conserva su diseño actual.
 */
export function MobileWelcome({ onStart, onLogin }: MobileWelcomeProps) {
  const [heroState, setHeroState] = useState<'loading' | 'ready' | 'failed'>('loading');

  return (
    <div className="mw-screen">
      <div className="mw-hero">
        {heroState === 'failed' ? (
          <NapaMark />
        ) : (
          <img
            className="mw-hero__image"
            src={heroImage}
            alt="Mascota de La Ñapa"
            fetchPriority="high"
            decoding="async"
            onLoad={() => setHeroState('ready')}
            onError={() => setHeroState('failed')}
          />
        )}
      </div>

      {/* La ilustración ya trae el rótulo; si falta, se escribe aquí. */}
      {heroState === 'failed' ? <h1 className="mw-wordmark">LA ÑAPA</h1> : null}

      <div className="mw-welcome">
        <h1 className="mw-welcome__title">Bienvenido</h1>
        <p className="mw-welcome__text">Entra o crea tu cuenta para continuar.</p>
      </div>

      <div className="mw-actions">
        <button type="button" className="mw-btn mw-btn--dark" onClick={onLogin}>
          <span className="mw-btn__label">
            Empezar ahora
            <small className="mw-btn__tag">Login</small>
          </span>
          <ArrowRight size={20} strokeWidth={2.5} aria-hidden="true" />
        </button>
        <button type="button" className="mw-btn mw-btn--light" onClick={onStart}>
          <span className="mw-btn__label">
            Empezar ahora
            <small className="mw-btn__tag">Crear una cuenta</small>
          </span>
        </button>
      </div>
    </div>
  );
}
