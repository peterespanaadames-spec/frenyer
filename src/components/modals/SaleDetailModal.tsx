import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  X, 
  Building2, 
  User, 
  Phone, 
  CreditCard, 
  Calendar, 
  ShoppingBag, 
  Printer, 
  ExternalLink, 
  FileText, 
  CheckCircle2 
} from 'lucide-react';
import { supabase } from '../../lib/supabase/client';
import { formatUSD, formatVES } from '../../lib/currency';
import { Card } from '../ui/Card';
import { Button } from '../ui/Button';
import { Badge } from '../ui/Badge';
import { getBusinessProfile } from '../../lib/businessProfile';
import { authenticatedFetch } from '../../lib/supabase/api';
import { getPrintSettings } from '../../lib/printSettings';
import { ReceiptPrintButtons } from '../print/ReceiptPrintButtons';
import { ReceiptIntegrityBadge } from '../print/ReceiptIntegrityBadge';
import type { ReceiptData } from '../../lib/receiptPrint';

interface SaleItemDetail {
  id: string;
  name: string;
  quantity: number;
  unit_price_usd: number;
  total_usd: number;
}

interface PaymentRecordDetail {
  method: string;
  amount_usd: number;
  amount_ves: number;
  bank_name?: string;
  account_number?: string;
}

interface SaleDetail {
  id: string;
  doc_type: string;
  doc_number: string;
  created_at: string;
  customer_name: string;
  customer_doc: string;
  customer_phone: string;
  status: string;
  exchange_rate: number;
  total_usd: number;
  total_ves: number;
  subtotal_usd?: number;
  discount_usd?: number;
  discount_percent?: number;
  tax_usd?: number;
  igtf_usd?: number;
  surcharge_usd?: number;
  surcharge_reason?: string;
  integrity_hash?: string;
  previous_hash?: string;
  hash_seq?: number | null;
  payment_type?: string;
  control_number?: string;
  items: SaleItemDetail[];
  payments: PaymentRecordDetail[];
}

export function SaleDetailModal({ isOpen, onClose, saleId }: { isOpen: boolean; onClose: () => void; saleId: string }) {
  const navigate = useNavigate();
  const [data, setData] = useState<SaleDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Escuchar tecla ESC para cerrar modal
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !saleId) return;

    let isMounted = true;
    const loadDetails = async () => {
      setIsLoading(true);
      try {
         // 1. Carga paralela: venta (con joins embebidos) + cuentas bancarias (independientes)
         const [saleRes, bankRes] = await Promise.all([
           supabase
             .from('sales')
             .select('id, doc_type, doc_number, created_at, customer_id, status, exchange_rate, subtotal_usd, discount_usd, discount_percent, tax_usd, igtf_usd, surcharge_usd, surcharge_reason, integrity_hash, previous_hash, hash_seq, total_usd, total_ves, payment_type, customers(name, doc_number, doc_type, phone), sale_items(id, name, quantity, unit_price_usd, total_usd), payments(method, amount_usd, amount_ves, bank_account_id)')
             .eq('id', saleId)
             .maybeSingle(),
           supabase
             .from('bank_accounts')
             .select('id, bank_name, account_number, currency'),
         ]);

         const saleData = saleRes.data;
         const bankAccounts = bankRes.data;

         // Número de control fiscal: consulta aparte para no romper el modal si
         // la migración 0047 todavía no está aplicada.
         let controlNumber = '';
         try {
           const controlRes = await supabase
             .from('sales')
             .select('control_number')
             .eq('id', saleId)
             .maybeSingle();
           if (!controlRes.error) controlNumber = (controlRes.data as any)?.control_number || '';
         } catch {
           controlNumber = '';
         }

         if (saleData && isMounted) {
           const cust = (saleData as any).customers;
           let customerName = 'Consumidor Final';
           let customerDoc = 'N/A';
           let customerPhone = 'N/A';

           if (cust) {
             customerName = cust.name || customerName;
             customerDoc = cust.doc_number ? `${cust.doc_type ? cust.doc_type + ' ' : ''}${cust.doc_number}` : 'N/A';
             customerPhone = cust.phone || 'N/A';
           } else if (saleData.customer_id) {
             const { data: customerData } = await supabase
               .from('customers')
               .select('name, doc_number, doc_type, phone')
               .eq('id', saleData.customer_id)
               .maybeSingle();
             if (customerData) {
               customerName = customerData.name || customerName;
               customerDoc = customerData.doc_number ? `${customerData.doc_type ? customerData.doc_type + ' ' : ''}${customerData.doc_number}` : 'N/A';
               customerPhone = customerData.phone || 'N/A';
             }
           }

           const rawItems = Array.isArray((saleData as any).sale_items) ? (saleData as any).sale_items : [];
           const items: SaleItemDetail[] = rawItems.map((it: any) => ({
             id: it.id,
             name: it.name || 'Producto sin nombre',
             quantity: Number(it.quantity) || 1,
             unit_price_usd: Number(it.unit_price_usd) || 0,
             total_usd: Number(it.total_usd) || ((Number(it.quantity) || 1) * (Number(it.unit_price_usd) || 0))
           }));

           const bankMap = new Map((bankAccounts || []).map((b: any) => [b.id, b]));
           const rawPayments = Array.isArray((saleData as any).payments) ? (saleData as any).payments : [];
           const payments: PaymentRecordDetail[] = rawPayments.map((p: any) => {
             const bank = p.bank_account_id ? bankMap.get(p.bank_account_id) : null;
             return {
               method: p.method || 'Efectivo',
               amount_usd: Number(p.amount_usd) || 0,
               amount_ves: Number(p.amount_ves) || 0,
               bank_name: bank ? bank.bank_name : (p.method?.includes('Banesco') ? 'Banesco' : p.method?.includes('Venezuela') ? 'Banco de Venezuela' : p.method?.includes('Efectivo') ? 'Caja Efectivo' : undefined),
               account_number: bank?.account_number
             };
           });

           if (payments.length === 0) {
             payments.push({
               method: saleData.payment_type || 'Contado',
               amount_usd: Number(saleData.total_usd) || 0,
               amount_ves: Number(saleData.total_ves) || (Number(saleData.total_usd || 0) * Number(saleData.exchange_rate || 1))
             });
           }

           setData({
             id: saleData.id,
             doc_type: saleData.doc_type || 'FACTURA',
             doc_number: saleData.doc_number || saleData.id.slice(0, 8),
             created_at: saleData.created_at,
             customer_name: customerName,
             customer_doc: customerDoc,
             customer_phone: customerPhone,
             status: saleData.status || 'COMPLETADA',
             exchange_rate: Number(saleData.exchange_rate) || 1,
             total_usd: Number(saleData.total_usd) || 0,
             total_ves: Number(saleData.total_ves) || (Number(saleData.total_usd || 0) * Number(saleData.exchange_rate || 1)),
             subtotal_usd: Number((saleData as any).subtotal_usd) || 0,
             discount_usd: Number((saleData as any).discount_usd) || 0,
             discount_percent: Number((saleData as any).discount_percent) || 0,
             tax_usd: Number((saleData as any).tax_usd) || 0,
             igtf_usd: Number((saleData as any).igtf_usd) || 0,
             surcharge_usd: Number((saleData as any).surcharge_usd) || 0,
             surcharge_reason: (saleData as any).surcharge_reason || '',
             integrity_hash: (saleData as any).integrity_hash || '',
             previous_hash: (saleData as any).previous_hash || '',
             hash_seq: (saleData as any).hash_seq == null ? null : Number((saleData as any).hash_seq),
             payment_type: (saleData as any).payment_type || '',
             control_number: controlNumber,
             items,
             payments
           });
           setIsLoading(false);
           return;
         }

        // 2. Si no es de 'sales', buscar en /api/orders o datos locales de pedidos web
        const ordersRes = await authenticatedFetch('/api/orders');
        if (ordersRes.ok) {
          const json = await ordersRes.json();
          if (json.success && Array.isArray(json.data)) {
            const foundOrder = json.data.find((o: any) => o.id === saleId || o.order_number === saleId);
            if (foundOrder && isMounted) {
              const items: SaleItemDetail[] = (foundOrder.items || []).map((it: any, idx: number) => ({
                id: it.id || `ord-item-${idx}`,
                name: it.name || 'Producto',
                quantity: Number(it.quantity) || 1,
                unit_price_usd: Number(it.unit_price_usd) || 0,
                total_usd: Number(it.total_usd) || ((Number(it.quantity) || 1) * (Number(it.unit_price_usd) || 0))
              }));

              setData({
                id: foundOrder.id,
                doc_type: 'PEDIDO_WEB',
                doc_number: foundOrder.order_number || foundOrder.id.slice(0, 8),
                created_at: foundOrder.created_at,
                customer_name: foundOrder.customer_name || 'Cliente Web',
                customer_doc: foundOrder.customer_doc || 'N/A',
                customer_phone: foundOrder.customer_phone || 'N/A',
                status: foundOrder.delivery_status || foundOrder.status || 'COMPLETADO',
                exchange_rate: Number(foundOrder.exchange_rate) || 1,
                total_usd: Number(foundOrder.total_usd) || 0,
                total_ves: Number(foundOrder.total_ves) || (Number(foundOrder.total_usd || 0) * Number(foundOrder.exchange_rate || 1)),
                items,
                payments: [
                  {
                    method: foundOrder.payment_method || 'Pago Móvil',
                    amount_usd: Number(foundOrder.total_usd) || 0,
                    amount_ves: Number(foundOrder.total_ves) || 0
                  }
                ]
              });
              setIsLoading(false);
              return;
            }
          }
        }

        if (isMounted) {
          setData(null);
          setIsLoading(false);
        }
      } catch (err) {
        console.error('Error fetching sale detail:', err);
        if (isMounted) {
          setData(null);
          setIsLoading(false);
        }
      }
    };

    loadDetails();

    return () => {
      isMounted = false;
    };
  }, [isOpen, saleId]);

  if (!isOpen) return null;

  const getDocTypeFormatted = (type: string) => {
    switch (type.toUpperCase()) {
      case 'FACTURA':
        return { label: 'FACTURA', prefix: 'FACT-', tone: 'success' as const };
      case 'NOTA':
        return { label: 'NOTA DE ENTREGA', prefix: 'NE-', tone: 'warning' as const };
      case 'PEDIDO':
      case 'PEDIDO_WEB':
      case 'PEDIDO ONLINE':
        return { label: 'PEDIDO WEB', prefix: 'PED-', tone: 'brand' as const };
      default:
        return { label: type, prefix: '#', tone: 'brand' as const };
    }
  };

  const docInfo = data ? getDocTypeFormatted(data.doc_type) : { label: 'VENTA', prefix: '#', tone: 'brand' as const };
  const displayDocNum = data ? (data.doc_number.startsWith('FACT-') || data.doc_number.startsWith('NE-') || data.doc_number.startsWith('PED-') || data.doc_number.startsWith('#') ? data.doc_number : `${docInfo.prefix}${data.doc_number}`) : '';

  const handleOpenFullScreen = () => {
    onClose();
    if (data?.id) {
      navigate(`/ventas-flash/reporte/${data.id}`);
    }
  };

  // Datos para las tres opciones de impresión (Carta / 80 mm / 58 mm).
  // Incluye QR verificable y sello de integridad cuando la venta lo tiene.
  const receiptData: ReceiptData | null = data
    ? (() => {
        const business = getBusinessProfile();
        const subtotal = Number(data.subtotal_usd) || 0;
        const discount = Number(data.discount_usd) || 0;
        const tax = Number(data.tax_usd) || 0;
        const igtf = Number(data.igtf_usd) || 0;
        const surcharge = Number(data.surcharge_usd) || 0;
        const baseSubtotal = subtotal > 0
          ? subtotal
          : Math.max(0, Number(data.total_usd) - tax - igtf - surcharge + discount);
        return {
          saleId: data.id,
          docType: data.doc_type,
          docNumber: displayDocNum,
          date: new Date(data.created_at).toLocaleString('es-VE'),
          issuedAt: data.created_at,
          assignedAt: data.created_at,
          paymentCondition: data.payment_type,
          currencyLabel: 'Bs. / USD',
          controlNumber: data.control_number || undefined,
          status: data.status,
          clientName: data.customer_name || 'Consumidor Final',
          clientDoc: data.customer_doc,
          clientPhone: data.customer_phone,
          items: data.items.map(item => ({
            name: item.name,
            quantity: item.quantity,
            unitPriceUSD: item.unit_price_usd
          })),
          subtotalUSD: baseSubtotal,
          discountUSD: discount,
          discountPercent: data.discount_percent,
          taxUSD: tax,
          igtfUSD: igtf,
          surchargeUSD: surcharge,
          surchargeReason: data.surcharge_reason,
          totalUSD: data.total_usd,
          totalVES: data.total_ves,
          rate: data.exchange_rate,
          payments: data.payments.map(payment => ({
            method: payment.method,
            amountUSD: payment.amount_usd,
            amountVES: payment.amount_ves
          })),
          integrityHash: data.integrity_hash,
          previousHash: data.previous_hash,
          chainSeq: data.hash_seq,
          business: {
            name: business.businessName,
            rif: business.rif,
            address: business.address,
            phone: business.phone
          },
          footerNote: getPrintSettings().footerMessage
        };
      })()
    : null;

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center p-3 md:p-6 bg-slate-900/60 backdrop-blur-xs overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sale-detail-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div 
        className="w-full max-w-3xl my-auto bg-white border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabecera de la Ventana Modal */}
        <div className="p-4 md:p-5 border-b border-border bg-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div 
              className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
              style={{ background: 'var(--brand-50)', color: 'var(--brand-700)' }}
            >
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 id="sale-detail-modal-title" className="text-lg md:text-xl font-bold text-text">
                  Comprobante #{displayDocNum}
                </h2>
                <Badge tone={docInfo.tone}>{docInfo.label}</Badge>
              </div>
              <p className="text-xs text-muted">
                {data ? new Date(data.created_at).toLocaleString() : '—'} • Canal: {data?.doc_type === 'PEDIDO_WEB' ? 'Tienda Virtual' : 'Caja POS / Mostrador'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {receiptData ? (
              <div className="hidden sm:flex items-center gap-2">
                <ReceiptPrintButtons data={receiptData} />
              </div>
            ) : (
              <Button
                variant="secondary"
                onClick={() => window.print()}
                title="Imprimir Comprobante"
                className="hidden sm:inline-flex"
              >
                <Printer className="w-4 h-4" /> Imprimir
              </Button>
            )}
            <Button 
              variant="secondary" 
              onClick={handleOpenFullScreen}
              title="Abrir en pantalla completa externa"
              className="hidden sm:inline-flex"
            >
              <ExternalLink className="w-4 h-4" /> Pantalla Completa
            </Button>
            <Button 
              variant="ghost" 
              onClick={onClose}
              className="p-1 h-9 w-9 rounded-lg hover:bg-slate-100"
            >
              <X className="w-5 h-5 text-muted" />
            </Button>
          </div>
        </div>

        {/* Contenido del Formulario */}
        <div className="p-4 md:p-6 overflow-y-auto space-y-5 bg-[#f8f9fb]">
          {isLoading ? (
            <div className="py-20 text-center bg-white rounded-xl border border-border">
              <div className="inline-block w-8 h-8 border-3 border-brand-500 border-t-transparent rounded-full animate-spin mb-3"></div>
              <p className="text-xs text-muted font-medium">Cargando datos del comprobante...</p>
            </div>
          ) : data ? (
            <>
              {/* Membrete del Negocio Registrado */}
              {(() => {
                const business = getBusinessProfile();
                return (
                  <div style={{ background: '#4b5563', color: '#ffffff', padding: '14px 18px', borderRadius: 'var(--radius-lg)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 16, fontWeight: 800 }}>{business.businessName}</div>
                      <div style={{ fontSize: 11, color: '#e5e7eb', marginTop: 2 }}>
                        RIF: {business.rif} | Tel: {business.phone}{business.address ? ` | Dirección: ${business.address}` : ''}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>{docInfo.label} #{displayDocNum}</div>
                      <div style={{ fontSize: 10, color: '#d1d5db' }}>{data.created_at ? new Date(data.created_at).toLocaleString() : ''}</div>
                    </div>
                  </div>
                );
              })()}

              {/* Sección 1: Ficha de Identificación del Comprobante y Cliente */}
              <Card>
                <div className="section-head">
                  <h3>Datos del Comprobante y Cliente</h3>
                  <span className={`badge ${data.status === 'COMPLETADA' || data.status === 'ENTREGADO' || data.status === 'PAGADO' ? 'success' : 'warning'}`}>
                    {data.status}
                  </span>
                </div>

                <div className="grid grid-3 gap-3">
                  <div>
                    <div className="kpi-label">Nombre o Razón Social</div>
                    <div className="font-bold text-sm text-text mt-0.5">{data.customer_name}</div>
                  </div>
                  <div>
                    <div className="kpi-label">Cédula / RIF</div>
                    <div className="font-semibold text-sm text-text mt-0.5">{data.customer_doc}</div>
                  </div>
                  <div>
                    <div className="kpi-label">Teléfono / Contacto</div>
                    <div className="font-semibold text-sm text-text mt-0.5">{data.customer_phone}</div>
                  </div>
                  <div>
                    <div className="kpi-label">Tipo de Comprobante</div>
                    <div className="font-semibold text-sm text-text mt-0.5">{docInfo.label}</div>
                  </div>
                  <div>
                    <div className="kpi-label">Tasa Oficial BCV</div>
                    <div className="font-semibold text-sm text-text mt-0.5">
                      {data.exchange_rate.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} VES/$
                    </div>
                  </div>
                  <div>
                    <div className="kpi-label">Estado de la Transacción</div>
                    <div className="font-semibold text-sm text-text mt-0.5">
                      {data.status}
                    </div>
                  </div>
                </div>
              </Card>

              {/* Sección 2: Detalle de Ítems / Productos */}
              <Card>
                <div className="section-head">
                  <h3>Artículos y Productos Facturados</h3>
                  <span className="badge brand">{data.items.length} productos</span>
                </div>

                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Descripción del Producto</th>
                        <th className="num">Cantidad</th>
                        <th className="num">Precio Unit. ($)</th>
                        <th className="num">Total ($)</th>
                        <th className="num">Total (VES)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="empty">
                            No se encontraron artículos individuales registrados en esta venta.
                          </td>
                        </tr>
                      ) : (
                        data.items.map((it, idx) => (
                          <tr key={it.id || idx}>
                            <td className="font-semibold">{it.name}</td>
                            <td className="num font-bold">{it.quantity}</td>
                            <td className="num">{formatUSD(it.unit_price_usd)}</td>
                            <td className="num font-bold">{formatUSD(it.total_usd)}</td>
                            <td className="num muted">{formatVES(it.total_usd * data.exchange_rate)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* Sección 3: Formas de Pago y Cuentas Bancarias */}
              <Card>
                <div className="section-head">
                  <h3>Destino y Cuentas Bancarias Acreditadas</h3>
                  <span className="badge warning">Tesorería</span>
                </div>

                <div className="space-y-2.5">
                  {data.payments.map((p, idx) => (
                    <div 
                      key={idx} 
                      className="flex items-center justify-between p-3 rounded-xl border border-border bg-[#fafbfc]"
                    >
                      <div className="flex items-center gap-3">
                        <div 
                          className="w-9 h-9 rounded-xl flex items-center justify-center font-bold"
                          style={{ background: 'var(--brand-50)', color: 'var(--brand-700)' }}
                        >
                          <CreditCard className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="font-bold text-xs text-text">{p.bank_name || p.method}</div>
                          <div className="text-[11px] text-muted">
                            {p.account_number ? `N° Cuenta: ${p.account_number} • ` : ''}Abonado vía {p.method}
                          </div>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-bold text-xs text-text">
                          {p.amount_ves > 0 ? `Bs. ${p.amount_ves.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : formatUSD(p.amount_usd)}
                        </div>
                        <div className="text-[11px] text-muted">
                          Equivalente: {formatUSD(p.amount_usd)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>

              {/* Sección 4: Liquidación Financiera Bimonetaria */}
              <Card>
                <div className="section-head">
                  <h3>Liquidación Financiera Bimonetaria</h3>
                  <span className="badge success">Consolidado</span>
                </div>

                <div className="space-y-2 text-xs max-w-sm ml-auto">
                  <div className="flex justify-between py-1 border-b border-border">
                    <span className="text-muted">Subtotal en Divisas:</span>
                    <span className="font-semibold text-text">{formatUSD(data.total_usd)}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-border">
                    <span className="text-muted">Tasa de Cambio Oficial BCV:</span>
                    <span className="font-semibold text-text">{data.exchange_rate.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} VES/$</span>
                  </div>
                  <div className="flex justify-between items-baseline pt-2">
                    <span className="font-bold text-sm text-text">Total Liquidado:</span>
                    <div className="text-right">
                      <div className="font-black text-xl text-text">{formatUSD(data.total_usd)}</div>
                      <div className="text-xs text-muted font-semibold">
                        Bs. {data.total_ves.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </div>
                    </div>
                  </div>
                </div>
              </Card>

              {/* Sección 5: Sello de integridad y QR verificable */}
              {data.id && (
                <Card>
                  <div className="section-head">
                    <h3>Verificación del Comprobante</h3>
                    <span className="badge success">Encadenado</span>
                  </div>
                  <ReceiptIntegrityBadge
                    saleId={data.id}
                    integrityHash={data.integrity_hash}
                    docType={data.doc_type}
                    docNumber={displayDocNum}
                    controlNumber={data.control_number}
                    issuedAt={data.created_at}
                    assignedAt={data.created_at}
                    paymentCondition={data.payment_type}
                    currencyLabel="Bs. / USD"
                    issuedDateText={new Date(data.created_at).toLocaleString('es-VE')}
                    qrSize={80}
                  />
                </Card>
              )}
            </>
          ) : (
            <Card className="empty">
              <p className="font-bold text-danger">No se encontró información para el comprobante #{saleId.slice(0, 8)}.</p>
              <p className="text-xs text-muted mt-1">Verifica que el registro exista en la base de datos de ventas o pedidos.</p>
            </Card>
          )}
        </div>

        {/* Pie del Formulario con Acciones Canónicas */}
        <div className="p-4 border-t border-border bg-white flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="text-xs text-muted">
            {data ? `Identificador interno: ${data.id.slice(0, 12)}...` : ''}
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto justify-end">
            <Button variant="secondary" onClick={onClose} className="px-4">
              Cerrar
            </Button>
            <Button 
              variant="secondary" 
              onClick={() => {
                onClose();
                navigate(`/ventas-flash/reporte/${saleId}`);
              }}
              className="px-4"
              title="Abrir en pantalla o formulario completo"
            >
              <ExternalLink className="w-4 h-4" /> Formulario Completo
            </Button>
            {receiptData ? (
              <ReceiptPrintButtons data={receiptData} variant="primary" />
            ) : (
              <Button 
                variant="primary" 
                onClick={() => window.print()}
                className="px-4"
              >
                <Printer className="w-4 h-4" /> Imprimir
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
