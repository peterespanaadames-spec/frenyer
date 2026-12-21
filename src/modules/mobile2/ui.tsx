/**
 * Piezas de interfaz compartidas por las pantallas de Móvil 2.
 * Todas usan las clases aisladas .m2- y no dependen de Móvil 1.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, X } from 'lucide-react';

export function M2Loading({ label = 'Cargando…' }: { label?: string }) {
  return (
    <div className="m2-loading" role="status">
      <span className="m2-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function M2Empty({
  icon,
  title,
  hint
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
}) {
  return (
    <div className="m2-empty">
      {icon}
      <strong style={{ color: 'var(--m2-ink)', fontSize: 15.5 }}>{title}</strong>
      {hint ? <span>{hint}</span> : null}
    </div>
  );
}

export function M2Error({ message }: { message: string }) {
  return (
    <div className="m2-error" role="alert">
      <span aria-hidden="true">⚠️</span>
      <span>{message}</span>
    </div>
  );
}

export function M2PageHead({
  title,
  onBack,
  actions
}: {
  title: string;
  onBack: () => void;
  actions?: ReactNode;
}) {
  return (
    <div className="m2-page-head">
      <button type="button" className="m2-back" onClick={onBack} aria-label="Volver">
        <ChevronLeft size={22} strokeWidth={2.5} />
      </button>
      <h1 className="m2-page-title">{title}</h1>
      {actions ? <div className="m2-page-head__actions">{actions}</div> : null}
    </div>
  );
}

export function M2Sheet({
  title,
  onClose,
  children
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="m2-sheet-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="m2-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="m2-sheet__head">
          <h2 className="m2-sheet__title">{title}</h2>
          <button type="button" className="m2-sheet__close" onClick={onClose} aria-label="Cerrar">
            <X size={20} strokeWidth={2.5} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function M2Toast({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="m2-toast" role="status">
      {message}
    </div>
  );
}

/** Aviso breve que se borra solo a los pocos segundos. */
export function useToast() {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  const show = (text: string) => {
    setMessage(text);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMessage(null), 2800);
  };

  return { message, show };
}

/** Importe con separador de miles venezolano para bolívares. */
export function formatBs(amount: number): string {
  return `Bs. ${(Number(amount) || 0).toLocaleString('es-VE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

/** Importe en dólares con separador de miles. */
export function formatUsd(amount: number): string {
  return `$ ${(Number(amount) || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

/** Fecha corta legible (por ejemplo «12 dic, 6:15 p. m.»). */
export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('es-VE', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}
