import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Link2, MessageCircle, Printer } from 'lucide-react';
import { authenticatedFetch } from '../../../lib/supabase/api';
import { getBusinessProfile } from '../../../lib/businessProfile';
import { getPrintSettings } from '../../../lib/printSettings';
import {
  getReceiptQrDataUrl,
  printReceipt,
  receiptDocLabel,
  type ReceiptData
} from '../../../lib/receiptPrint';
import {
  M2Empty,
  M2Loading,
  M2PageHead,
  M2Toast,
  formatBs,
  formatShortDate,
  formatUsd,
  useToast
} from '../ui';
import { receiptLink, isWhatsAppCompatible, shareReceipt } from '../receipt';
import { loadCustomers } from '../data';

interface ReceiptItem {
  id: string;
  name: string;
  quantity: number;
  unitPriceUsd: number;
  totalUsd: number;
}

interface ReceiptPayment {
  method: string;
  amountUsd: number;
  amountVes: number;
}

interface SaleDetail {
  id: string;
  docType: string;
  docNumber: string;
  controlNumber: string;
  createdAt: string;
  status: string;
  paymentType: string;
  exchangeRate: number;
  subtotalUsd: number;
  discountUsd: number;
  discountPercent: number;
  taxUsd: number;
  igtfUsd: number;
  surchargeUsd: number;
  surchargeReason: string;
  totalUsd: number;
  totalVes: number;
  notes: string;
  customerId: string;
  customerName: string;
  customerDoc: string;
  customerPhone: string;
  items: ReceiptItem[];
  payments: ReceiptPayment[];
}

const displayDocNumber = (docNumber: string, docType: string): string => {
  if (!docNumber) return '';
  if (/^(FACT|NE|PED|#)/.test(docNumber)) return docNumber;
  const prefix = docType === 'NOTA' ? 'NE-' : docType === 'PEDIDO' ? 'PED-' : 'FACT-';
  return `${prefix}${docNumber}`;
};

/** Carga el detalle de una venta desde el servidor (mismo origen que el reporte). */
async function loadSale(id: string): Promise<SaleDetail | null> {
  const res = await authenticatedFetch('/api/sales/report');
  if (!res.ok) return null;
  const report = await res.json();
  const sales: any[] = Array.isArray(report?.sales) ? report.sales : [];
  const customers: any[] = Array.isArray(report?.customers) ? report.customers : [];
  const allPayments: any[] = Array.isArray(report?.payments) ? report.payments : [];
  const allItems: any[] = Array.isArray(report?.saleItems) ? report.saleItems : [];

  const sale =
    sales.find((row) => row.id === id) ||
    sales.find((row) => row.doc_number === id) ||
    sales.find((row) =>
      ['FACT-', 'NE-', 'PED-', '#'].some((prefix) => `${prefix}${row.doc_number}` === id)
    );
  if (!sale) return null;

  const customer = sale.customer_id ? customers.find((row) => row.id === sale.customer_id) : null;

  const items: ReceiptItem[] = allItems
    .filter((item) => item.sale_id === sale.id)
    .map((item, index) => ({
      id: item.id || `${sale.id}-${index}`,
      name: item.name || 'Producto',
      quantity: Number(item.quantity) || 1,
      unitPriceUsd: Number(item.unit_price_usd) || 0,
      totalUsd:
        Number(item.total_usd) ||
        (Number(item.quantity) || 1) * (Number(item.unit_price_usd) || 0)
    }));

  const payments: ReceiptPayment[] = allPayments
    .filter((payment) => payment.sale_id === sale.id)
    .map((payment) => ({
      method: payment.method || 'Efectivo',
      amountUsd: Number(payment.amount_usd) || 0,
      amountVes: Number(payment.amount_ves) || 0
    }));
  if (payments.length === 0) {
    payments.push({
      method: sale.payment_type === 'CREDITO' ? 'Crédito' : 'Contado',
      amountUsd: Number(sale.total_usd) || 0,
      amountVes: Number(sale.total_ves) || 0
    });
  }

  const exchangeRate = Number(sale.exchange_rate) || 1;
  return {
    id: sale.id,
    docType: sale.doc_type || 'FACTURA',
    docNumber: sale.doc_number || String(sale.id).slice(0, 8),
    controlNumber: sale.control_number || '',
    createdAt: sale.created_at || '',
    status: sale.status || 'COMPLETADA',
    paymentType: sale.payment_type || 'CONTADO',
    exchangeRate,
    subtotalUsd: Number(sale.subtotal_usd) || 0,
    discountUsd: Number(sale.discount_usd) || 0,
    discountPercent: Number(sale.discount_percent) || 0,
    taxUsd: Number(sale.tax_usd) || 0,
    igtfUsd: Number(sale.igtf_usd) || 0,
    surchargeUsd: Number(sale.surcharge_usd) || 0,
    surchargeReason: sale.surcharge_reason || '',
    totalUsd: Number(sale.total_usd) || 0,
    totalVes: Number(sale.total_ves) || (Number(sale.total_usd) || 0) * exchangeRate,
    notes: sale.notes || '',
    customerId: sale.customer_id || '',
    customerName: customer?.name || 'Consumidor final',
    customerDoc: customer
      ? `${customer.doc_type ? `${customer.doc_type} ` : ''}${customer.doc_number || ''}`.trim()
      : '',
    customerPhone: customer?.phone || '',
    items,
    payments
  };
}

export function Mobile2Receipt() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { message, show } = useToast();

  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [isSharingWhatsApp, setIsSharingWhatsApp] = useState(false);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    loadSale(String(id || ''))
      .then((result) => {
        if (active) setSale(result);
      })
      .catch(() => {
        if (active) setSale(null);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id]);

  useEffect(() => {
    if (!sale?.id) {
      setQrDataUrl(null);
      return;
    }
    let active = true;
    setQrDataUrl(null);
    getReceiptQrDataUrl({ saleId: sale.id }, 360)
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [sale?.id]);

  const receiptData: ReceiptData | null = useMemo(() => {
    if (!sale) return null;
    const business = getBusinessProfile();
    return {
      saleId: sale.id,
      docType: sale.docType,
      docNumber: displayDocNumber(sale.docNumber, sale.docType),
      date: sale.createdAt ? new Date(sale.createdAt).toLocaleString('es-VE') : '',
      issuedAt: sale.createdAt,
      assignedAt: sale.createdAt,
      paymentCondition: sale.paymentType,
      currencyLabel: 'Bs. / USD',
      controlNumber: sale.controlNumber || undefined,
      status: sale.status,
      clientName: sale.customerName,
      clientDoc: sale.customerDoc || undefined,
      clientPhone: sale.customerPhone || undefined,
      items: sale.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        unitPriceUSD: item.unitPriceUsd
      })),
      subtotalUSD: sale.subtotalUsd,
      discountUSD: sale.discountUsd,
      discountPercent: sale.discountPercent,
      taxUSD: sale.taxUsd,
      igtfUSD: sale.igtfUsd,
      surchargeUSD: sale.surchargeUsd,
      surchargeReason: sale.surchargeReason,
      totalUSD: sale.totalUsd,
      totalVES: sale.totalVes,
      rate: sale.exchangeRate,
      payments: sale.payments.map((payment) => ({
        method: payment.method,
        amountUSD: payment.amountUsd,
        amountVES: payment.amountVes
      })),
      business: {
        name: business.businessName,
        rif: business.rif,
        address: business.address,
        phone: business.phone
      },
      footerNote: getPrintSettings().footerMessage
    };
  }, [sale]);

  const onPrint = () => {
    if (!receiptData) return;
    printReceipt(receiptData, '80mm').catch((error: Error) =>
      show(error?.message || 'No se pudo abrir la impresión.')
    );
  };

  /**
   * Busca el teléfono vigente del cliente en la base de datos de clientes.
   * Si la consulta falla o el cliente no está enlazado, usa el del reporte.
   */
  const lookupCustomerPhone = async (): Promise<string> => {
    if (!sale) return '';
    try {
      const result = await loadCustomers();
      if (result.ok && result.data && result.data.length > 0) {
        if (sale.customerId) {
          const byId = result.data.find((entry) => entry.id === sale.customerId);
          if (byId?.phone) return byId.phone;
        }
        const saleDoc = sale.customerDoc.replace(/\D/g, '');
        if (saleDoc) {
          const byDoc = result.data.find(
            (entry) => entry.docNumber && entry.docNumber.replace(/\D/g, '') === saleDoc
          );
          if (byDoc?.phone) return byDoc.phone;
        }
        const saleName = sale.customerName.trim().toLowerCase();
        if (saleName && saleName !== 'consumidor final') {
          const byName = result.data.find(
            (entry) => entry.name.trim().toLowerCase() === saleName && Boolean(entry.phone)
          );
          if (byName?.phone) return byName.phone;
        }
      }
    } catch {
      // La consulta es de apoyo: se continúa con el teléfono ya cargado.
    }
    return sale.customerPhone || '';
  };

  const onWhatsAppPdf = async () => {
    if (!receiptData || !sale || isSharingWhatsApp) return;
    setIsSharingWhatsApp(true);
    try {
      const phone = await lookupCustomerPhone();
      if (!phone.trim()) {
        show('El cliente no tiene teléfono registrado en la base de datos.');
        return;
      }
      if (!isWhatsAppCompatible(phone)) {
        show('El teléfono del cliente no es compatible con WhatsApp.');
        return;
      }
      const link = receiptLink(receiptData.saleId);
      const result = await shareReceipt(receiptData, link, phone);
      show(
        result === 'shared'
          ? 'Recibo compartido por WhatsApp.'
          : 'PDF descargado y WhatsApp del cliente abierto.'
      );
    } catch (error: any) {
      show(error?.message || 'No se pudo generar el PDF.');
    } finally {
      setIsSharingWhatsApp(false);
    }
  };

  const onCopyLink = async () => {
    if (!receiptData) return;
    const link = receiptLink(receiptData.saleId);
    try {
      await navigator.clipboard.writeText(link);
      show('Enlace copiado.');
    } catch {
      show(link || 'No se pudo copiar el enlace.');
    }
  };

  return (
    <div className="m2-screen m2-receipt">
      <M2PageHead title="Recibo" onBack={() => navigate('/movil2/vender')} />

      {isLoading ? <M2Loading label="Cargando recibo…" /> : null}
      {!isLoading && !sale ? (
        <M2Empty
          title="No se encontró la venta"
          hint="El recibo pudo no haberse cargado. Vuelve a vender e inténtalo otra vez."
        />
      ) : null}

      {!isLoading && sale && receiptData ? (
        <>
          <div className="m2-receipt__card">
            <div className="m2-receipt__head">
              <div>
                <p className="m2-receipt__biz">{receiptData.business.name}</p>
                {receiptData.business.rif ? (
                  <p className="m2-meta">RIF: {receiptData.business.rif}</p>
                ) : null}
                {receiptData.business.phone ? (
                  <p className="m2-meta">Tel: {receiptData.business.phone}</p>
                ) : null}
              </div>
              <div className="m2-receipt__doc">
                <span className="m2-badge">{receiptDocLabel(sale.docType)}</span>
                <strong>{receiptData.docNumber}</strong>
                <span className="m2-meta">{formatShortDate(sale.createdAt)}</span>
              </div>
            </div>

            <div className="m2-receipt__row">
              <span>Cliente</span>
              <strong>{sale.customerName}</strong>
            </div>
            {sale.customerDoc ? (
              <div className="m2-receipt__row">
                <span>Documento</span>
                <span>{sale.customerDoc}</span>
              </div>
            ) : null}
            <div className="m2-receipt__row">
              <span>Condición</span>
              <span>{sale.paymentType === 'CREDITO' ? 'Crédito' : 'Contado'}</span>
            </div>
            {sale.controlNumber ? (
              <div className="m2-receipt__row">
                <span>Nro. de control</span>
                <span>{sale.controlNumber}</span>
              </div>
            ) : null}

            <div className="m2-receipt__items">
              {sale.items.length === 0 ? (
                <p className="m2-meta">Sin artículos detallados.</p>
              ) : (
                sale.items.map((item) => (
                  <div key={item.id} className="m2-receipt__item">
                    <div className="m2-receipt__item-name">{item.name}</div>
                    <div className="m2-receipt__item-line">
                      <span>
                        {item.quantity} × {formatUsd(item.unitPriceUsd)}
                      </span>
                      <strong>{formatUsd(item.totalUsd)}</strong>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="m2-receipt__totals">
              <div className="m2-receipt__row">
                <span>Subtotal</span>
                <span>{formatUsd(sale.subtotalUsd || sale.totalUsd)}</span>
              </div>
              {sale.discountUsd > 0 ? (
                <div className="m2-receipt__row m2-tone-down">
                  <span>
                    Descuento{sale.discountPercent > 0 ? ` (${sale.discountPercent}%)` : ''}
                  </span>
                  <span>− {formatUsd(sale.discountUsd)}</span>
                </div>
              ) : null}
              {sale.taxUsd > 0 ? (
                <div className="m2-receipt__row">
                  <span>IVA</span>
                  <span>{formatUsd(sale.taxUsd)}</span>
                </div>
              ) : null}
              {sale.igtfUsd > 0 ? (
                <div className="m2-receipt__row">
                  <span>IGTF</span>
                  <span>{formatUsd(sale.igtfUsd)}</span>
                </div>
              ) : null}
              {sale.surchargeUsd > 0 ? (
                <div className="m2-receipt__row">
                  <span>Cargo adicional{sale.surchargeReason ? ` (${sale.surchargeReason})` : ''}</span>
                  <span>{formatUsd(sale.surchargeUsd)}</span>
                </div>
              ) : null}
              <div className="m2-receipt__row m2-receipt__row--total">
                <span>Total</span>
                <span>{formatBs(sale.totalVes)}</span>
              </div>
              <div className="m2-receipt__row">
                <span>En dólares</span>
                <span>{formatUsd(sale.totalUsd)}</span>
              </div>
              <div className="m2-receipt__row">
                <span>Tasa</span>
                <span>
                  {sale.exchangeRate.toLocaleString('es-VE', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2
                  })}{' '}
                  Bs./$
                </span>
              </div>
            </div>

            {sale.payments.length > 0 ? (
              <div className="m2-receipt__payments">
                <p className="m2-field__label">Formas de pago</p>
                {sale.payments.map((payment, index) => (
                  <div key={index} className="m2-receipt__row">
                    <span>{payment.method}</span>
                    <span>{formatUsd(payment.amountUsd)}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {sale.notes ? <p className="m2-meta">{sale.notes}</p> : null}

            {qrDataUrl ? (
              <div className="m2-receipt__qr">
                <img
                  src={qrDataUrl}
                  alt="Código QR para verificar el comprobante"
                  width={176}
                  height={176}
                />
                <span>Escanea para verificar tu comprobante</span>
              </div>
            ) : null}

            <p className="m2-receipt__foot">¡Gracias por su compra!</p>
          </div>

          <div className="m2-receipt__actions">
            <button
              type="button"
              className="m2-btn m2-btn--green"
              onClick={() => void onWhatsAppPdf()}
              disabled={isSharingWhatsApp}
            >
              <MessageCircle size={19} strokeWidth={2.3} aria-hidden="true" />
              {isSharingWhatsApp ? 'Preparando…' : 'WhatsApp'}
            </button>
            <button type="button" className="m2-btn" onClick={onPrint}>
              <Printer size={19} strokeWidth={2.3} aria-hidden="true" />
              Imprimir
            </button>
            <button type="button" className="m2-btn" onClick={() => void onCopyLink()}>
              <Link2 size={19} strokeWidth={2.3} aria-hidden="true" />
              Enlace
            </button>
          </div>
        </>
      ) : null}

      <button
        type="button"
        className="m2-btn m2-btn--block"
        onClick={() => navigate('/movil2')}
      >
        Ir al menú principal
      </button>

      <M2Toast message={message} />
    </div>
  );
}
