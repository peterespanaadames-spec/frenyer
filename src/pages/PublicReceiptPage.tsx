import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Download, FileWarning, Loader2, ShieldCheck } from 'lucide-react';
import type { ReceiptFormat } from '../lib/receiptPrint';
import {
  getOperationReceiptQrDataUrl,
  operationReceiptLabel,
  operationReceiptPartyLabel,
  printOperationReceipt
} from '../lib/operationReceiptPrint';
import type { OperationReceiptRow } from '../lib/operationReceiptPrint';

const usd = (value: number) => `$${(Number(value) || 0).toFixed(2)}`;
const ves = (value: number) => `Bs. ${(Number(value) || 0).toFixed(2)}`;

function formatDate(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('es-VE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

const cardStyle: CSSProperties = {
  width: '100%',
  maxWidth: 620,
  margin: '0 auto',
  background: 'var(--surface-white, #fff)',
  border: '1px solid var(--border, #e5e7eb)',
  borderRadius: 'var(--radius-lg, 20px)',
  boxShadow: 'var(--shadow-modal, 0 10px 30px rgba(0,0,0,0.12))',
  overflow: 'hidden'
};

const fieldStyle: CSSProperties = {
  minWidth: 0,
  padding: '10px 12px',
  border: '1px solid var(--border, #e5e7eb)',
  borderRadius: 'var(--radius-sm, 10px)',
  background: 'var(--canvas, #f8f9fa)'
};

const labelStyle: CSSProperties = {
  display: 'block',
  fontSize: 10.5,
  fontWeight: 800,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: 'var(--muted, #6b7280)',
  marginBottom: 2
};

const valueStyle: CSSProperties = {
  display: 'block',
  fontSize: 14,
  fontWeight: 700,
  color: 'var(--heading, #111827)',
  overflowWrap: 'anywhere'
};

export function PublicReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const [receipt, setReceipt] = useState<OperationReceiptRow | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [printing, setPrinting] = useState<ReceiptFormat | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!id) {
        setError('El enlace del comprobante no es válido.');
        setLoading(false);
        return;
      }
      try {
        const res = await fetch(`/api/public/receipt/${encodeURIComponent(id)}`);
        const json = await res.json().catch(() => ({}));
        if (!active) return;
        if (!res.ok || !json?.success || !json?.data) {
          setError(json?.error || 'No se encontró el comprobante solicitado.');
          setLoading(false);
          return;
        }
        setReceipt(json.data as OperationReceiptRow);
        setLoading(false);
      } catch {
        if (active) {
          setError('No se pudo consultar el comprobante. Revisa tu conexión.');
          setLoading(false);
        }
      }
    };
    load();
    return () => {
      active = false;
    };
  }, [id]);

  useEffect(() => {
    let active = true;
    if (!receipt) return;
    getOperationReceiptQrDataUrl(receipt, 220)
      .then((dataUrl) => {
        if (active) setQr(dataUrl);
      })
      .catch(() => {
        if (active) setQr(null);
      });
    return () => {
      active = false;
    };
  }, [receipt]);

  const handlePrint = async (format: ReceiptFormat) => {
    if (!receipt) return;
    setPrinting(format);
    try {
      await printOperationReceipt(receipt, format);
    } catch (err: any) {
      setError(err?.message || 'No se pudo abrir la impresión.');
    } finally {
      setPrinting(null);
    }
  };

  const business = receipt?.snapshot?.business || {};
  const partyLabel = operationReceiptPartyLabel(receipt?.party_type);

  return (
    <main
      style={{
        minHeight: '100vh',
        padding: 'clamp(16px, 4vw, 40px)',
        background: 'var(--canvas, #f8f9fa)',
        color: 'var(--text, #1f2937)'
      }}
    >
      <div style={{ maxWidth: 620, margin: '0 auto 14px' }}>
        <Link
          to="/"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            color: 'var(--muted, #6b7280)',
            textDecoration: 'none',
            fontSize: 13,
            fontWeight: 700
          }}
        >
          <ArrowLeft size={16} /> Volver a la tienda
        </Link>
      </div>

      {loading ? (
        <div style={{ ...cardStyle, padding: 32, textAlign: 'center' }}>
          <Loader2 size={22} style={{ margin: '0 auto 8px' }} />
          <p style={{ margin: 0, color: 'var(--muted, #6b7280)' }}>Cargando comprobante⬦</p>
        </div>
      ) : error ? (
        <div style={{ ...cardStyle, padding: 28, textAlign: 'center' }}>
          <FileWarning size={28} style={{ color: 'var(--danger, #dc2626)', margin: '0 auto 8px' }} />
          <h1 style={{ margin: '0 0 6px', fontSize: 20 }}>Comprobante no disponible</h1>
          <p style={{ margin: 0, color: 'var(--muted, #6b7280)', fontSize: 14 }}>{error}</p>
        </div>
      ) : receipt ? (
        <article style={cardStyle}>
          <header
            style={{
              padding: '20px 20px 16px',
              borderBottom: '1px solid var(--border, #e5e7eb)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: 12,
              justifyContent: 'space-between',
              alignItems: 'flex-start'
            }}
          >
            <div style={{ minWidth: 0 }}>
              <span style={{ ...labelStyle, marginBottom: 4 }}>{operationReceiptLabel(receipt)}</span>
              <h1 style={{ margin: 0, fontSize: 'clamp(22px, 5vw, 30px)', letterSpacing: '0.04em' }}>
                N.º {receipt.receipt_number}
              </h1>
              <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--muted, #6b7280)' }}>
                {formatDate(receipt.issued_at)} · {business.name || 'Frenyer'}
              </p>
            </div>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                padding: '6px 10px',
                borderRadius: 999,
                background: 'var(--success-light, #f0fdf4)',
                color: 'var(--success, #15803d)',
                fontSize: 11.5,
                fontWeight: 800,
                textTransform: 'uppercase',
                letterSpacing: '0.04em'
              }}
            >
              <ShieldCheck size={14} /> {receipt.status || 'EMITIDO'}
            </span>
          </header>

          <div style={{ padding: 20 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              <div style={fieldStyle}>
                <span style={labelStyle}>{partyLabel}</span>
                <strong style={valueStyle}>{receipt.party_name || '�'}</strong>
              </div>
              <div style={fieldStyle}>
                <span style={labelStyle}>RIF / C.I.</span>
                <strong style={valueStyle}>{receipt.party_doc || '�'}</strong>
              </div>
              <div style={fieldStyle}>
                <span style={labelStyle}>Documento</span>
                <strong style={valueStyle}>{receipt.doc_number || '�'}</strong>
              </div>
              <div style={fieldStyle}>
                <span style={labelStyle}>Forma de pago</span>
                <strong style={valueStyle}>{receipt.payment_method || '�'}</strong>
              </div>
              <div style={{ ...fieldStyle, gridColumn: '1 / -1' }}>
                <span style={labelStyle}>Concepto</span>
                <strong style={valueStyle}>{receipt.concept || '�'}</strong>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: 10,
                marginTop: 12,
                padding: 14,
                border: '1px solid var(--border, #e5e7eb)',
                borderRadius: 'var(--radius-md, 16px)',
                background: 'var(--canvas, #f8f9fa)'
              }}
            >
              <div>
                <span style={labelStyle}>Monto USD</span>
                <strong style={{ ...valueStyle, fontSize: 18 }}>{usd(receipt.amount_usd)}</strong>
              </div>
              <div>
                <span style={labelStyle}>Monto Bs.</span>
                <strong style={{ ...valueStyle, fontSize: 18 }}>{ves(receipt.amount_ves)}</strong>
              </div>
              <div>
                <span style={labelStyle}>Tasa aplicada</span>
                <strong style={valueStyle}>1 USD = {(Number(receipt.exchange_rate) || 0).toFixed(2)} Bs.</strong>
              </div>
              <div>
                <span style={labelStyle}>Saldo después</span>
                <strong style={valueStyle}>
                  {receipt.balance_after_usd != null ? usd(receipt.balance_after_usd) : '�'}
                </strong>
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 14,
                marginTop: 16,
                paddingTop: 14,
                borderTop: '1px dashed var(--border, #e5e7eb)'
              }}
            >
              {qr ? (
                <img
                  src={qr}
                  alt="Código QR del comprobante"
                  width={86}
                  height={86}
                  style={{ width: 86, height: 86, borderRadius: 8, flex: '0 0 auto' }}
                />
              ) : null}
              <div style={{ minWidth: 0 }}>
                <strong style={{ display: 'block', fontSize: 13, color: 'var(--heading, #111827)' }}>
                  Comprobante digital verificable
                </strong>
                <span style={{ fontSize: 12, color: 'var(--muted, #6b7280)', overflowWrap: 'anywhere' }}>
                  Comparte este enlace con el {partyLabel.toLowerCase()} como soporte de la operación.
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
              <button
                type="button"
                onClick={() => handlePrint('letter')}
                disabled={printing !== null}
                style={{
                  flex: '1 1 160px',
                  minHeight: 42,
                  border: '1px solid var(--brand-500, #2d2e32)',
                  borderRadius: 'var(--button-radius, 10px)',
                  background: 'var(--brand-500, #2d2e32)',
                  color: '#fff',
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6
                }}
              >
                <Download size={16} /> {printing === 'letter' ? 'Abriendo⬦' : 'Imprimir / PDF'}
              </button>
              <button
                type="button"
                onClick={() => handlePrint('80mm')}
                disabled={printing !== null}
                style={{
                  flex: '1 1 130px',
                  minHeight: 42,
                  border: '1px solid var(--border, #e5e7eb)',
                  borderRadius: 'var(--button-radius, 10px)',
                  background: '#fff',
                  color: 'var(--heading, #111827)',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                Ticket 80 mm
              </button>
              <button
                type="button"
                onClick={() => handlePrint('58mm')}
                disabled={printing !== null}
                style={{
                  flex: '1 1 130px',
                  minHeight: 42,
                  border: '1px solid var(--border, #e5e7eb)',
                  borderRadius: 'var(--button-radius, 10px)',
                  background: '#fff',
                  color: 'var(--heading, #111827)',
                  fontWeight: 800,
                  cursor: 'pointer'
                }}
              >
                Ticket 58 mm
              </button>
            </div>

            <p style={{ margin: '14px 0 0', fontSize: 11.5, color: 'var(--muted, #6b7280)', textAlign: 'center' }}>
              Documento de soporte de la operación registrada en el sistema. Conserve este comprobante.
            </p>
          </div>
        </article>
      ) : null}
    </main>
  );
}
