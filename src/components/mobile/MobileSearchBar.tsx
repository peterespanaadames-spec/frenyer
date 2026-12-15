import { Camera, Search, X } from 'lucide-react';

export function MobileSearchBar({
  value,
  onChange,
  placeholder = 'Buscar…',
  onClear,
  onScan
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  onClear?: () => void;
  /** Muestra el botón de cámara para leer un código de barras. */
  onScan?: () => void;
}) {
  return (
    <div className="mobile-searchbar">
      <Search size={14} />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      {onScan && (
        <button type="button" onClick={onScan} aria-label="Escanear código" title="Escanear código">
          <Camera size={13} />
        </button>
      )}
      {value && (
        <button type="button" onClick={() => { onChange(''); onClear?.(); }} aria-label="Limpiar">
          <X size={13} />
        </button>
      )}
    </div>
  );
}
