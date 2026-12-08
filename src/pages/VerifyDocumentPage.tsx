import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, FileText, ShieldCheck, ShieldX } from 'lucide-react';

interface VerifiedItem {
  sku?: string;
  name: string;
  quantity: number;
  unitPriceUsd: number;
  totalUsd: number;
  totalVes: number;
}

interface VerifiedDocument {
  id: string;
  docType: string;
  docNumber: string;
  date: string;
  status: string;
  clientName?: string;
  clientDoc?: string;
  items?: VerifiedItem[];
  subtotalUsd?: number;
  discountPercent?: number;
  discountUsd?: number;
  taxUsd?: number;
  igtfUsd?: number;
  surchargeUsd?: number;
  surchargeReason?: string;
  totalUsd: number;
  totalVes: number;
  rate: number;
  hash: string;
  seq: number | null;
}

interface VerificationResponse {
  valid: boolean;
  selfValid?: boolean;
  chainValid?: boolean;
  reason?: string;
  document?: VerifiedDocument;
}

const REASON_LABELS: Record<string, string> = {
  OK: 'El comprobante es auténtico y su registro está encadenado.',
  SIN_SELLO: 'Este comprobante se emitió antes de activar el sello de integridad.',
  SELLO_NO_COINCIDE: 'Los datos del comprobante no coinciden con su sello digital.',
  CADENA_ROTA: 'El comprobante no coincide con el registro anterior de la cadena.',
  NO_ENCONTRADO: 'No existe un comprobante con ese identificador.',
  ID_INVALIDO: 'El enlace de verificación no es válido.',
  BASE_NO_DISPONIBLE: 'El servicio de verificación no está disponible en este momento.',
  ERROR_INTERNO: 'Ocurrió un error al verificar el comprobante.'
};

const usd = (value: number) => `$${(Number(value) || 0).toFixed(2)}`;
const ves = (value: number) => `Bs. ${(Number(value) || 0).toFixed(2)}`;
const qty = (value: number) =>
  (Number(value) || 0).toLocaleString('es-VE', { maximumFractionDigits: 3 });
const percent = (value: number) =>
  `${(Number(value) || 0).toFixed(2).replace(/\.?0+$/, '')}%`;

export function VerifyDocumentPage() {
  const { id = '' } = useParams();
  const [state, setState] = useState<'loading' | 'done' | 'error'>('loading');
  const [result, setResult] = useState<VerificationResponse | null>(null);
  const [networkError, setNetworkError] = useState('');

  useEffect(() => {
    let active = true;
    if (!id) {
      setState('error');
      setNetworkError('El enlace no incluye un comprobante.');
      return;
    }

    fetch(`/api/verify/sale/${encodeURIComponent(id)}`)
      .then(async response => {
        const json = await response.json().catch(() => null);
        if (!active) return;
        if (json && typeof json.valid === 'boolean') {
          setResult(json as VerificationResponse);
          setState('done');
          return;
        }
        setState('error');
        setNetworkError('No se pudo leer la respuesta del servicio de verificación.');
      })
      .catch(() => {
        if (!active) return;
        setState('error');
        setNetworkError('No hay conexión con el servicio de verificación.');
      });

    return () => {
      active = false;
    };
  }, [id]);

  const document = result?.document;
  const items = document?.items ?? [];
  const isValid = result?.valid === true;
  const reason = result?.reason || '';
  const reasonLabel = reason ? REASON_LABELS[reason] || 'El comprobante no pudo validarse.' : '';

  if (state === 'loading') {
    return (
      <div className="verify-root">
        <div className="verify-card">
          <div className="verify-spinner" aria-hidden="true" />
          <p className="verify-muted">Verificando el comprobante…</p>
        </div>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="verify-root">
        <div className="verify-card">
          <div className="verify-icon danger">
            <AlertTriangle size={26} />
          </div>
          <h1 className="verify-title">No se pudo verificar</h1>
          <p className="verify-muted">{networkError}</p>
          <Link to="/" className="verify-link">
            <ArrowLeft size={14} /> Volver al inicio
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="verify-root">
      <div className="verify-card">
        <div className={`verify-icon ${isValid ? 'ok' : 'danger'}`}>
          {isValid ? <ShieldCheck size={26} /> : <ShieldX size={26} />}
        </div>

        <h1 className="verify-title">
          {isValid ? 'Comprobante auténtico' : 'Comprobante no validado'}
        </h1>
        <p className={`verify-status ${isValid ? 'ok' : 'danger'}`}>
          {isValid ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
          {reasonLabel}
        </p>

        {document ? (
          <div className="verify-doc">
            <div className="verify-doc-head">
              <FileText size={16} />
              <span>
                {document.docType} {document.docNumber}
              </span>
            </div>

            {document.clientName || document.clientDoc ? (
              <div className="verify-row">
                <span>Cliente</span>
                <span className="verify-strong verify-row-value">
                  {document.clientName || 'Consumidor final'}
                  {document.clientDoc ? ` · ${document.clientDoc}` : ''}
                </span>
              </div>
            ) : null}
            <div className="verify-row">
              <span>Fecha de emisión</span>
              <span>{document.date ? new Date(document.date).toLocaleString('es-VE') : '—'}</span>
            </div>
            <div className="verify-row">
              <span>Estado</span>
              <span>{document.status || '—'}</span>
            </div>

            {items.length > 0 ? (
              <div className="verify-items">
                <div className="verify-items-title">Productos adquiridos</div>
                {items.map((item, index) => (
                  <div className="verify-item" key={`${item.sku || 'item'}-${index}`}>
                    <div className="verify-item-main">
                      <span className="verify-item-name">{item.name}</span>
                      {item.sku ? <span className="verify-item-sku">{item.sku}</span> : null}
                    </div>
                    <span className="verify-item-qty">
                      {qty(item.quantity)} × {usd(item.unitPriceUsd)}
                    </span>
                    <span className="verify-item-total">{usd(item.totalUsd)}</span>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="verify-totals">
              <div className="verify-row">
                <span>Subtotal</span>
                <span>{usd(document.subtotalUsd || 0)}</span>
              </div>
              {(document.discountUsd || 0) > 0 ? (
                <div className="verify-row">
                  <span>
                    Descuento
                    {(document.discountPercent || 0) > 0
                      ? ` (${percent(document.discountPercent || 0)})`
                      : ''}
                  </span>
                  <span>−{usd(document.discountUsd || 0)}</span>
                </div>
              ) : null}
              {(document.taxUsd || 0) > 0 ? (
                <div className="verify-row">
                  <span>IVA</span>
                  <span>{usd(document.taxUsd || 0)}</span>
                </div>
              ) : null}
              {(document.igtfUsd || 0) > 0 ? (
                <div className="verify-row">
                  <span>IGTF</span>
                  <span>{usd(document.igtfUsd || 0)}</span>
                </div>
              ) : null}
              {(document.surchargeUsd || 0) > 0 ? (
                <div className="verify-row">
                  <span>
                    Cargo adicional
                    {document.surchargeReason ? ` (${document.surchargeReason})` : ''}
                  </span>
                  <span>{usd(document.surchargeUsd || 0)}</span>
                </div>
              ) : null}
              <div className="verify-row verify-row-total">
                <span>Total USD</span>
                <span>{usd(document.totalUsd)}</span>
              </div>
              <div className="verify-row">
                <span>Total bolívares</span>
                <span>{ves(document.totalVes)}</span>
              </div>
              <div className="verify-row">
                <span>Tasa aplicada</span>
                <span>{document.rate ? `${document.rate.toFixed(2)} Bs./$` : '—'}</span>
              </div>
            </div>

            <div className="verify-hash">
              <div className="verify-row">
                <span>Registro encadenado</span>
                <span>{document.seq ? `N.º ${document.seq}` : 'Sin sello'}</span>
              </div>
              {document.hash ? (
                <>
                  <span className="verify-row-label">Sello Digital</span>
                  <code>{document.hash}</code>
                </>
              ) : null}
            </div>
          </div>
        ) : null}

        <Link to="/" className="verify-link">
          <ArrowLeft size={14} /> Volver al inicio
        </Link>
      </div>
    </div>
  );
}

export default VerifyDocumentPage;
