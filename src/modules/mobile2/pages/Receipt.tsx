import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { FileDown, Link2, MessageCircle, Printer } from 'lucide-react';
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
import {
  downloadReceiptPdf,
  isWhatsAppCompatible,
  prepareReceiptShare,
  receiptLink,
  sharePreparedReceipt,
  type PreparedReceipt
} from '../receipt';
import {
  buildReceiptData,
  loadSale,
  lookupCustomerPhone,
  type SaleDetail
} from '../saleReceipt';

export function Mobile2Receipt() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const backTo = (location.state as { from?: string } | null)?.from || '/movil2/vender';
  const { message, show } = useToast();

  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [preparedShare, setPreparedShare] = useState<PreparedReceipt | null>(null);
  const [resolvedPhone, setResolvedPhone] = useState('');
  const [isPreparingWhatsApp, setIsPreparingWhatsApp] = useState(true);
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

  const receiptData: ReceiptData | null = useMemo(
    () => (sale ? buildReceiptData(sale) : null),
    [sale]
  );

  const onPrint = () => {
    if (!receiptData) return;
    printReceipt(receiptData, '80mm').catch((error: Error) =>
      show(error?.message || 'No se pudo abrir la impresión.')
    );
  };

  const onDownloadPdf = async () => {
    if (!receiptData) return;
    try {
      await downloadReceiptPdf(receiptData);
      show('PDF descargado.');
    } catch (error: any) {
      show(error?.message || 'No se pudo descargar el PDF.');
    }
  };

  // Deja el PDF y el teléfono listos antes del clic para que el menú nativo
  // reciba el archivo adjunto junto al saludo y el agradecimiento.
  useEffect(() => {
    if (!receiptData || !sale) {
      setPreparedShare(null);
      setResolvedPhone('');
      setIsPreparingWhatsApp(false);
      return;
    }
    let active = true;
    setIsPreparingWhatsApp(true);
    setPreparedShare(null);
    (async () => {
      try {
        const phone = await lookupCustomerPhone({
          customerId: sale.customerId,
          customerName: sale.customerName,
          customerDoc: sale.customerDoc,
          fallbackPhone: sale.customerPhone
        });
        if (!active) return;
        setResolvedPhone(phone);
        if (phone.trim() && isWhatsAppCompatible(phone)) {
          const prepared = await prepareReceiptShare(receiptData, receiptLink(receiptData.saleId));
          if (active) setPreparedShare(prepared);
        }
      } catch {
        if (active) setPreparedShare(null);
      } finally {
        if (active) setIsPreparingWhatsApp(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [receiptData, sale]);

  const onWhatsAppPdf = async () => {
    if (!sale || isSharingWhatsApp || isPreparingWhatsApp) return;
    if (!resolvedPhone.trim()) {
      show('El cliente no tiene teléfono registrado en la base de datos.');
      return;
    }
    if (!isWhatsAppCompatible(resolvedPhone)) {
      show('El teléfono del cliente no es compatible con WhatsApp.');
      return;
    }
    if (!preparedShare) {
      show('No se pudo preparar el PDF del recibo.');
      return;
    }
    setIsSharingWhatsApp(true);
    try {
      const result = sharePreparedReceipt(preparedShare, resolvedPhone);
      show(
        result === 'whatsapp'
          ? 'WhatsApp del cliente abierto con el PDF almacenado.'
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
      <M2PageHead title="Recibo" onBack={() => navigate(backTo)} />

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

          <div className="m2-receipt__actions m2-receipt__actions--4">
            <button
              type="button"
              className="m2-btn m2-btn--green"
              onClick={() => void onWhatsAppPdf()}
              disabled={isPreparingWhatsApp || isSharingWhatsApp}
            >
              <MessageCircle size={19} strokeWidth={2.3} aria-hidden="true" />
              {isPreparingWhatsApp
                ? 'Preparando…'
                : isSharingWhatsApp
                  ? 'Enviando…'
                  : 'WhatsApp'}
            </button>
            <button type="button" className="m2-btn" onClick={() => void onDownloadPdf()}>
              <FileDown size={19} strokeWidth={2.3} aria-hidden="true" />
              PDF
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
