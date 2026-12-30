import { Cloud, CloudOff, LoaderCircle, RefreshCw, TriangleAlert } from 'lucide-react';
import { useOfflineSync } from '../../lib/offline/useOfflineSync';

interface SyncStatusBadgeProps {
  compact?: boolean;
  className?: string;
}

export function SyncStatusBadge({ compact = false, className = '' }: SyncStatusBadgeProps) {
  const sync = useOfflineSync();
  const pending = sync.counts.pending + sync.counts.processing;

  const tone = (() => {
    switch (sync.state) {
      case 'offline':
        return { bg: '#fef3c7', border: '#fcd34d', color: '#92400e', Icon: CloudOff };
      case 'syncing':
        return { bg: '#eef2ff', border: '#c7d2fe', color: '#3730a3', Icon: LoaderCircle };
      case 'pending':
        return { bg: '#fff7ed', border: '#fed7aa', color: '#9a3412', Icon: RefreshCw };
      case 'error':
        return { bg: '#fef2f2', border: '#fecaca', color: '#b91c1c', Icon: TriangleAlert };
      default:
        return { bg: '#ecfdf5', border: '#a7f3d0', color: '#047857', Icon: Cloud };
    }
  })();

  const Icon = tone.Icon;
  const title = sync.lastError
    ? `${sync.label}. ${sync.lastError}`
    : pending > 0
      ? `${sync.label}. Cambios pendientes: ${pending}.`
      : sync.label;

  return (
    <button
      type="button"
      className={className}
      onClick={() => void sync.syncNow()}
      title={title}
      aria-label={`Estado de sincronización: ${sync.label}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: compact ? 6 : 8,
        padding: compact ? '6px 10px' : '6px 12px',
        borderRadius: 9999,
        border: `1px solid ${tone.border}`,
        background: tone.bg,
        color: tone.color,
        fontSize: 12,
        fontWeight: 800,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        minHeight: 34
      }}
    >
      <Icon
        size={14}
        strokeWidth={2.3}
        style={sync.state === 'syncing' ? { animation: 'spin 1s linear infinite' } : undefined}
      />
      <span>{compact && sync.state === 'synced' ? 'OK' : sync.label}</span>
    </button>
  );
}
