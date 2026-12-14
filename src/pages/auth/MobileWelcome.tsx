import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import './mobileWelcome.css';

interface MobileWelcomeProps {
  onStart: () => void;
  onLogin: () => void;
}

/**
 * Marca de La Ñapa mientras no exista la ilustración.
 * En cuanto `public/imagensystem/la-napa-login.png` esté disponible, se muestra la imagen.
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
            src="/imagensystem/la-napa-login.png"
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

      <div className="mw-actions">
        <button type="button" className="mw-btn mw-btn--dark" onClick={onStart}>
          <span>Empezar ahora</span>
          <ArrowRight size={20} strokeWidth={2.5} aria-hidden="true" />
        </button>
        <button type="button" className="mw-btn mw-btn--light" onClick={onLogin}>
          Ya tengo una cuenta
        </button>
      </div>
    </div>
  );
}
