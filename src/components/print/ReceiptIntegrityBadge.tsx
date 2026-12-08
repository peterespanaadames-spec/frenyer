import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { getReceiptQrDataUrl, getSaleVerificationUrl } from '../../lib/receiptPrint';

/**
 * Vista previa del sello de integridad: QR de verificación + hash corto.
 * Solo se muestra cuando la venta ya tiene ID en la base de datos.
 */
export function ReceiptIntegrityBadge({
  saleId,
  integrityHash,
  chainSeq,
  qrSize = 88
}: {
  saleId?: string;
  integrityHash?: string;
  chainSeq?: number | null;
  qrSize?: number;
}) {
  const [qrSrc, setQrSrc] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!saleId) {
      setQrSrc(null);
      return;
    }
    getReceiptQrDataUrl({ saleId }, 240)
      .then(url => { if (active) setQrSrc(url); })
      .catch(() => { if (active) setQrSrc(null); });
    return () => { active = false; };
  }, [saleId]);

  if (!saleId) return null;

  const url = getSaleVerificationUrl(saleId);

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        border: '1px dashed #94a3b8',
        borderRadius: 8,
        padding: '8px 10px',
        background: '#f8fafc'
      }}
    >
      {qrSrc ? (
        <img src={qrSrc} width={qrSize} height={qrSize} alt="QR de verificación del comprobante" style={{ flex: '0 0 auto' }} />
      ) : null}
      <div style={{ minWidth: 0, fontSize: 10.5, lineHeight: 1.45, color: '#475569' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 800, color: '#0f172a', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
          <ShieldCheck size={13} /> Comprobante verificable
        </div>
        <div>Escanee el QR para validar el sello digital y el encadenamiento.</div>
        {chainSeq ? <div>Registro encadenado N.º {chainSeq}</div> : null}
        {integrityHash ? (
          <div style={{ wordBreak: 'break-all', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
            Sello: {integrityHash.slice(0, 24)}…
          </div>
        ) : null}
        <div style={{ wordBreak: 'break-all' }}>{url}</div>
      </div>
    </div>
  );
}
