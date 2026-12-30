import { useEffect, useState } from 'react';
import { X, CheckCircle, ShieldAlert } from 'lucide-react';
import { Button } from '../ui/Button';
import { setActiveExchangeRate } from '../../lib/currency';
import { authenticatedFetch, withSessionInit } from '../../lib/supabase/api';
import { getActiveOrgId } from '../../lib/supabase/db';

interface ManualBcvRateModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentRate: number;
  /** Indica si la tasa vigente de la organización es un override manual. */
  isManual?: boolean;
  onRateUpdated: (newRate: number, isFuture: boolean, source: string) => void;
}

export function ManualBcvRateModal({
  isOpen,
  onClose,
  currentRate,
  isManual = false,
  onRateUpdated
}: ManualBcvRateModalProps) {
  const [rateInput, setRateInput] = useState(currentRate.toString());
  const [hasFutureRate, setHasFutureRate] = useState(false);
  const [futureRateInput, setFutureRateInput] = useState('');
  const [valueDate, setValueDate] = useState(new Date().toISOString().split('T')[0]);
  const [notes, setNotes] = useState('');
  const [userRole, setUserRole] = useState('');
  const [isCheckingRole, setIsCheckingRole] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    let isCurrent = true;
    setIsCheckingRole(true);
    void (async () => {
      try {
        // El rol lo resuelve el servidor a partir de la cookie de sesion o respaldo opaco.
        const sessionRes = await fetch('/api/auth/session', withSessionInit());
        if (!sessionRes.ok) throw new Error('Sesion requerida.');
        const sessionJson = await sessionRes.json();
        const role = sessionJson?.data?.role || '';
        const organizationId = await getActiveOrgId();
        if (!organizationId) {
          if (isCurrent) setUserRole('');
          return;
        }
        if (isCurrent) setUserRole(role);
      } catch (error) {
        if (isCurrent) {
          setUserRole('');
          setErrorMsg(error instanceof Error ? error.message : 'No se pudo validar el rol.');
        }
      } finally {
        if (isCurrent) setIsCheckingRole(false);
      }
    })();

    return () => {
      isCurrent = false;
    };
  }, [isOpen]);

  if (!isOpen) return null;
  const canManageRate = ['admin', 'administrador', 'superadmin', 'gerente', 'gerente general', 'manager', 'owner']
    .includes(userRole.trim().toLowerCase());

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = parseFloat(rateInput);
    if (!num || num <= 0) {
      setErrorMsg('Ingresa una tasa numérica válida y positiva.');
      return;
    }

    const numFuture = hasFutureRate && futureRateInput.trim() ? parseFloat(futureRateInput) : null;
    if (hasFutureRate && (!numFuture || numFuture <= 0)) {
      setErrorMsg('Ingresa un valor positivo válido para la tasa futura.');
      return;
    }

    if (!canManageRate) {
      setErrorMsg('La actualización manual de tasas está estrictamente restringida a usuarios con rol de Administrador para evitar errores de rentabilidad.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      // 1. Post to backend server
      const response = await authenticatedFetch('/api/bcv/rates/manual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rate: num,
          futureRate: numFuture,
          valueDate,
          notes: notes.trim() || 'Ajuste manual de contingencia'
        })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || 'Error al registrar tasa manual');
      }

      const resData = await response.json();
      if (!resData?.success) {
        throw new Error(resData?.error || 'Error al registrar tasa manual');
      }
      const certified = resData.certifiedRate || {};
      const effectiveSavedRate =
        Number(resData.appliedRate) ||
        Number(certified.appliedRate) ||
        Number(certified.usdRate) ||
        (numFuture && numFuture > 0 ? numFuture : num);
      const savedIsFuture = Boolean(certified.isFutureRate ?? certified.isFutureApplied);
      const savedValueDate = certified.valueDate || valueDate;

      // 2. Persist in local storage
      setActiveExchangeRate(effectiveSavedRate);
      localStorage.setItem('frenyer_bcv_rate_date', savedValueDate);
      localStorage.setItem('frenyer_bcv_rate_source', 'MANUAL');
      localStorage.setItem('frenyer_bcv_is_future', savedIsFuture ? 'true' : 'false');

      // Notifica a la interfaz después de guardar el registro de auditoría.
      window.dispatchEvent(new CustomEvent('frenyer:rate-changed', {
        detail: {
          rate: effectiveSavedRate,
          isFutureRate: savedIsFuture,
          source: 'MANUAL'
        }
      }));

      onRateUpdated(effectiveSavedRate, savedIsFuture, 'MANUAL');
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'No se pudo comunicar con el servidor.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRemoveManual = async () => {
    if (!canManageRate) {
      setErrorMsg('Quitar la tasa manual está restringido a usuarios con rol de Administrador.');
      return;
    }
    setIsRemoving(true);
    setErrorMsg(null);
    try {
      const response = await authenticatedFetch('/api/bcv/rates/manual', { method: 'DELETE' });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.success) {
        throw new Error(data?.error || 'No se pudo quitar la tasa manual.');
      }
      const applied = Number(data.appliedRate ?? data.certifiedRate ?? data.rate);
      if (applied > 0) {
        const source = String(data.source || 'BCV_DIRECT');
        setActiveExchangeRate(applied);
        localStorage.setItem('frenyer_bcv_rate_source', source);
        localStorage.setItem('frenyer_bcv_is_future', 'false');
        window.dispatchEvent(new CustomEvent('frenyer:rate-changed', {
          detail: { rate: applied, isFutureRate: false, source }
        }));
        onRateUpdated(applied, false, source);
      }
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || 'No se pudo comunicar con el servidor.');
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(15, 23, 42, 0.6)',
        backdropFilter: 'blur(4px)',
        display: 'grid',
        placeItems: 'center',
        zIndex: 1200,
        padding: 16
      }}
    >
      <div
        className="modal-container"
        style={{
          width: '100%',
          maxWidth: 520,
          padding: 0,
          overflow: 'hidden',
          background: '#FFFFFF',
          borderRadius: 24,
          boxShadow: '0 10px 30px rgba(0,0,0,0.12)',
          position: 'relative'
        }}
      >
        {/* Cashea Top Yellow Progress Indicator Bar */}
        <div className="modal-progress-bar" />

        {/* Header */}
        <div
          style={{
            background: 'var(--brand-accent)',
            color: '#111827',
            padding: '18px 24px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            borderBottom: '1px solid #FDF06F'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <ShieldAlert size={20} style={{ color: '#111827' }} />
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.03em', color: '#111827' }}>
              Tasa BCV
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: '#111827', cursor: 'pointer', padding: 4 }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {errorMsg && (
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', padding: 10, borderRadius: 8, fontSize: 12 }}>
              {errorMsg}
            </div>
          )}

          {/* Role Check */}
          <div className="field">
            <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
              Rol de autorización
            </label>
            <div role="status" style={{ padding: 9, borderRadius: 6, background: canManageRate ? '#FFFDEB' : '#fef2f2', color: canManageRate ? '#111827' : '#b91c1c', fontSize: 12 }}>
              {isCheckingRole ? 'Validando permisos…' : userRole || 'Sin rol autorizado'}
            </div>
          </div>

          {/* Rate & Date Grid */}
          <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="field">
              <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
                Tasa Actual USD/VES *
              </label>
              <input
                className="input"
                type="number"
                step="0.0001"
                min="0.0001"
                value={rateInput}
                onChange={(e) => setRateInput(e.target.value)}
                placeholder="Ej: 877.90"
                required
              />
            </div>

            <div className="field">
              <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
                Fecha Valor *
              </label>
              <input
                className="input"
                type="date"
                value={valueDate}
                onChange={(e) => setValueDate(e.target.value)}
                required
              />
            </div>
          </div>

          {/* Toggle Tasa Futura */}
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '12px 14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <b style={{ fontSize: 12, color: '#0f172a', display: 'block' }}>¿Registrar Tasa Futura?</b>
                <span style={{ fontSize: 11, color: '#64748b' }}>
                  Si existe una tasa futura, el sistema la grabará y aplicará de inmediato en ventas.
                </span>
              </div>
              <input
                type="checkbox"
                checked={hasFutureRate}
                onChange={(e) => setHasFutureRate(e.target.checked)}
                style={{ width: 18, height: 18, cursor: 'pointer', accentColor: 'var(--brand-600)' }}
              />
            </div>

            {hasFutureRate && (
              <div style={{ marginTop: 12 }}>
                <label style={{ fontSize: 11, fontWeight: 700, color: '#92400e', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
                  Monto Tasa Futura (Bs. / USD) *
                </label>
                <input
                  className="input"
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  placeholder="Ej: 875.5000"
                  value={futureRateInput}
                  onChange={(e) => setFutureRateInput(e.target.value)}
                  required={hasFutureRate}
                  style={{ border: '2px solid #D97706', background: '#fffbeb', fontWeight: 700 }}
                />
              </div>
            )}
          </div>

          {/* Justification / Notes */}
          <div className="field">
            <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
              Motivo o Justificación del Override
            </label>
            <input
              className="input"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ej: Caída portal BCV / Feriado bancario no publicado"
            />
          </div>

          {/* Quitar tasa manual vigente */}
          {isManual && (
            <button
              type="button"
              onClick={handleRemoveManual}
              disabled={isRemoving || isSubmitting || isCheckingRole || !canManageRate}
              style={{
                padding: '10px 16px',
                borderRadius: 8,
                border: '1px solid #fca5a5',
                background: '#fef2f2',
                color: '#b91c1c',
                fontSize: 13,
                fontWeight: 700,
                cursor: isRemoving || isSubmitting || !canManageRate ? 'not-allowed' : 'pointer',
                opacity: isRemoving || isSubmitting || !canManageRate ? 0.6 : 1
              }}
            >
              {isRemoving ? 'Quitando tasa manual…' : 'Quitar tasa manual y usar BCV'}
            </button>
          )}

          {/* Buttons */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, borderTop: '1px solid var(--border)', paddingTop: 14, marginTop: 4 }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '10px 16px',
                borderRadius: 8,
                border: '1px solid var(--border)',
                background: '#fff',
                color: '#475569',
                fontSize: 13,
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              Cancelar
            </button>
            <Button
              type="submit"
              variant="primary"
              disabled={isSubmitting || isRemoving || isCheckingRole || !canManageRate}
              style={{ fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
            >
              <CheckCircle size={16} /> {isSubmitting ? 'Guardando...' : 'Aplicar Tasa Manual'}
            </Button>
          </div>

        </form>
      </div>
    </div>
  );
}
