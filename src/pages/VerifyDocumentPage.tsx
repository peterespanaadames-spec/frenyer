import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, FileText, ShieldCheck, ShieldX } from 'lucide-react';

interface VerifiedDocument {
  id: string;
  docType: string;
  docNumber: string;
  date: string;
  status: string;
  totalUsd: number;
  totalVes: number;
  rate: number;
  hash: string;
  previousHash: string;
  seq: number | null;
}

interface VerificationResponse {
  valid: boolean;
  selfValid?: boolean;
  chainValid?: boolean;
  reason?: string;
  document?: VerifiedDocument;
  previousDocNumber?: string | null;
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
            <div className="verify-row">
              <span>Fecha de emisión</span>
              <span>{document.date ? new Date(document.date).toLocaleString('es-VE') : '—'}</span>
            </div>
            <div className="verify-row">
              <span>Estado</span>
              <span>{document.status || '—'}</span>
            </div>
            <div className="verify-row">
              <span>Total USD</span>
              <span className="verify-strong">{usd(document.totalUsd)}</span>
            </div>
            <div className="verify-row">
              <span>Total bolívares</span>
              <span>{ves(document.totalVes)}</span>
            </div>
            <div className="verify-row">
              <span>Tasa aplicada</span>
              <span>{document.rate ? `${document.rate.toFixed(2)} Bs./$` : '—'}</span>
            </div>
            <div className="verify-row">
              <span>Registro encadenado</span>
              <span>{document.seq ? `N.º ${document.seq}` : 'Sin sello'}</span>
            </div>
            {result?.previousDocNumber ? (
              <div className="verify-row">
                <span>Comprobante anterior</span>
                <span>{result.previousDocNumber}</span>
              </div>
            ) : null}
            {document.hash ? (
              <div className="verify-hash">
                <span className="verify-row-label">Sello SHA-256</span>
                <code>{document.hash}</code>
              </div>
            ) : null}
            {document.previousHash ? (
              <div className="verify-hash">
                <span className="verify-row-label">Eslabón anterior</span>
                <code>{document.previousHash}</code>
              </div>
            ) : null}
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
