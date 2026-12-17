import { useEffect, useState } from 'react';
import { ExternalLink, Link2, Mail, MessageCircle, Printer, X } from 'lucide-react';
import type { ReceiptFormat } from '../../lib/receiptPrint';
import {
  buildOperationReceiptShareText,
  getOperationReceiptPublicUrl,
  getOperationReceiptSharePhone,
  operationReceiptLabel,
  operationReceiptPartyLabel,
  printOperationReceipt
} from '../../lib/operationReceiptPrint';
import type { OperationReceiptRow } from '../../lib/operationReceiptPrint';
import './OperationReceiptModal.css';

interface OperationReceiptModalProps {
  receipt: OperationReceiptRow | null;
  warning?: string | null;
  onClose: () => void;
}

const moneyUsd = (value: number): string => `$${(Number(value) || 0).toFixed(2)}`;
const moneyVes = (value: number): string => `Bs. ${(Number(value) || 0).toFixed(2)}`;

function formatIssuedAt(value?: string | null): string {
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

export function OperationReceiptModal({ receipt, warning, onClose }: OperationReceiptModalProps) {
  const [printing, setPrinting] = useState<ReceiptFormat | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!receipt) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [receipt, onClose]);

  useEffect(() => {
    setFeedback(null);
    setCopied(false);
    setPrinting(null);
  }, [receipt?.id, receipt?.issued_at]);

  if (!receipt) return null;

  const businessName = receipt.snapshot?.business?.name || 'Frenyer';
  const publicUrl = getOperationReceiptPublicUrl(receipt.id);
  const partyLabel = operationReceiptPartyLabel(receipt.party_type);
  const contactEmail = String(receipt.snapshot?.party?.email || '').trim();
  const contactPhone = getOperationReceiptSharePhone(receipt);
  const mailSubject = `${operationReceiptLabel(receipt)} N.º ${receipt.receipt_number || ''}`.trim();
  const mailBody = [buildOperationReceiptShareText(receipt), publicUrl].filter(Boolean).join('\n\n');
  const mailtoHref = `mailto:${contactEmail}?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(mailBody)}`;

  const handlePrint = async (format: ReceiptFormat) => {
    setFeedback(null);
    setPrinting(format);
    try {
      await printOperationReceipt(receipt, format);
    } catch (err: any) {
      setFeedback(err?.message || 'No se pudo abrir la impresión del comprobante.');
    } finally {
      setPrinting(null);
    }
  };

  const handleCopyLink = async () => {
    setFeedback(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(publicUrl);
      } else {
        const area = document.createElement('textarea');
        area.value = publicUrl;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        document.body.removeChild(area);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setFeedback('No se pudo copiar el enlace. Puedes abrirlo y compartirlo desde el navegador.');
    }
  };

  const handleWhatsApp = () => {
    const phone = getOperationReceiptSharePhone(receipt);
    const text = encodeURIComponent(buildOperationReceiptShareText(receipt));
    window.open(phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`, '_blank');
  };

  return (
    <div
      className="op-receipt-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="op-receipt-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="op-receipt-modal">
        <header className="op-receipt-head">
          <div>
            <span className="op-receipt-kicker">{operationReceiptLabel(receipt)}</span>
            <h2 className="op-receipt-title" id="op-receipt-title">N.º {receipt.receipt_number}</h2>
            <p className="op-receipt-subtitle">
              {formatIssuedAt(receipt.issued_at)} · {businessName}
            </p>
          </div>
          <button type="button" className="op-receipt-close" aria-label="Cerrar comprobante" onClick={onClose}>
            <X size={18} />
          </button>
        </header>

        {warning ? <div className="op-receipt-warning">{warning}</div> : null}

        <div className="op-receipt-body">
          <div className="op-receipt-grid">
            <div className="op-receipt-field">
              <span>{partyLabel}</span>
              <strong>{receipt.party_name || '—'}</strong>
            </div>
            <div className="op-receipt-field">
              <span>RIF / C.I.</span>
              <strong>{receipt.party_doc || '—'}</strong>
            </div>
            <div className="op-receipt-field">
              <span>Documento</span>
              <strong>{receipt.doc_number || '—'}</strong>
            </div>
            <div className="op-receipt-field">
              <span>Forma de pago</span>
              <strong>{receipt.payment_method || '—'}</strong>
            </div>
            <div className="op-receipt-field op-receipt-field--wide">
              <span>Concepto</span>
              <strong>{receipt.concept || '—'}</strong>
            </div>
            <div className="op-receipt-field">
              <span>Referencia</span>
              <strong>{receipt.reference || '—'}</strong>
            </div>
            <div className="op-receipt-field">
              <span>Emitido por</span>
              <strong>{receipt.issued_by || 'Sistema'}</strong>
            </div>
          </div>

          <div className="op-receipt-amounts">
            <div className="op-receipt-amount">
              <span>Monto USD</span>
              <strong>{moneyUsd(receipt.amount_usd)}</strong>
            </div>
            <div className="op-receipt-amount">
              <span>Monto Bs.</span>
              <strong>{moneyVes(receipt.amount_ves)}</strong>
            </div>
            <div className="op-receipt-amount">
              <span>Tasa aplicada</span>
              <strong>1 USD = {(Number(receipt.exchange_rate) || 0).toFixed(2)} Bs.</strong>
            </div>
            <div className="op-receipt-amount">
              <span>Saldo después</span>
              <strong>{receipt.balance_after_usd != null ? moneyUsd(receipt.balance_after_usd) : '—'}</strong>
            </div>
          </div>

          <p className="op-receipt-footnote">
            Guarda o imprime este comprobante: respalda la operación registrada y puede compartirse
            con el {partyLabel.toLowerCase()} mediante el enlace digital.
          </p>

          {feedback ? <p className="op-receipt-feedback">{feedback}</p> : null}
        </div>

        <div className="op-receipt-actions">
          {contactEmail || contactPhone ? (
            <p className="op-receipt-contacts">
              {contactEmail ? `Correo: ${contactEmail}` : ''}
              {contactEmail && contactPhone ? ' · ' : ''}
              {contactPhone ? `WhatsApp: ${contactPhone}` : ''}
            </p>
          ) : null}
          <button
            type="button"
            className="op-receipt-btn op-receipt-btn--primary"
            onClick={() => handlePrint('letter')}
            disabled={printing !== null}
          >
            <Printer size={15} /> {printing === 'letter' ? 'Abriendo…' : 'Carta'}
          </button>
          <button
            type="button"
            className="op-receipt-btn"
            onClick={() => handlePrint('80mm')}
            disabled={printing !== null}
          >
            <Printer size={15} /> 80 mm
          </button>
          <button
            type="button"
            className="op-receipt-btn"
            onClick={() => handlePrint('58mm')}
            disabled={printing !== null}
          >
            <Printer size={15} /> 58 mm
          </button>
          <a
            className="op-receipt-btn op-receipt-btn--accent"
            href={mailtoHref}
            title={contactEmail || 'Elegir destinatario'}
          >
            <Mail size={15} /> Correo
          </a>
          <button
            type="button"
            className="op-receipt-btn op-receipt-btn--accent"
            onClick={handleWhatsApp}
            title={contactPhone ? `WhatsApp ${contactPhone}` : 'Elegir contacto'}
          >
            <MessageCircle size={15} /> WhatsApp
          </button>
          {publicUrl ? (
            <button type="button" className="op-receipt-btn op-receipt-btn--ghost" onClick={handleCopyLink}>
              <Link2 size={15} /> {copied ? 'Copiado' : 'Copiar enlace'}
            </button>
          ) : null}
          {publicUrl ? (
            <button
              type="button"
              className="op-receipt-btn op-receipt-btn--ghost op-receipt-btn--wide"
              onClick={() => window.open(publicUrl, '_blank', 'noopener,noreferrer')}
            >
              <ExternalLink size={15} /> Abrir versión digital
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
