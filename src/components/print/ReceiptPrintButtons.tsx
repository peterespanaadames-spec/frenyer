import { useState } from 'react';
import { Printer } from 'lucide-react';
import { Button } from '../ui/Button';
import { printReceipt, type ReceiptData, type ReceiptFormat } from '../../lib/receiptPrint';

const FORMATS: Array<{ id: ReceiptFormat; label: string }> = [
  { id: 'letter', label: 'Carta' },
  { id: '80mm', label: '80 mm' },
  { id: '58mm', label: '58 mm' }
];

/**
 * Tres opciones de impresión del mismo comprobante: carta, 80 mm y 58 mm.
 * Cada formato abre su propia ventana con el ancho de papel correcto.
 */
export function ReceiptPrintButtons({
  data,
  variant = 'secondary'
}: {
  data: ReceiptData;
  variant?: 'primary' | 'secondary' | 'accent' | 'yellow';
}) {
  const [printing, setPrinting] = useState<ReceiptFormat | null>(null);

  const handlePrint = async (format: ReceiptFormat) => {
    setPrinting(format);
    try {
      await printReceipt(data, format);
    } catch (error: any) {
      window.alert(error?.message || 'No se pudo abrir la impresión del comprobante.');
    } finally {
      setPrinting(null);
    }
  };

  return (
    <div className="receipt-print-buttons">
      {FORMATS.map(format => (
        <Button
          key={format.id}
          variant={variant}
          type="button"
          title={`Imprimir pedido (${format.label})`}
          aria-label={`Imprimir pedido (${format.label})`}
          disabled={printing !== null}
          onClick={() => handlePrint(format.id)}
          style={{ fontSize: 12, padding: '6px 10px', display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 32 }}
        >
          <Printer size={14} />
          {printing === format.id ? 'Generando…' : format.label}
        </Button>
      ))}
    </div>
  );
}
