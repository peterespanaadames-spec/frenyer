import { useState, useEffect, useMemo, useDeferredValue } from 'react';
import {
  Search,
  ShoppingCart,
  Plus,
  Trash2,
  X,
  CreditCard,
  CheckCircle,
  Clock,
  Printer,
  ArrowLeft,
  Banknote,
  Building,
  User,
  Phone,
  Mail,
  MapPin,
  FileText,
  Percent,
  Check,
  Tag,
  AlertCircle,
  UserPlus,
  Users,
  RefreshCw
} from 'lucide-react';
import { Card } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { CedulaLookupButton } from '../../../components/ui/CedulaLookupButton';
import { buildCedulaLocationText, isConsultaDocType, useCedulaAutofill } from '../../../lib/cedulaLookup';
import { ConfirmationDialog } from '../../../components/mobile/ConfirmationDialog';
import { Badge } from '../../../components/ui/Badge';
import { getActiveExchangeRate, setActiveExchangeRate, convertUSDtoVES, formatUSD, formatVES } from '../../../lib/currency';
import {
  fetchProductsFromSupabase,
  fetchCustomersFromSupabase,
  createCustomerInSupabase,
  recordSaleInSupabase,
  fetchBankAccountsFromSupabase,
  createProductInSupabase,
  fetchParkedInvoicesFromSupabase,
  createParkedInvoiceInSupabase,
  deleteParkedInvoiceFromSupabase
} from '../../../lib/supabase/db';
import { MobileSearchBar } from '../../../components/mobile/MobileSearchBar';
import { BarcodeScanner } from '../../../components/scanner/BarcodeScanner';
import { codeMatches } from '../../../lib/barcode/codeMatching';
import type { DetectedCode } from '../../../lib/barcode/scanner';
import { authenticatedFetch } from '../../../lib/supabase/api';
import { getBusinessProfile } from '../../../lib/businessProfile';
import { getPrintSettings } from '../../../lib/printSettings';
import { ReceiptPrintButtons } from '../../../components/print/ReceiptPrintButtons';
import { ReceiptIntegrityBadge } from '../../../components/print/ReceiptIntegrityBadge';
import type { ReceiptData } from '../../../lib/receiptPrint';
import { isDecimalUnit, roundQuantity3, parseQuantity3Input } from '../../../lib/inventory/units';
import {
  BASE_PER_UNIT,
  fromBaseUnits,
  inferMeasureType,
  normalizeMeasureType,
  toBaseUnits,
  formatBaseQuantity,
  type MeasureType
} from '../../../lib/inventory/measure';
import { QuantityModal } from '../../../components/modals/QuantityModal';

/**
 * Rotación real por SKU: unidades vendidas en las últimas 300 ventas
 * COMPLETADAS del inquilino activo. La consulta vive en el servidor
 * (GET /api/sales/rotation): el navegador NUNCA consulta Supabase
 * directo — regla de dominio del sistema.
 */
async function fetchPosProductRotation(): Promise<Record<string, number>> {
  try {
    const res = await authenticatedFetch('/api/sales/rotation');
    if (!res.ok) return {};
    const json = await res.json();
    return (json?.data as Record<string, number>) || {};
  } catch (err) {
    console.warn('Rotación de ventas no disponible por error de red:', err);
    return {};
  }
}

// Paleta corporativa del flujo de venta (antracita + acento amarillo)
const PAYMENT_PALETTE = {
  anthracite: '#2D2E32',
  ink: '#111827',
  inkBody: '#1F2937',
  yellow: '#FFF275',
  yellowAlt: '#FDF06F',
  canvas: '#F8F9FA',
  card: '#FAFAFA',
  border: '#E5E7EB',
  secondaryBorder: '#E2E8F0',
  muted: '#6B7280',
  success: '#15803D',
  danger: '#DC2626',
  pill: 9999
} as const;

type PriceMode = 'menor' | 'mayor' | 'personalizado';

interface CartItem {
  id: string;
  sku: string;
  name: string;
  priceUSD: number;
  /** Precio base por menor del producto al agregarlo. */
  priceMinor?: number;
  /** Precio al mayor configurado (si es 0 se usa el de menor). */
  priceWholesale?: number;
  /** Último precio personalizado usado. */
  priceCustom?: number;
  /** Texto tal cual se escribe en el campo personalizado. */
  priceCustomText?: string;
  priceMode?: PriceMode;
  quantity: number;
  image?: string;
  stock: number;
  /** Unidad de venta (Kilogramo/Metro admiten cantidades decimales). */
  unit?: string;
  /** Tipo de medida fraccionada: UNIDAD, PESO o VOLUMEN. */
  measureType?: MeasureType;
  /** Existencia en unidad mínima (g/ml/unidades) cuando la migración 0048 está aplicada. */
  stockBase?: number;
}

interface PosProduct {
  sku: string;
  name: string;
  category: string;
  priceUSD: number;
  priceWholesaleUSD: number;
  priceCustomUSD: number;
  stock: number;
  stockBase?: number;
  measureType?: MeasureType;
  image?: string;
  unit?: string;
  barcode?: string;
}

interface ParkedInvoice {
  id: string;
  clientName: string;
  clientRif: string;
  clientPhone?: string;
  clientAddress?: string;
  items: CartItem[];
  totalUSD: number;
  createdAt: string;
}

interface Customer {
  id?: string;
  rif: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
}

interface PaymentEntry {
  id: string;
  method: string;
  amountUSD: number;
  amountVES: number;
  bank_account_id?: string;
  /** Abono cubierto con el saldo a favor del cliente (no entra a banco). */
  isCustomerAdvance?: boolean;
}

interface CustomerAdvance {
  id: string;
  customerId: string;
  customerName: string;
  docNumber: string;
  balanceUsd: number;
}

const CUSTOMER_ADVANCE_METHOD_ID = '__CUSTOMER_ADVANCE__';

/**
 * Stock y tope de cantidad de un ítem de Venta Libre: 12 unidades.
 * No es inventario real; se asigna este valor para que el producto libre
 * quede registrado con 12 unidades y no con un stock ficticio de 9999.
 */
const FREE_ITEM_MAX_QTY = 12;
const FREE_ITEM_STOCK = FREE_ITEM_MAX_QTY;

/** Un ítem de venta libre se identifica por su SKU «VL-» (y el stock legado 9999). */
function isFreeItem(item: CartItem): boolean {
  return String(item.sku).startsWith('VL-') || item.stock >= 9999;
}

/** Tipo de medida de un producto o línea del carrito (PESO/VOLUMEN/UNIDAD). */
function measureTypeOf(item: { measureType?: MeasureType; unit?: string }): MeasureType {
  return item.measureType ?? inferMeasureType(item.unit);
}

/** Existencia disponible expresada en unidad mínima (g, ml o unidades). */
function availableBaseOf(item: { stockBase?: number; stock: number; measureType?: MeasureType; unit?: string }): number {
  if (item.stockBase !== undefined && item.stockBase !== null && Number.isFinite(Number(item.stockBase))) {
    return Math.max(0, Math.round(Number(item.stockBase)));
  }
  return Math.max(0, toBaseUnits(Number(item.stock) || 0, measureTypeOf(item)));
}

async function getNextDocumentNumber(type: 'FACTURA' | 'NOTA'): Promise<string> {
  const res = await authenticatedFetch(`/api/sales/last-doc-number?type=${type}`);
  const json = await res.json();

  if (!json.success) {
    throw new Error(json.error || 'No se pudo consultar el correlativo en Supabase.');
  }

  const lastNumber = json.data?.doc_number;
  if (!lastNumber) {
    return '00000001';
  }

  const digits = String(lastNumber).match(/\d+/);
  if (!digits) {
    throw new Error('No se pudo determinar el siguiente correlativo de ventas.');
  }

  return String(Number(digits[0]) + 1).padStart(8, '0');
}

const POS_CATALOG_PAGE_SIZE = 40;

export function Sales() {
  const [catalog, setCatalog] = useState<PosProduct[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [catalogVisibleLimit, setCatalogVisibleLimit] = useState(POS_CATALOG_PAGE_SIZE);
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState('Todas');
  const [activeRate, setActiveRate] = useState(() => getActiveExchangeRate());
  const [toast, setToast] = useState<{ message: string; type?: 'success' | 'info' } | null>(null);

  // Parked Invoices
  const [parkedInvoices, setParkedInvoices] = useState<ParkedInvoice[]>([]);
  const [isParkedModalOpen, setIsParkedModalOpen] = useState(false);
  // Búsqueda de facturas en espera por nombre del cliente o número de control
  const [parkedSearch, setParkedSearch] = useState('');

  // Modal: Alerta de Producto sin Stock
  const [stockAlertModal, setStockAlertModal] = useState<{
    isOpen: boolean;
    productName: string;
    sku?: string;
    availableStock: number;
    message?: string;
  }>({
    isOpen: false,
    productName: '',
    sku: '',
    availableStock: 0,
    message: ''
  });

  // Modal de cantidad exacta para productos fraccionados (kg/g, L/ml)
  const [quantityModalSku, setQuantityModalSku] = useState<string | null>(null);

  // Free item creation modal
  const [isFreeItemOpen, setIsFreeItemOpen] = useState(false);
  const [freeItemName, setFreeItemName] = useState('Venta Libre / Ítem Abierto');
  const [freeItemPriceUSD, setFreeItemPriceUSD] = useState('');
  const [freeItemQuantity, setFreeItemQuantity] = useState('1');

  // Checkout Stepper State (null if in POS grid, 1 | 2 | 3 when checking out)
  const [checkoutStep, setCheckoutStep] = useState<number | null>(null);
  const [isSubmittingSale, setIsSubmittingSale] = useState(false);

  // Step 1: Customer Data
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [dbAccounts, setDbAccounts] = useState<any[]>([]);
  const [customerAdvances, setCustomerAdvances] = useState<CustomerAdvance[]>([]);
  // Rotación real por SKU (unidades vendidas en ventas COMPLETADAS)
  const [productRotation, setProductRotation] = useState<Record<string, number>>({});
  const [customerSearch, setCustomerSearch] = useState('');
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const [clientRif, setClientRif] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [clientAddress, setClientAddress] = useState('');

  // Modal: Nuevo Cliente en Ventas Flash
  const [isNewCustomerModalOpen, setIsNewCustomerModalOpen] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerDocType, setNewCustomerDocType] = useState('Natural (V / E)');
  const [newCustomerDocNumber, setNewCustomerDocNumber] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCustomerEmail, setNewCustomerEmail] = useState('');
  const [newCustomerCreditLimit, setNewCustomerCreditLimit] = useState('0');
  const [newCustomerAddress, setNewCustomerAddress] = useState('');
  const [isSavingCustomer, setIsSavingCustomer] = useState(false);

  // Consulta de cédula: coloca nombres, RIF y ubicación en los campos (editables).
  const applyClientFieldsCedula = useCedulaAutofill((m) => showToast(m, 'info'));
  const applyNewCustomerCedula = useCedulaAutofill((m) => showToast(m, 'info'));

  const handleOpenNewCustomerModal = () => {
    setNewCustomerName('');
    setNewCustomerDocType('Natural (V / E)');
    setNewCustomerDocNumber('');
    setNewCustomerPhone('');
    setNewCustomerEmail('');
    setNewCustomerCreditLimit('0');
    setNewCustomerAddress('');
    setIsNewCustomerModalOpen(true);
  };

  // Cliente sugerido tras una consulta de cédula que no existe en la base
  // de clientes: se pregunta al usuario si desea guardarlo.
  const [pendingCustomerSuggestion, setPendingCustomerSuggestion] = useState<{
    doc: string;
    name: string;
    address: string;
    phone: string;
  } | null>(null);
  const [isSavingSuggestedCustomer, setIsSavingSuggestedCustomer] = useState(false);

  // Sugerencia de guardado que se ofrece al confirmar los datos del cliente
  // (después de la dirección), no apenas se consulta la cédula.
  const [customerSaveSuggestion, setCustomerSaveSuggestion] = useState<{
    doc: string;
    name: string;
    address: string;
    phone: string;
  } | null>(null);

  /** Normaliza documentos (quita espacios, puntos y guiones) para comparar. */
  const normalizeDocForMatch = (value: string) => value.trim().toUpperCase().replace(/[\s.\-–]/g, '');
  /** ¿Existe ya un cliente registrado con este documento? */
  const findCustomerByDoc = (doc: string) => {
    const target = normalizeDocForMatch(doc);
    if (!target) return undefined;
    return customers.find((c) => {
      const cust = normalizeDocForMatch(c.rif);
      if (!cust) return false;
      // Coincidencia directa o por RIF de persona natural (cédula + dígito verificador)
      return cust === target || cust.replace(/^[VE]/, '') === target.replace(/^[VE]/, '');
    });
  };

  /** Después de autocompletar por cédula: revisa la base de clientes y,
   * si la persona no está registrada, pregunta si desea guardarla. */
  const checkCustomerAfterCedulaLookup = (doc: string, name: string, address: string) => {
    setCustomerSaveSuggestion(null);
    const existing = findCustomerByDoc(doc);
    if (existing) {
      // La cédula ya es un cliente registrado: el nombre y los datos de la
      // base interna tienen prioridad sobre el registro público.
      setClientName(existing.name);
      if (existing.phone) setClientPhone(existing.phone);
      if (existing.email) setClientEmail(existing.email);
      if (existing.address) setClientAddress(existing.address);
      showToast(`Cliente registrado: ${existing.name}.`);
      return;
    }
    // No se muestra todavía: se ofrece guardar al confirmar los datos,
    // cuando el usuario ya revisó o cargó la dirección.
    setCustomerSaveSuggestion({
      doc: doc.trim(),
      name: name.trim(),
      address: address.trim(),
      phone: clientPhone.trim()
    });
  };

  /** Al pulsar «Confirmar Datos»: ofrece guardar al cliente (si aplica) y avanza. */
  const handleConfirmClientData = () => {
    const suggestion = customerSaveSuggestion;
    if (
      suggestion &&
      clientName.trim() &&
      normalizeDocForMatch(clientRif) === normalizeDocForMatch(suggestion.doc)
    ) {
      setPendingCustomerSuggestion({
        doc: clientRif.trim() || suggestion.doc,
        name: clientName.trim() || suggestion.name,
        address: clientAddress.trim() || suggestion.address,
        phone: clientPhone.trim() || suggestion.phone
      });
    }
    setCustomerSaveSuggestion(null);
    setCheckoutStep(2);
  };

  const handleSaveSuggestedCustomer = async () => {
    const suggestion = pendingCustomerSuggestion;
    if (!suggestion || !suggestion.name || !suggestion.doc) {
      setPendingCustomerSuggestion(null);
      return;
    }
    setIsSavingSuggestedCustomer(true);
    try {
      const nextNum = customers.length + 1;
      const created = await createCustomerInSupabase({
        code: `CLI-${nextNum.toString().padStart(4, '0')}`,
        name: suggestion.name,
        doc_type: 'Natural (V / E)',
        doc_number: suggestion.doc,
        phone: suggestion.phone,
        email: '',
        credit_limit: 0,
        address: suggestion.address,
        status: 'Activo',
        orders_count: 0,
        total_spent_usd: 0,
        last_order_date: new Date().toISOString()
      });
      if (created) {
        const newCust: Customer = {
          id: created.id,
          rif: created.doc_number,
          name: created.name,
          phone: created.phone,
          email: created.email,
          address: created.address
        };
        setCustomers((prev) => [newCust, ...prev]);
        showToast(`Cliente ${created.name} guardado en la base de clientes.`);
      } else {
        showToast('No se pudo guardar el cliente en la base de datos.', 'info');
      }
    } finally {
      setIsSavingSuggestedCustomer(false);
      setPendingCustomerSuggestion(null);
    }
  };

  const handleSaveNewCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCustomerName.trim() || !newCustomerDocNumber.trim()) {
      showToast('Por favor ingresa el nombre y la cédula o RIF.', 'info');
      return;
    }

    setIsSavingCustomer(true);
    try {
      const nextNum = customers.length + 1;
      const created = await createCustomerInSupabase({
        code: `CLI-${nextNum.toString().padStart(4, '0')}`,
        name: newCustomerName.trim(),
        doc_type: newCustomerDocType,
        doc_number: newCustomerDocNumber.trim(),
        phone: newCustomerPhone.trim(),
        email: newCustomerEmail.trim(),
        credit_limit: parseFloat(newCustomerCreditLimit) || 0,
        address: newCustomerAddress.trim(),
        status: 'Activo',
        orders_count: 0,
        total_spent_usd: 0,
        last_order_date: new Date().toISOString()
      });

      if (created) {
        const newCust: Customer = {
          id: created.id,
          rif: created.doc_number,
          name: created.name,
          phone: created.phone,
          email: created.email,
          address: created.address
        };
        setCustomers((prev) => [newCust, ...prev]);

        // Auto-select newly created customer for the current active sale
        setClientRif(created.doc_number);
        setClientName(created.name);
        if (created.phone) setClientPhone(created.phone);
        if (created.email) setClientEmail(created.email);
        if (created.address) setClientAddress(created.address);
        // Ya quedó registrado: no hace falta ofrecer guardarlo otra vez.
        setCustomerSaveSuggestion(null);

        showToast(`Cliente ${created.name} registrado y seleccionado.`);
        setIsNewCustomerModalOpen(false);
      } else {
        showToast('Error al registrar cliente.', 'info');
      }
    } catch (err: any) {
      showToast(err?.message || 'Error de conexión', 'info');
    } finally {
      setIsSavingCustomer(false);
    }
  };

  // Step 2: Payment Methods & Toggles
  const [paymentType, setPaymentType] = useState<'CONTADO' | 'CREDITO'>('CONTADO');
  const [discountPercent, setDiscountPercent] = useState(0);
  // Check que habilita el descuento; al desmarcarlo se limpia el porcentaje.
  const [discountEnabled, setDiscountEnabled] = useState(false);
  // Texto tal como se escribe: permite "7." y "7.5" sin que el input numérico
  // recorte el punto decimal al re-renderizar.
  const [discountPercentText, setDiscountPercentText] = useState('');
  // Cargo adicional escrito en caja: motivo y monto (USD).
  const [surchargeEnabled, setSurchargeEnabled] = useState(false);
  const [surchargeReason, setSurchargeReason] = useState('');
  const [surchargeAmountUSD, setSurchargeAmountUSD] = useState('');
  const [isTaxSubject, setIsTaxSubject] = useState(false);
  const [isIgtfApplied, setIsIgtfApplied] = useState(false);
  const [payments, setPayments] = useState<PaymentEntry[]>([]);
  const [currentPaymentMethod, setCurrentPaymentMethod] = useState('');
  const [currentPaymentAmountUSD, setCurrentPaymentAmountUSD] = useState('');
  const [currentPaymentAmountVES, setCurrentPaymentAmountVES] = useState('');

  // Abono inicial de capital para Cuentas por Cobrar (Crédito)
  const [hasInitialCapitalDownPayment, setHasInitialCapitalDownPayment] = useState(false);
  const [initialCapitalBankId, setInitialCapitalBankId] = useState('');
  const [initialCapitalAmountUSD, setInitialCapitalAmountUSD] = useState('');
  const [initialCapitalAmountVES, setInitialCapitalAmountVES] = useState('');
  const [initialCapitalReference, setInitialCapitalReference] = useState('');

  // Anticipos del cliente cuya cédula coincide con la venta (método «Saldo Cliente»).
  const matchingCustomerAdvances = (() => {
    const target = normalizeDocForMatch(clientRif);
    if (!target) return [] as CustomerAdvance[];
    return customerAdvances.filter((advance) => {
      const advDoc = normalizeDocForMatch(advance.docNumber);
      if (!advDoc) return false;
      return advDoc === target || advDoc.replace(/^[VE]/, '') === target.replace(/^[VE]/, '');
    });
  })();
  const customerAdvanceAvailableUSD =
    Math.round(matchingCustomerAdvances.reduce((sum, advance) => sum + advance.balanceUsd, 0) * 100) / 100;
  const hasCustomerAdvance = customerAdvanceAvailableUSD > 0.005;
  const advanceUsedUSD =
    Math.round(
      payments
        .filter((payment) => payment.isCustomerAdvance)
        .reduce((sum, payment) => sum + payment.amountUSD, 0) * 100
    ) / 100;
  const advanceRemainingUSD = Math.max(
    0,
    Math.round((customerAdvanceAvailableUSD - advanceUsedUSD) * 100) / 100
  );

  // Si el cliente cambia o se queda sin saldo, se retiran los abonos de Saldo Cliente.
  useEffect(() => {
    if (hasCustomerAdvance) return;
    setPayments((prev) => {
      if (!prev.some((payment) => payment.isCustomerAdvance)) return prev;
      return prev.filter((payment) => !payment.isCustomerAdvance);
    });
    setCurrentPaymentMethod((prev) =>
      prev === CUSTOMER_ADVANCE_METHOD_ID ? (dbAccounts[0]?.id || '') : prev
    );
  }, [hasCustomerAdvance, dbAccounts]);

  // Sin cuentas bancarias registradas, el Saldo Cliente queda seleccionado solo.
  useEffect(() => {
    if (!hasCustomerAdvance || dbAccounts.length > 0 || currentPaymentMethod) return;
    setCurrentPaymentMethod(CUSTOMER_ADVANCE_METHOD_ID);
    setIsIgtfApplied(false);
  }, [hasCustomerAdvance, dbAccounts.length, currentPaymentMethod]);

  // Step 3: Document Type & Emission
  const [documentType, setDocumentType] = useState<'FACTURA' | 'NOTA' | 'ESPERA'>('FACTURA');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [observations, setObservations] = useState('');

  // Print view state
  const [printDocument, setPrintDocument] = useState<{
    docType: 'FACTURA' | 'NOTA';
    correlative: string;
    date: string;
    client: { name: string; rif: string; address?: string; phone?: string };
    items: CartItem[];
    subtotalUSD: number;
    subtotalVES: number;
    totalUSD: number;
    totalVES: number;
    rate: number;
    paymentMethod: string;
    discountPercent?: number;
    discountUSD?: number;
    surchargeUSD?: number;
    surchargeReason?: string;
    taxUSD?: number;
    igtfUSD?: number;
    saleId?: string;
    controlNumber?: string;
    paymentCondition?: string;
    currencyLabel?: string;
    issuedAt?: string;
    assignedAt?: string;
    integrityHash?: string;
    previousHash?: string;
    chainSeq?: number | null;
    payments?: Array<{ method: string; amountUSD: number; amountVES: number }>;
  } | null>(null);

  // Fetch real products, customers, bank accounts, BCV rate, and next correlative from Supabase
  const loadSupabaseData = async (options?: { skipCorrelative?: boolean }) => {
    // Rotación de ventas en segundo plano (no bloquea la apertura del POS)
    fetchPosProductRotation()
      .then(rotationMap => setProductRotation(rotationMap))
      .catch(() => {});

    const ts = Date.now();

    // La tasa se resuelve en segundo plano: si el servicio tarda o falla no bloquea el catálogo.
    fetch(`/api/bcv/rates?t=${ts}`)
      .then(r => (r.ok ? r.json() : null))
      .then((bcvRes) => {
        if (!bcvRes) return;
        const rateVal = Number(bcvRes.appliedRate) || Number(bcvRes.usdRate) || Number(bcvRes.currentRate);
        if (rateVal && rateVal > 0) {
          setActiveRate(rateVal);
          setActiveExchangeRate(rateVal);
        }
      })
      .catch(() => {});

    const [dbProds, dbCusts, accountsRes, dbParked, advancesRes] = await Promise.all([
      fetchProductsFromSupabase(),
      fetchCustomersFromSupabase(),
      authenticatedFetch(`/api/bank-accounts?t=${ts}`).then(async (r) => {
        return r.json();
      }).catch(async (e) => {
        console.error('accountsRes error:', e);
        return await fetchBankAccountsFromSupabase();
      }),
      fetchParkedInvoicesFromSupabase(),
      authenticatedFetch(`/api/customer-advances?t=${ts}`)
        .then(async (r) => {
          const json = await r.json().catch(() => null);
          return json && json.success !== false ? json : null;
        })
        .catch(() => null)
    ]);

    setCatalog((dbProds || []).map(p => ({
        sku: p.sku,
        name: p.name,
        category: p.category || 'General',
        priceUSD: Number(p.price_usd) || 0,
        priceWholesaleUSD: Number(p.price_wholesale_usd) || 0,
        priceCustomUSD: Number(p.price_custom_usd) || 0,
        stock: Number(p.stock) || 0,
        stockBase:
          p.stock_base === undefined || p.stock_base === null
            ? undefined
            : Number(p.stock_base) || 0,
        measureType:
          inferMeasureType(p.unit) !== 'UNIDAD'
            ? inferMeasureType(p.unit)
            : normalizeMeasureType(p.measure_type),
        image: p.image_url,
        unit: p.unit || 'Unidad',
        barcode: p.barcode || ''
      })));

    setCustomers((dbCusts || []).map(c => ({
        id: c.id,
        rif: c.doc_number,
        name: c.name,
        phone: c.phone,
        email: c.email,
        address: c.address
      })));

    const advanceRows: any[] = Array.isArray(advancesRes?.data) ? advancesRes.data : [];
    setCustomerAdvances(
      advanceRows
        .filter((row) => row?.id && row.status !== 'ANULADO' && Number(row.balance_usd) > 0.005)
        .map((row) => ({
          id: String(row.id),
          customerId: String(row.customer_id || ''),
          customerName: row.customer_name || row.customers?.name || 'Cliente',
          docNumber: String(row.customers?.doc_number || ''),
          balanceUsd: Math.round((Number(row.balance_usd) || 0) * 100) / 100
        }))
    );

    // Facturas/pedidos en espera persistidos (sobreviven recargas y cierres)
    setParkedInvoices((dbParked || []).map(p => ({
        id: p.control_number,
        clientName: p.client_name || 'Cliente sin registrar',
        clientRif: p.client_rif || '',
        clientPhone: p.client_phone || '',
        clientAddress: p.client_address || '',
        items: Array.isArray(p.items) ? (p.items as CartItem[]) : [],
        totalUSD: Number(p.total_usd) || 0,
        createdAt: new Date(p.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      })));

    // Filter to only display Active accounts in Checkout Form Payment dropdowns
    let rawAccounts = accountsRes?.data || [];
    if (!rawAccounts || rawAccounts.length === 0) {
      const direct = await fetchBankAccountsFromSupabase();
      if (direct.success) {
        rawAccounts = direct.data;
      }
    }
    const activeAccs = (rawAccounts || []).filter((a: any) => a.status === 'Activo' || a.status === 'Habilitada' || !a.status);
    setDbAccounts(activeAccs);
    if (activeAccs.length > 0) {
      setInitialCapitalBankId(prev => prev || activeAccs[0].id);
      setCurrentPaymentMethod(prev => prev || activeAccs[0].id);
    }

    if (options?.skipCorrelative) return;
    try {
      setInvoiceNumber(
        documentType === 'ESPERA' ? '' : await getNextDocumentNumber(documentType)
      );
    } catch (error) {
      setInvoiceNumber('');
      showToast(
        error instanceof Error ? error.message : 'No se pudo consultar el correlativo en Supabase.',
        'info'
      );
    }
  };

  const updateCorrelativeForDocType = async (type: 'FACTURA' | 'NOTA') => {
    try {
      setInvoiceNumber(await getNextDocumentNumber(type));
    } catch (error) {
      setInvoiceNumber('');
      showToast(
        error instanceof Error ? error.message : 'No se pudo consultar el correlativo en Supabase.',
        'info'
      );
    }
  };

  // Listen to rate changes and load real data from Supabase
  useEffect(() => {
    const handleRate = (e: Event) => {
      const customEvent = e as CustomEvent<{ rate: number }>;
      if (customEvent.detail?.rate) {
        setActiveRate(customEvent.detail.rate);
      }
    };
    window.addEventListener('frenyer:rate-changed', handleRate);

    loadSupabaseData();

    return () => window.removeEventListener('frenyer:rate-changed', handleRate);
  }, []);

  const showToast = (message: string, type: 'success' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  // Categories list: 'Todas' + top 4 most sold categories by product rotation
  const categories = (() => {
    const counts: Record<string, number> = {};
    for (const p of catalog) {
      if (p.category) {
        counts[p.category] = (counts[p.category] || 0) + (productRotation[p.sku] || 0);
      }
    }
    const allCats = Array.from(new Set(catalog.map(p => p.category).filter(Boolean)));
    allCats.sort((a, b) => (counts[b] || 0) - (counts[a] || 0));
    return ['Todas', ...allCats.slice(0, 3)];
  })();

  // Cart operations
  const addToCart = (product: PosProduct) => {
    if (product.stock <= 0) {
      setStockAlertModal({
        isOpen: true,
        productName: product.name,
        sku: product.sku,
        availableStock: product.stock,
        message: `El producto "${product.name}" (SKU: ${product.sku}) no cuenta con stock disponible en inventario. No es posible agregarlo ni venderlo.`
      });
      showToast(`⚠️ Producto sin stock: ${product.name}`, 'info');
      return;
    }

    setCart(prev => {
      const existing = prev.find(item => item.sku === product.sku);
      if (existing) {
        if (existing.quantity >= product.stock) {
          setStockAlertModal({
            isOpen: true,
            productName: product.name,
            sku: product.sku,
            availableStock: product.stock,
            message: `Alcanzaste el límite de stock disponible (${product.stock} unidades) para "${product.name}".`
          });
          showToast(`⚠️ Stock máximo alcanzado para ${product.name}`, 'info');
          return prev;
        }
        return prev.map(item =>
          item.sku === product.sku ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [
        ...prev,
        {
          id: product.sku,
          sku: product.sku,
          name: product.name,
          priceUSD: product.priceUSD,
          priceMinor: product.priceUSD,
          priceWholesale: product.priceWholesaleUSD,
          priceCustom: product.priceCustomUSD > 0 ? product.priceCustomUSD : product.priceUSD,
          priceMode: 'menor',
          quantity: 1,
          stock: product.stock,
          stockBase: product.stockBase,
          measureType: product.measureType,
          unit: product.unit
        }
      ];
    });
  };

  /** Lectura del escáner: agrega el producto o deja el código en la búsqueda. */
  const handleScannedCode = (code: DetectedCode) => {
    const matches = catalog.filter((product) =>
      codeMatches(code.value, [product.barcode, product.sku])
    );
    if (matches.length === 1) {
      addToCart(matches[0]);
      showToast(`Producto escaneado: ${matches[0].name}.`);
      return;
    }
    setSearchTerm(code.value);
    showToast(
      matches.length > 1
        ? `${matches.length} productos coinciden con el código.`
        : 'Código no registrado. Búscalo por nombre o regístralo en Inventario.',
      'info'
    );
  };

  const updateQuantity = (sku: string, delta: number) => {
    setCart(prev =>
      prev
        .map(item => {
          if (item.sku === sku) {
            const currentQty = Number(item.quantity) || 1;
            // Venta libre: la cantidad máxima es el stock asignado (12).
            if (delta > 0 && isFreeItem(item) && currentQty >= FREE_ITEM_MAX_QTY) {
              showToast(
                `La cantidad máxima en Venta Libre es ${FREE_ITEM_MAX_QTY} unidades.`,
                'info'
              );
              return item;
            }
            // Kilogramo/Metro: cantidades con decimales a 2 casillas
            const newQty = isDecimalUnit(item.unit)
              ? roundQuantity3(currentQty + delta)
              : currentQty + delta;
            if (newQty > item.stock + 0.0001) {
              setStockAlertModal({
                isOpen: true,
                productName: item.name,
                sku: item.sku,
                availableStock: item.stock,
                message: `No se pueden agregar más unidades de "${item.name}". El stock máximo disponible en inventario es de ${item.stock} unidades.`
              });
              showToast(`⚠️ Stock insuficiente para ${item.name} (Disponible: ${item.stock})`, 'info');
              return item;
            }
            return { ...item, quantity: newQty };
          }
          return item;
        })
        .filter(item => (Number(item.quantity) || 0) > 0)
    );
  };

  /**
   * Aplica la cantidad exacta elegida en la pantalla de captura.
   * La base viene en unidad mínima (g/ml/mm) y la línea guarda la unidad mayor.
   * Si el producto aún no está en el carrito, se agrega desde el catálogo.
   */
  const applyExactQuantity = (sku: string, base: number) => {
    const cartItem = cart.find(item => item.sku === sku);
    const product = cartItem || catalog.find(p => p.sku === sku) || null;
    if (!product) {
      setQuantityModalSku(null);
      return;
    }
    const type = measureTypeOf(product);
    const available = availableBaseOf(product);
    const clamped = Math.min(Math.max(1, Math.round(base)), available);
    if (clamped < 1) {
      setQuantityModalSku(null);
      return;
    }
    const quantity = type === 'UNIDAD' ? clamped : fromBaseUnits(clamped, type);

    setCart(prev => {
      const exists = prev.some(item => item.sku === sku);
      if (exists) {
        return prev.map(item => (item.sku === sku ? { ...item, quantity } : item));
      }
      const catalogProduct = catalog.find(p => p.sku === sku);
      if (!catalogProduct) return prev;
      return [
        ...prev,
        {
          id: catalogProduct.sku,
          sku: catalogProduct.sku,
          name: catalogProduct.name,
          priceUSD: catalogProduct.priceUSD,
          priceMinor: catalogProduct.priceUSD,
          priceWholesale: catalogProduct.priceWholesaleUSD,
          priceCustom:
            catalogProduct.priceCustomUSD > 0 ? catalogProduct.priceCustomUSD : catalogProduct.priceUSD,
          priceMode: 'menor',
          quantity,
          stock: catalogProduct.stock,
          stockBase: catalogProduct.stockBase,
          measureType: catalogProduct.measureType,
          unit: catalogProduct.unit
        }
      ];
    });
    setQuantityModalSku(null);
  };

  const setManualQuantity = (sku: string, rawVal: string) => {
    setCart(prev =>
      prev.map(item => {
        if (item.sku === sku) {
          if (rawVal === '') {
            return { ...item, quantity: '' as any };
          }
          // Kilogramo/Metro: cantidades fraccionadas (ej. 0.5 kg, 1.25 m)
          if (isDecimalUnit(item.unit)) {
            const parsed = parseQuantity3Input(rawVal);
            if (parsed <= 0) {
              return { ...item, quantity: 0.01 };
            }
            if (parsed > item.stock + 0.0001) {
              setStockAlertModal({
                isOpen: true,
                productName: item.name,
                sku: item.sku,
                availableStock: item.stock,
                message: `No se pueden colocar ${parsed} ${item.unit?.toLowerCase()} de "${item.name}". El stock máximo disponible en inventario es de ${item.stock}.`
              });
              showToast(`⚠️ Stock máximo alcanzado (${item.stock}) para ${item.name}`, 'info');
              return { ...item, quantity: item.stock };
            }
            return { ...item, quantity: parsed };
          }
          const parsed = parseInt(rawVal, 10);
          if (isNaN(parsed)) {
            return item;
          }
          if (parsed <= 0) {
            return { ...item, quantity: 1 };
          }
          if (parsed > item.stock) {
            setStockAlertModal({
              isOpen: true,
              productName: item.name,
              sku: item.sku,
              availableStock: item.stock,
              message: `No se pueden colocar ${parsed} unidades de "${item.name}". El stock máximo disponible en inventario es de ${item.stock} unidades.`
            });
            showToast(`⚠️ Stock máximo alcanzado (${item.stock}) para ${item.name}`, 'info');
            return { ...item, quantity: item.stock };
          }
          return { ...item, quantity: parsed };
        }
        return item;
      })
    );
  };

  const handleQuantityBlur = (sku: string) => {
    setCart(prev =>
      prev.map(item => {
        if (item.sku === sku) {
          const qty = Number(item.quantity);
          if (!qty || isNaN(qty) || qty <= 0) {
            return { ...item, quantity: isDecimalUnit(item.unit) ? 0.01 : 1 };
          }
          if (qty > item.stock + 0.0001) {
            return { ...item, quantity: item.stock };
          }
          // Kilogramo/Metro conservan sus decimales; el resto es entero
          if (isDecimalUnit(item.unit)) {
            return { ...item, quantity: roundQuantity3(qty) };
          }
          return { ...item, quantity: Math.floor(qty) };
        }
        return item;
      })
    );
  };

  /** Cambia la línea del carrito entre precio por menor, al mayor o personalizado. */
  const setCartItemPriceMode = (sku: string, mode: PriceMode) => {
    setCart(prev =>
      prev.map(item => {
        if (item.sku !== sku) return item;
        const minor = Number(item.priceMinor ?? item.priceUSD) || 0;
        const wholesale = Number(item.priceWholesale ?? minor) || 0;
        const custom = Number(item.priceCustom ?? item.priceUSD) || 0;
        const next = mode === 'menor' ? minor : mode === 'mayor' ? (wholesale > 0 ? wholesale : minor) : custom;
        return {
          ...item,
          priceMode: mode,
          priceUSD: Math.round(next * 100) / 100,
          priceCustomText: mode === 'personalizado' ? String(custom) : item.priceCustomText
        };
      })
    );
  };

  /** Edita el precio personalizado de una línea sin perder lo que se escribe. */
  const setCartItemCustomPrice = (sku: string, text: string) => {
    const parsed = parseFloat(text);
    const value = isNaN(parsed) ? 0 : Math.max(0, Math.round(parsed * 100) / 100);
    setCart(prev =>
      prev.map(item =>
        item.sku === sku
          ? { ...item, priceMode: 'personalizado', priceCustom: value, priceCustomText: text, priceUSD: value }
          : item
      )
    );
  };

  const removeFromCart = (sku: string) => {
    setCart(prev => prev.filter(item => item.sku !== sku));
  };

  /** Limpia el formulario del cliente para iniciar una venta desde cero. */
  const resetCustomerForm = () => {
    setClientRif('');
    setClientName('');
    setClientPhone('');
    setClientEmail('');
    setClientAddress('');
    setCustomerSearch('');
    setIsCustomerDropdownOpen(false);
  };

  const clearCart = () => {
    setCart([]);
    resetCustomerForm();
  };

  // Add free item
  const handleAddFreeItem = (e: React.FormEvent) => {
    e.preventDefault();
    const price = parseFloat(freeItemPriceUSD);
    if (isNaN(price) || price <= 0) return;
    // El ítem de venta libre tiene stock de 12: la cantidad se limita a ese tope.
    const qty = Math.min(FREE_ITEM_MAX_QTY, Math.max(1, parseInt(freeItemQuantity) || 1));

    const sku = `VL-${Date.now().toString().slice(-4)}`;
    const cleanName = freeItemName.trim() || 'Venta Libre';
    setCart(prev => [
      ...prev,
      {
        id: sku,
        sku,
        name: cleanName,
        priceUSD: price,
        priceMinor: price,
        priceWholesale: price,
        priceCustom: price,
        priceMode: 'menor',
        quantity: qty,
        stock: FREE_ITEM_STOCK
      }
    ]);
    setIsFreeItemOpen(false);
    setFreeItemPriceUSD('');
    setFreeItemQuantity('1');
    showToast(`Ítem de venta libre agregado (${qty}x ${cleanName}).`);

    // Asegurar que el ítem de venta libre exista en el catálogo de Supabase si se factura
    createProductInSupabase({
      sku,
      name: cleanName,
      category: 'Venta Libre',
      cost_usd: 0,
      price_usd: price,
      stock: FREE_ITEM_STOCK,
      // El ítem de venta libre se crea igual que cualquier producto: aviso con stock mínimo 3
      min_stock: 3,
      unit: 'unidad',
      status: 'Activo'
    }).catch(() => {});
  };

  // Subtotal calculations
  const rawSubtotalUSD = cart.reduce((sum, item) => sum + item.priceUSD * (Number(item.quantity) || 0), 0);
  const discountAmountUSD = rawSubtotalUSD * (discountPercent / 100);
  const taxableBaseUSD = Math.max(0, rawSubtotalUSD - discountAmountUSD);
  const taxAmountUSD = isTaxSubject ? taxableBaseUSD * 0.16 : 0;
  const igtfAmountUSD = isIgtfApplied ? taxableBaseUSD * 0.03 : 0;
  const surchargeUSDNum = Math.max(0, Number(surchargeAmountUSD) || 0);
  const grandTotalUSD = Math.round((taxableBaseUSD + taxAmountUSD + igtfAmountUSD + surchargeUSDNum) * 100) / 100;
  const grandTotalVES = convertUSDtoVES(grandTotalUSD, activeRate);
  const cartUnitsCount = cart.reduce((acc, item) => acc + (Number(item.quantity) || 0), 0);

  // Recalcula el importe del abono pendiente cuando cambia el descuento, el
  // cargo adicional o los impuestos. Evita que el cobro quede desfasado.
  const updatePaymentAmountsForTotals = (opts?: {
    tax?: boolean;
    igtf?: boolean;
    discountPct?: number;
    surchargeUSD?: number;
    accOverride?: typeof dbAccounts[0];
  }) => {
    const discountPct = opts?.discountPct ?? discountPercent;
    const surcharge = opts?.surchargeUSD ?? surchargeUSDNum;
    const newTaxSubject = opts?.tax ?? isTaxSubject;
    const newIgtfApplied = opts?.igtf ?? isIgtfApplied;

    const newDiscountUSD = rawSubtotalUSD * (discountPct / 100);
    const newBaseUSD = Math.max(0, rawSubtotalUSD - newDiscountUSD);
    const newTaxAmountUSD = newTaxSubject ? newBaseUSD * 0.16 : 0;
    const newIgtfAmountUSD = newIgtfApplied ? newBaseUSD * 0.03 : 0;
    const newGrandTotalUSD = Math.round((newBaseUSD + newTaxAmountUSD + newIgtfAmountUSD + surcharge) * 100) / 100;

    // Calculate remaining difference after previously confirmed abonos
    const currentPaid = Math.round(payments.reduce((sum, p) => sum + p.amountUSD, 0) * 100) / 100;
    const newRemainingUSD = Math.max(0, Math.round((newGrandTotalUSD - currentPaid) * 100) / 100);

    if (currentPaymentMethod === CUSTOMER_ADVANCE_METHOD_ID && hasCustomerAdvance) {
      const applyUSD = Math.min(newRemainingUSD, advanceRemainingUSD);
      setCurrentPaymentAmountUSD(applyUSD.toFixed(2));
      setCurrentPaymentAmountVES(convertUSDtoVES(applyUSD, activeRate).toFixed(2));
      return;
    }

    const acc = opts?.accOverride || dbAccounts.find(a => a.id === currentPaymentMethod) || dbAccounts[0] || {
      id: 'ACC-CASH-DEFAULT',
      bank_name: 'Efectivo / Caja Mostrador',
      currency: 'USD'
    };
    const isVES = acc.currency === 'VES';
    const newRemainingVES = convertUSDtoVES(newRemainingUSD, activeRate);

    if (isVES) {
      setCurrentPaymentAmountVES(newRemainingVES.toFixed(2));
      setCurrentPaymentAmountUSD(newRemainingUSD.toFixed(2));
    } else {
      setCurrentPaymentAmountUSD(newRemainingUSD.toFixed(2));
      setCurrentPaymentAmountVES(newRemainingVES.toFixed(2));
    }
  };

  // Initialize payment entry when entering step 2
  const startCheckout = () => {
    if (cart.length === 0) {
      showToast('El carrito está vacío. Agrega productos primero.', 'info');
      return;
    }

    // Normalize and validate that no item in cart exceeds available stock or is out of stock
    for (const item of cart) {
      // Kilogramo/Metro: cantidades a partir de 0.01; el resto a partir de 1
      const q = isDecimalUnit(item.unit)
        ? Math.max(0.01, Number(item.quantity) || 0.01)
        : Math.max(1, Number(item.quantity) || 1);
      if (item.stock <= 0 || q > item.stock + 0.0001) {
        setStockAlertModal({
          isOpen: true,
          productName: item.name,
          sku: item.sku,
          availableStock: item.stock,
          message: `El producto "${item.name}" no cuenta con stock suficiente disponible (Solicitados: ${q}, Disponibles en inventario: ${item.stock}). Por favor ajusta el carrito antes de continuar.`
        });
        showToast(`⚠️ Producto sin stock suficiente: ${item.name}`, 'info');
        return;
      }
    }

    const defaultAccount = dbAccounts.length > 0
      ? dbAccounts[0]
      : hasCustomerAdvance
        ? null
        : {
            id: 'ACC-CASH-DEFAULT',
            bank_name: 'Efectivo / Caja Mostrador',
            currency: 'USD'
          };

    const usingCustomerAdvance = !defaultAccount;
    setCurrentPaymentMethod(defaultAccount ? defaultAccount.id : CUSTOMER_ADVANCE_METHOD_ID);
    const isUSDAccount = defaultAccount ? defaultAccount.currency === 'USD' : false;
    setIsIgtfApplied(isUSDAccount);

    const calcTaxUSD = isTaxSubject ? taxableBaseUSD * 0.16 : 0;
    const calcIgtfUSD = isUSDAccount ? taxableBaseUSD * 0.03 : 0;
    const calcTotalUSD = Math.round((taxableBaseUSD + calcTaxUSD + calcIgtfUSD + surchargeUSDNum) * 100) / 100;
    const calcTotalVES = convertUSDtoVES(calcTotalUSD, activeRate);

    // Multi-abonos system: initialize payments as empty list of confirmed abonos
    setPayments([]);

    if (usingCustomerAdvance) {
      const applyUSD = Math.min(calcTotalUSD, advanceRemainingUSD);
      setCurrentPaymentAmountUSD(applyUSD.toFixed(2));
      setCurrentPaymentAmountVES(convertUSDtoVES(applyUSD, activeRate).toFixed(2));
    } else if (defaultAccount && defaultAccount.currency === 'VES') {
      setCurrentPaymentAmountVES(calcTotalVES.toFixed(2));
      setCurrentPaymentAmountUSD(calcTotalUSD.toFixed(2));
    } else {
      setCurrentPaymentAmountUSD(calcTotalUSD.toFixed(2));
      setCurrentPaymentAmountVES(calcTotalVES.toFixed(2));
    }

    setCheckoutStep(1);
  };

  // Auto-recalculate payment amount when tax, IGTF, descuento o cargo change
  const updatePaymentAmountsForTaxes = (newTaxSubject: boolean, newIgtfApplied: boolean, accOverride?: typeof dbAccounts[0]) => {
    updatePaymentAmountsForTotals({
      tax: newTaxSubject,
      igtf: newIgtfApplied,
      accOverride
    });
  };

  // Add multiple payment entry (Abonar a cuenta)
  const handleAddPayment = () => {
    if (currentPaymentMethod === CUSTOMER_ADVANCE_METHOD_ID) {
      if (!hasCustomerAdvance) {
        showToast('El cliente no tiene saldo a favor disponible.', 'info');
        return;
      }
      let requestedUSD = parseFloat(currentPaymentAmountUSD) || 0;
      if (requestedUSD <= 0 && parseFloat(currentPaymentAmountVES) > 0) {
        requestedUSD = Math.round((parseFloat(currentPaymentAmountVES) / activeRate) * 100) / 100;
      }
      if (isNaN(requestedUSD) || requestedUSD <= 0) {
        showToast('Ingrese un monto válido de Saldo Cliente a aplicar.', 'info');
        return;
      }

      const currentTotalPaid = Math.round(payments.reduce((sum, p) => sum + p.amountUSD, 0) * 100) / 100;
      const currRemaining = Math.max(0, Math.round((grandTotalUSD - currentTotalPaid) * 100) / 100);
      if (currRemaining <= 0.001) {
        showToast('El monto total de la venta ya ha sido completado.', 'info');
        return;
      }
      if (advanceRemainingUSD <= 0.004) {
        showToast('El cliente ya no tiene saldo a favor disponible.', 'info');
        return;
      }

      const amountUSD = Math.round(Math.min(requestedUSD, advanceRemainingUSD, currRemaining) * 100) / 100;
      if (!(amountUSD > 0)) {
        showToast('Ingrese un monto válido de Saldo Cliente a aplicar.', 'info');
        return;
      }
      if (requestedUSD > advanceRemainingUSD + 0.01) {
        showToast(`Solo hay ${formatUSD(advanceRemainingUSD)} de saldo a favor; se aplicó el disponible.`, 'info');
      }
      const amountVES = convertUSDtoVES(amountUSD, activeRate);

      const newPayment: PaymentEntry = {
        id: `ABONO-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        method: 'Saldo Cliente (USD)',
        amountUSD,
        amountVES,
        isCustomerAdvance: true
      };

      const nextPayments = [...payments, newPayment];
      setPayments(nextPayments);

      const newTotalPaid = Math.round((currentTotalPaid + amountUSD) * 100) / 100;
      const newRemainingUSD = Math.max(0, Math.round((grandTotalUSD - newTotalPaid) * 100) / 100);
      const availableLeft = Math.max(0, Math.round((advanceRemainingUSD - amountUSD) * 100) / 100);

      if (newRemainingUSD <= 0.01) {
        setCurrentPaymentAmountUSD('0.00');
        setCurrentPaymentAmountVES('0.00');
        showToast(`¡Saldo Cliente de ${formatUSD(amountUSD)} aplicado! Total cubierto al 100%.`);
      } else if (availableLeft > 0.004) {
        const applyNext = Math.min(newRemainingUSD, availableLeft);
        setCurrentPaymentAmountUSD(applyNext.toFixed(2));
        setCurrentPaymentAmountVES(convertUSDtoVES(applyNext, activeRate).toFixed(2));
        showToast(`Saldo Cliente aplicado (${formatUSD(amountUSD)}). Restante por distribuir: ${formatUSD(newRemainingUSD)}.`);
      } else {
        setCurrentPaymentAmountUSD('0.00');
        setCurrentPaymentAmountVES('0.00');
        showToast(`Saldo Cliente aplicado (${formatUSD(amountUSD)}). Restante por cubrir con otro método: ${formatUSD(newRemainingUSD)}.`);
      }
      return;
    }

    const acc = dbAccounts.find(a => a.id === currentPaymentMethod) || {
      id: 'ACC-CASH-DEFAULT',
      bank_name: 'Efectivo / Caja Mostrador',
      currency: 'USD'
    };

    const isVES = acc.currency === 'VES';
    let amountUSD = 0;
    let amountVES = 0;

    if (isVES) {
      amountVES = parseFloat(currentPaymentAmountVES) || 0;
      if (amountVES <= 0 && parseFloat(currentPaymentAmountUSD) > 0) {
        amountVES = convertUSDtoVES(parseFloat(currentPaymentAmountUSD), activeRate);
      }
      if (isNaN(amountVES) || amountVES <= 0) {
        showToast('Ingrese un monto válido en Bolívares a abonar.', 'info');
        return;
      }
      amountUSD = Math.round((amountVES / activeRate) * 100) / 100;
      amountVES = Math.round(amountVES * 100) / 100;
    } else {
      amountUSD = parseFloat(currentPaymentAmountUSD) || 0;
      if (amountUSD <= 0 && parseFloat(currentPaymentAmountVES) > 0) {
        amountUSD = Math.round((parseFloat(currentPaymentAmountVES) / activeRate) * 100) / 100;
      }
      if (isNaN(amountUSD) || amountUSD <= 0) {
        showToast('Ingrese un monto válido en Dólares a abonar.', 'info');
        return;
      }
      amountUSD = Math.round(amountUSD * 100) / 100;
      amountVES = convertUSDtoVES(amountUSD, activeRate);
    }

    const currentTotalPaid = Math.round(payments.reduce((sum, p) => sum + p.amountUSD, 0) * 100) / 100;
    const currRemaining = Math.max(0, Math.round((grandTotalUSD - currentTotalPaid) * 100) / 100);

    if (currRemaining <= 0.001) {
      showToast('El monto total de la venta ya ha sido completado.', 'info');
      return;
    }

    // Limit to remaining difference if it exceeds it
    if (amountUSD > currRemaining + 0.05) {
      amountUSD = currRemaining;
      amountVES = isVES ? convertUSDtoVES(amountUSD, activeRate) : convertUSDtoVES(amountUSD, activeRate);
    }

    const newPayment: PaymentEntry = {
      id: `ABONO-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      method: `${acc.bank_name} (${acc.currency})`,
      amountUSD,
      amountVES,
      bank_account_id: acc.id
    };

    const nextPayments = [...payments, newPayment];
    setPayments(nextPayments);

    const newTotalPaid = Math.round((currentTotalPaid + amountUSD) * 100) / 100;
    const newRemainingUSD = Math.max(0, Math.round((grandTotalUSD - newTotalPaid) * 100) / 100);

    if (newRemainingUSD <= 0.01) {
      setCurrentPaymentAmountUSD('0.00');
      setCurrentPaymentAmountVES('0.00');
      showToast(`¡Abono de ${formatUSD(amountUSD)} registrado! Total cubierto al 100%.`);
    } else {
      // Calculate and prefill difference for the current/selected account
      const currentAcc = dbAccounts.find(a => a.id === currentPaymentMethod) || acc;
      if (currentAcc.currency === 'VES') {
        const nextVES = convertUSDtoVES(newRemainingUSD, activeRate);
        setCurrentPaymentAmountVES(nextVES.toFixed(2));
        setCurrentPaymentAmountUSD(newRemainingUSD.toFixed(2));
      } else {
        setCurrentPaymentAmountUSD(newRemainingUSD.toFixed(2));
        const nextVES = convertUSDtoVES(newRemainingUSD, activeRate);
        setCurrentPaymentAmountVES(nextVES.toFixed(2));
      }
      showToast(`Abono registrado (${formatUSD(amountUSD)}). Restante por distribuir: ${formatUSD(newRemainingUSD)}.`);
    }
  };

  const removePayment = (id: string) => {
    const nextPayments = payments.filter(p => p.id !== id);
    setPayments(nextPayments);

    const newTotalPaid = Math.round(nextPayments.reduce((sum, p) => sum + p.amountUSD, 0) * 100) / 100;
    const newRemainingUSD = Math.max(0, Math.round((grandTotalUSD - newTotalPaid) * 100) / 100);

    const acc = dbAccounts.find(a => a.id === currentPaymentMethod);
    if (currentPaymentMethod === CUSTOMER_ADVANCE_METHOD_ID && hasCustomerAdvance) {
      const usedAfter = Math.round(
        nextPayments
          .filter((p) => p.isCustomerAdvance)
          .reduce((sum, p) => sum + p.amountUSD, 0) * 100
      ) / 100;
      const availableAfter = Math.max(0, Math.round((customerAdvanceAvailableUSD - usedAfter) * 100) / 100);
      const applyUSD = Math.min(newRemainingUSD, availableAfter);
      setCurrentPaymentAmountUSD(applyUSD.toFixed(2));
      setCurrentPaymentAmountVES(convertUSDtoVES(applyUSD, activeRate).toFixed(2));
    } else if (acc?.currency === 'VES') {
      const nextVES = convertUSDtoVES(newRemainingUSD, activeRate);
      setCurrentPaymentAmountVES(nextVES.toFixed(2));
      setCurrentPaymentAmountUSD(newRemainingUSD.toFixed(2));
    } else {
      setCurrentPaymentAmountUSD(newRemainingUSD.toFixed(2));
      const nextVES = convertUSDtoVES(newRemainingUSD, activeRate);
      setCurrentPaymentAmountVES(nextVES.toFixed(2));
    }
    showToast('Abono eliminado. Saldo restante recalculado.');
  };

  const totalPaidUSD = Math.round(payments.reduce((sum, p) => sum + p.amountUSD, 0) * 100) / 100;
  const remainingUSD = Math.max(0, Math.round((grandTotalUSD - totalPaidUSD) * 100) / 100);

  // Park the invoice (Factura en espera)
  const handleParkInvoice = () => {
    if (cart.length === 0) return;

    // Número de control secuencial que lleva el propio POS (ESP-001, ESP-002, ...)
    const maxNum = parkedInvoices.reduce((max, p) => {
      const match = p.id.match(/^ESP-(\d+)$/);
      return match ? Math.max(max, parseInt(match[1], 10)) : max;
    }, 0);
    const controlNumber = `ESP-${(maxNum + 1).toString().padStart(8, '0')}`;

    const parked: ParkedInvoice = {
      id: controlNumber,
      clientName: clientName.trim() || 'Cliente sin registrar',
      clientRif,
      clientPhone,
      clientAddress,
      items: [...cart],
      totalUSD: grandTotalUSD,
      createdAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    setParkedInvoices([parked, ...parkedInvoices]);
    setCart([]);
    setCheckoutStep(null);
    // Los datos del cliente ya quedaron guardados en la factura en espera;
    // la siguiente venta debe empezar con el formulario limpio.
    resetCustomerForm();
    showToast(`${parked.clientName} en espera con control ${parked.id}.`);

    // Persistencia: la factura en espera sobrevive recargas y cierres.
    createParkedInvoiceInSupabase({
      control_number: parked.id,
      client_name: parked.clientName,
      client_rif: parked.clientRif,
      client_phone: parked.clientPhone,
      client_address: parked.clientAddress,
      items: parked.items as unknown[],
      total_usd: parked.totalUSD
    }).then((created) => {
      if (!created) showToast('La factura quedó en memoria local; no se pudo guardar en la base de datos.', 'info');
    }).catch(() => {
      showToast('La factura quedó en memoria local; no se pudo guardar en la base de datos.', 'info');
    });
  };

  // Restore parked invoice
  const handleRestoreParkedInvoice = (parked: ParkedInvoice) => {
    setCart(parked.items);
    setClientName(parked.clientName === 'Cliente sin registrar' ? '' : parked.clientName);
    setClientRif(parked.clientRif);
    if (parked.clientPhone) setClientPhone(parked.clientPhone);
    if (parked.clientAddress) setClientAddress(parked.clientAddress);
    setParkedInvoices(parkedInvoices.filter(p => p.id !== parked.id));
    setIsParkedModalOpen(false);
    showToast(`Pedido ${parked.id} de ${parked.clientName} recuperado.`);
    // Ya se va a cobrar: la fila persistida deja de estar en espera.
    deleteParkedInvoiceFromSupabase(parked.id).catch(() => {});
  };

  // Descartar una factura en espera (memoria local + base de datos)
  const handleDiscardParkedInvoice = (controlNumber: string) => {
    setParkedInvoices(parkedInvoices.filter(p => p.id !== controlNumber));
    deleteParkedInvoiceFromSupabase(controlNumber).catch(() => {});
  };

  // Finalize Sale & Emit to Supabase
  const handleFinalizeSale = async () => {
    if (isSubmittingSale) return;
    setIsSubmittingSale(true);
    try {
      if (documentType === 'ESPERA') {
        handleParkInvoice();
        return;
      }

      // Double check stock for all cart items before proceeding
      for (const item of cart) {
        if (item.stock <= 0 || item.quantity > item.stock) {
          setStockAlertModal({
            isOpen: true,
            productName: item.name,
            sku: item.sku,
            availableStock: item.stock,
            message: `Atención: El producto "${item.name}" no tiene suficiente stock disponible (${item.quantity} solicitados, ${item.stock} disponibles). No se puede procesar la venta sin inventario.`
          });
          showToast(`⚠️ Venta cancelada: Producto sin stock (${item.name})`, 'info');
          setCheckoutStep(null);
          return;
        }
      }

      const advancePayments = payments.filter((payment) => payment.isCustomerAdvance);
      const forcedCreditByAdvance = paymentType === 'CONTADO' && advancePayments.length > 0;
      const effectiveSalePaymentType: 'CONTADO' | 'CREDITO' = forcedCreditByAdvance
        ? 'CREDITO'
        : paymentType;
      const advancePaymentsTotalUSD =
        Math.round(advancePayments.reduce((sum, payment) => sum + payment.amountUSD, 0) * 100) / 100;

      const matchedCustomer = findCustomerByDoc(clientRif);
      const customerId =
        matchedCustomer?.id ||
        (forcedCreditByAdvance ? matchingCustomerAdvances[0]?.customerId : undefined);

      // Validation for credit sales (Accounts Receivable CxC)
      if (paymentType === 'CREDITO') {
        if (!clientName.trim() || clientName === 'Consumidor final') {
          showToast('Para ventas a crédito, debe ingresar un nombre de cliente real (no Consumidor Final).', 'info');
          setCheckoutStep(1); // Go back to Step 1 (Paso 1)
          return;
        }
        const cleanRif = clientRif.trim();
        if (!cleanRif) {
          showToast('Para ventas a crédito, se requiere una Cédula o RIF válido.', 'info');
          setCheckoutStep(1);
          return;
        }
        if (!clientPhone.trim()) {
          showToast('Se requiere un número de teléfono de contacto para registrar el crédito.', 'info');
          setCheckoutStep(1);
          return;
        }
        if (!clientAddress.trim()) {
          showToast('Se requiere una dirección física para respaldar el crédito.', 'info');
          setCheckoutStep(1);
          return;
        }
      }

      // Venta al contado cubierta con Saldo Cliente: se asienta como CxC para cruzar el anticipo.
      if (forcedCreditByAdvance) {
        if (!clientName.trim() || clientName === 'Consumidor final') {
          showToast('Para usar Saldo Cliente debe ingresar un nombre de cliente real (no Consumidor Final).', 'info');
          setCheckoutStep(1);
          return;
        }
        if (!clientRif.trim()) {
          showToast('Para usar Saldo Cliente se requiere la Cédula o RIF del cliente.', 'info');
          setCheckoutStep(1);
          return;
        }
        if (!customerId) {
          showToast('El Saldo Cliente requiere un cliente registrado con cédula válida.', 'info');
          setCheckoutStep(1);
          return;
        }
        if (!(advancePaymentsTotalUSD > 0)) {
          showToast('El monto de Saldo Cliente aplicado debe ser mayor a cero.', 'info');
          return;
        }
        if (advancePaymentsTotalUSD > customerAdvanceAvailableUSD + 0.01) {
          showToast(
            `El Saldo Cliente aplicado (${formatUSD(advancePaymentsTotalUSD)}) supera el saldo a favor disponible (${formatUSD(customerAdvanceAvailableUSD)}).`,
            'info'
          );
          return;
        }
      }

      const docCorrelative = invoiceNumber.trim();
      if (!docCorrelative) {
        showToast('No se pudo obtener el correlativo de la venta desde Supabase.', 'info');
        return;
      }

      // 1. Record Sale in Supabase live database
      const saleItemsPayload = cart.map(item => {
        const type = measureTypeOf(item);
        const rawQuantity = Number(item.quantity) || 0;
        // La cantidad mínima se envía aparte para descontar gramos/ml exactos.
        const quantity = type === 'UNIDAD'
          ? Math.max(1, Math.round(rawQuantity))
          : Math.max(0.001, Math.round(rawQuantity * 1000) / 1000);
        const quantityBase = Math.max(1, toBaseUnits(quantity, type));
        const lineTotal = Math.round(item.priceUSD * quantity * 100) / 100;
        return {
          sku: item.sku,
          name: item.name,
          quantity,
          quantity_base: quantityBase,
          unit_price_usd: item.priceUSD,
          total_usd: lineTotal,
          total_ves: convertUSDtoVES(lineTotal, activeRate),
          sale_id: ''
        };
      });

      // Build paymentsPayload: for CONTADO use multi-abonos; for CREDITO use initial capital down payment if activated
      let paymentsPayload: Array<{
        method: string;
        amount_usd: number;
        amount_ves: number;
        exchange_rate: number;
        bank_account_id?: string | null;
        reference?: string | null;
      }> = [];

      let creditInitialAbonoUSD = 0;
      let creditInitialAbonoVES = 0;
      let targetBankForCredit: any = null;

      if (paymentType === 'CONTADO') {
        // Los abonos de Saldo Cliente no entran a banco: se cruzan contra la CxC de la venta.
        paymentsPayload = payments
          .filter(p => !p.isCustomerAdvance)
          .map(p => ({
            method: p.method,
            amount_usd: p.amountUSD,
            amount_ves: p.amountVES,
            exchange_rate: activeRate,
            bank_account_id: p.bank_account_id || null,
            reference: docCorrelative
          }));
      } else if (paymentType === 'CREDITO' && hasInitialCapitalDownPayment) {
        targetBankForCredit = dbAccounts.find(a => a.id === (initialCapitalBankId || dbAccounts[0]?.id));
        const numUSD = parseFloat(initialCapitalAmountUSD) || 0;
        const numVES = parseFloat(initialCapitalAmountVES) || convertUSDtoVES(numUSD, activeRate);

        if (numUSD > grandTotalUSD + 0.01) {
          showToast(`El abono de capital ($${numUSD.toFixed(2)}) no puede exceder el total de la venta ($${grandTotalUSD.toFixed(2)}).`, 'info');
          return;
        }

        if (numUSD > 0) {
          creditInitialAbonoUSD = numUSD;
          creditInitialAbonoVES = numVES;
          paymentsPayload = [{
            method: targetBankForCredit ? `${targetBankForCredit.bank_name} (${targetBankForCredit.currency})` : 'Abono Inicial de Capital',
            amount_usd: numUSD,
            amount_ves: numVES,
            exchange_rate: activeRate,
            bank_account_id: targetBankForCredit?.id || null,
            reference: initialCapitalReference.trim() || docCorrelative
          }];
        }
      }

      const currentRateSource = localStorage.getItem('frenyer_bcv_rate_source') || 'BCV_DIRECT';
      const isFutureRateActive = localStorage.getItem('frenyer_bcv_is_future') === 'true';
      const rateValueDate = localStorage.getItem('frenyer_bcv_rate_date') || new Date().toISOString().split('T')[0];

      const saleResult = await recordSaleInSupabase(
        {
          customer_id: customerId,
          doc_type: documentType,
          doc_number: docCorrelative,
          status: 'COMPLETADA',
          payment_type: effectiveSalePaymentType,
          exchange_rate: activeRate,
          is_future_rate: isFutureRateActive,
          rate_source: currentRateSource,
          rate_value_date: rateValueDate,
          subtotal_usd: rawSubtotalUSD,
          discount_usd: discountAmountUSD,
          discount_percent: discountPercent,
          surcharge_usd: surchargeUSDNum,
          surcharge_reason: surchargeReason.trim(),
          tax_usd: taxAmountUSD,
          igtf_usd: igtfAmountUSD,
          total_usd: grandTotalUSD,
          total_ves: grandTotalVES,
          notes: observations
        },
        saleItemsPayload,
        paymentsPayload
      );

      if (!saleResult.success) {
        showToast(saleResult.error || 'No se pudo registrar la venta en Supabase.', 'info');
        return;
      }

      // Tasa, total en Bs y pagos canónicos devueltos por el servidor.
      const appliedRate = saleResult.rate && saleResult.rate > 0 ? saleResult.rate : activeRate;
      const appliedTotalVES =
        saleResult.total_ves != null ? saleResult.total_ves : convertUSDtoVES(grandTotalUSD, appliedRate);
      const serverPayments = saleResult.payments || [];

      // 2. Adjust Bank Accounts and log Bank Movements for payments (CONTADO or CREDITO initial capital abono)
      const bankMovementErrors: string[] = [];
      if (paymentsPayload.length > 0) {
        for (let paymentIndex = 0; paymentIndex < paymentsPayload.length; paymentIndex++) {
          const p = paymentsPayload[paymentIndex];
          const serverPayment = serverPayments[paymentIndex];
          let bankId = p.bank_account_id;
          // Si no tiene bank_account_id o es un placeholder genérico, resolver a la cuenta de efectivo o primera cuenta activa
          if (!bankId || bankId === 'ACC-CASH-DEFAULT') {
            const cashAcc = dbAccounts.find(a => a.account_type === 'Efectivo' || a.currency === 'USD' || a.bank_name.toLowerCase().includes('efectivo') || a.bank_name.toLowerCase().includes('caja')) || dbAccounts[0];
            if (cashAcc) bankId = cashAcc.id;
          }

          if (bankId) {
            const acc = dbAccounts.find(a => a.id === bankId);
            // If VES account, take canonical VES amount, else canonical USD amount
            const originalAmount = acc && acc.currency === 'VES'
              ? (serverPayment?.amount_ves ?? p.amount_ves)
              : (serverPayment?.amount_usd ?? p.amount_usd);
            const concept = paymentType === 'CREDITO'
              ? `Abono de Capital inicial - Venta a Crédito ${docCorrelative} (${clientName})`
              : `Abono de Venta POS - ${docCorrelative} (${clientName})`;
            const movementRef = p.reference || docCorrelative;

            try {
              const response = await authenticatedFetch('/api/bank-movements', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  bank_account_id: bankId,
                  type: 'ENTRADA',
                  concept,
                  reference: movementRef,
                  user_name: 'Cajero POS',
                  rate: serverPayment?.exchange_rate ?? appliedRate,
                  commission: 0,
                  amount: originalAmount
                })
              });
              const result = await response.json();
              if (!response.ok || !result.success) {
                // Sin movimiento inventado: si Supabase no lo guardó, no existe.
                bankMovementErrors.push(result.error || 'No se pudo registrar un movimiento bancario.');
              } else if (result.new_balance != null) {
                setDbAccounts(prev => prev.map(a => a.id === bankId ? { ...a, balance: result.new_balance } : a));
              }
              // El listado de movimientos se refresca desde Supabase con el
              // evento 'frenyer:bank-updated'; no se guarda nada en el navegador.
            } catch (error) {
              bankMovementErrors.push(error instanceof Error ? error.message : 'Error de conexión con movimientos bancarios.');
            }
          }
        }
        window.dispatchEvent(new CustomEvent('frenyer:bank-updated'));
      }

      // 2.1 Cruzar el Saldo Cliente aplicado contra la cuenta por cobrar de la venta
      const advanceErrors: string[] = [];
      if (forcedCreditByAdvance && advancePaymentsTotalUSD > 0) {
        try {
          if (!saleResult.saleId) throw new Error('La venta no devolvió su identificador.');
          const recRes = await authenticatedFetch('/api/accounts-receivable');
          const recJson = await recRes.json().catch(() => null);
          const recRows: any[] = Array.isArray(recJson?.data) ? recJson.data : [];
          const recRow = recRows.find(
            (item: any) => String(item?.sale_id || item?.saleId || '') === String(saleResult.saleId)
          );
          const receivableId = recRow?.id ? String(recRow.id) : '';
          if (!receivableId) {
            throw new Error('No se encontró la cuenta por cobrar de la venta para aplicar el Saldo Cliente.');
          }

          let pendingAdvanceUSD = advancePaymentsTotalUSD;
          for (const advance of matchingCustomerAdvances) {
            if (pendingAdvanceUSD <= 0.004) break;
            const portion = Math.round(Math.min(pendingAdvanceUSD, advance.balanceUsd) * 100) / 100;
            if (portion <= 0.004) continue;
            const applyRes = await authenticatedFetch(
              `/api/customer-advances/${encodeURIComponent(advance.id)}/apply`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  receivable_id: receivableId,
                  amount_usd: portion,
                  reference: docCorrelative,
                  notes: `Cobro POS con Saldo Cliente - ${docCorrelative}`
                })
              }
            );
            const applyJson = await applyRes.json().catch(() => null);
            if (!applyRes.ok || !applyJson?.success) {
              advanceErrors.push(applyJson?.error || 'No se pudo aplicar el Saldo Cliente.');
            } else {
              pendingAdvanceUSD = Math.round((pendingAdvanceUSD - portion) * 100) / 100;
            }
          }
          if (pendingAdvanceUSD > 0.004 && advanceErrors.length === 0) {
            advanceErrors.push(`Quedaron ${formatUSD(pendingAdvanceUSD)} de Saldo Cliente sin aplicar.`);
          }
        } catch (error) {
          advanceErrors.push(
            error instanceof Error ? error.message : 'No se pudo aplicar el Saldo Cliente.'
          );
        }
      }

      // 2. Deduct inventory stocks locally in state
      setCatalog(prev =>
        prev.map(prod => {
          const cartItem = cart.find(ci => ci.sku === prod.sku);
          if (cartItem) {
            return { ...prod, stock: Math.max(0, prod.stock - cartItem.quantity) };
          }
          return prod;
        })
      );

      // 3. Set Print Document view
      let serverPaymentCursor = 0;
      const receiptPayments = paymentType === 'CONTADO'
        ? payments.map(p => {
            if (p.isCustomerAdvance) {
              return { method: p.method, amountUSD: p.amountUSD, amountVES: p.amountVES };
            }
            const sp = serverPayments[serverPaymentCursor++];
            return {
              method: p.method,
              amountUSD: sp?.amount_usd ?? p.amountUSD,
              amountVES: sp?.amount_ves ?? p.amountVES
            };
          })
        : paymentsPayload.map((p, idx) => {
            const sp = serverPayments[idx];
            return {
              method: p.method,
              amountUSD: sp?.amount_usd ?? p.amount_usd,
              amountVES: sp?.amount_ves ?? p.amount_ves
            };
          });
      const remainingCredUSD = Math.max(0, Math.round((grandTotalUSD - creditInitialAbonoUSD) * 100) / 100);
      const paymentMethodLabel = paymentType === 'CREDITO'
        ? (creditInitialAbonoUSD > 0
            ? `Crédito (CxC) con Abono Inicial de Capital: $${creditInitialAbonoUSD.toFixed(2)} (${targetBankForCredit?.bank_name || 'Cuenta Bancaria'}) · Saldo Restante CxC: $${remainingCredUSD.toFixed(2)}`
            : 'Cuenta por Cobrar (Crédito)')
        : receiptPayments.map(p => `${p.method} [$${p.amountUSD.toFixed(2)} / Bs.${p.amountVES.toFixed(2)}]`).join(' | ');

      setPrintDocument({
        docType: documentType,
        correlative: docCorrelative,
        date: new Date().toLocaleDateString('es-VE'),
        client: {
          name: clientName,
          rif: clientRif,
          address: clientAddress,
          phone: clientPhone
        },
        items: [...cart],
        subtotalUSD: rawSubtotalUSD,
        subtotalVES: convertUSDtoVES(rawSubtotalUSD, appliedRate),
        totalUSD: grandTotalUSD,
        totalVES: appliedTotalVES,
        rate: appliedRate,
        paymentMethod: paymentMethodLabel,
        discountPercent,
        discountUSD: discountAmountUSD,
        surchargeUSD: surchargeUSDNum,
        surchargeReason: surchargeReason.trim(),
        taxUSD: taxAmountUSD,
        igtfUSD: igtfAmountUSD,
        saleId: saleResult.saleId,
        controlNumber: saleResult.controlNumber ?? undefined,
        paymentCondition: effectiveSalePaymentType,
        currencyLabel: 'Bs. / USD',
        issuedAt: new Date().toISOString(),
        assignedAt: new Date().toISOString(),
        integrityHash: saleResult.integrityHash ?? undefined,
        previousHash: saleResult.previousHash ?? undefined,
        chainSeq: saleResult.chainSeq ?? null,
        payments: receiptPayments
      });

// Reset cart and checkout
      setCart([]);
      setCheckoutStep(null);
      setDiscountPercent(0);
      setDiscountPercentText('');
      setDiscountEnabled(false);
      setSurchargeEnabled(false);
      setSurchargeAmountUSD('');
      setSurchargeReason('');
      setHasInitialCapitalDownPayment(false);
      setInitialCapitalAmountUSD('');
      setInitialCapitalAmountVES('');
      setInitialCapitalReference('');
      setPayments([]);
      resetCustomerForm();
      const saleAdjustmentErrors = [...bankMovementErrors, ...advanceErrors];
      showToast(
        saleAdjustmentErrors.length > 0
          ? `La venta se registró, pero no se completó un ajuste: ${saleAdjustmentErrors[0]}`
          : `${documentType === 'FACTURA' ? 'Factura' : 'Nota'} ${docCorrelative} emitida exitosamente.`,
        saleAdjustmentErrors.length > 0 ? 'info' : undefined
      );

      // El stock y las cuentas ya se actualizaron en memoria. El siguiente
      // correlativo se refresca enseguida y el catálogo se recarga en segundo
      // plano para no retener la pantalla de impresión.
      void getNextDocumentNumber(documentType)
        .then((nextNumber) => setInvoiceNumber(nextNumber))
        .catch(() => {});
      void loadSupabaseData({ skipCorrelative: true });
    } finally {
      setIsSubmittingSale(false);
    }
  };

  // Filtered Catalog (búsqueda diferida y filtrado memoizado)
  const filteredProducts = useMemo(() => {
    const query = deferredSearchTerm.trim().toLowerCase();
    return catalog.filter(p => {
      const matchesSearch =
        query === '' ||
        p.sku.toLowerCase().includes(query) ||
        p.name.toLowerCase().includes(query);
      const matchesCategory = selectedCategory === 'Todas' || p.category === selectedCategory;
      return matchesSearch && matchesCategory;
    });
  }, [catalog, deferredSearchTerm, selectedCategory]);

  /**
   * Coincidencias del buscador de clientes del POS.
   * Solo se calculan cuando el usuario escribió algo: así el desplegable no
   * lista todos los clientes registrados por el simple hecho de enfocar.
   * La cédula/RIF se compara normalizada (sin puntos, guiones ni espacios) y
   * con o sin el prefijo V/E, para que «V-12.345.678» encuentre «12345678».
   */
  const customerSearchQuery = customerSearch.trim();
  const customerSearchMatches = customerSearchQuery === ''
    ? []
    : customers.filter((c) => {
      const query = customerSearchQuery.toLowerCase();
      const queryDoc = normalizeDocForMatch(customerSearchQuery);
      const queryDocDigits = queryDoc.replace(/^[VEJPG]/, '');
      const customerDoc = normalizeDocForMatch(c.rif || '');
      const customerDocDigits = customerDoc.replace(/^[VEJPG]/, '');
      const docMatch = Boolean(queryDoc) && (
        customerDoc.includes(queryDoc) ||
        (queryDocDigits.length >= 3 && customerDocDigits.includes(queryDocDigits))
      );
      const queryPhone = customerSearchQuery.replace(/\D/g, '');
      const phoneMatch = queryPhone.length >= 3 &&
        String(c.phone || '').replace(/\D/g, '').includes(queryPhone);
      return (
        c.name.toLowerCase().includes(query) ||
        docMatch ||
        phoneMatch ||
        Boolean(c.email && c.email.toLowerCase().includes(query))
      );
    });

  // Vista compacta móvil: catálogo destacado = top 7 por rotación real de ventas (4 filas de 2 con Venta Libre)
  const [isCompactViewport, setIsCompactViewport] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches
  );
  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 900px)');
    const handleViewportChange = (event: MediaQueryListEvent) => setIsCompactViewport(event.matches);
    mediaQuery.addEventListener('change', handleViewportChange);
    return () => mediaQuery.removeEventListener('change', handleViewportChange);
  }, []);
  const sortedByRotation = useMemo(
    () =>
      [...filteredProducts].sort(
        (a, b) => (productRotation[b.sku] || 0) - (productRotation[a.sku] || 0)
      ),
    [filteredProducts, productRotation]
  );
  const hasRotationData = Object.keys(productRotation).length > 0;
  const isDefaultCatalog = deferredSearchTerm.trim() === '' && selectedCategory === 'Todas';
  useEffect(() => {
    setCatalogVisibleLimit(POS_CATALOG_PAGE_SIZE);
  }, [deferredSearchTerm, selectedCategory]);

  const visibleCatalog = useMemo(() => {
    if (isDefaultCatalog) {
      if (isCompactViewport) return sortedByRotation.slice(0, 7);
      if (hasRotationData) return sortedByRotation.slice(0, 20);
      const copy = [...filteredProducts];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy.slice(0, 20);
    }
    return sortedByRotation.slice(0, catalogVisibleLimit);
  }, [
    isDefaultCatalog,
    isCompactViewport,
    hasRotationData,
    filteredProducts,
    sortedByRotation,
    catalogVisibleLimit
  ]);
  const hasMoreCatalog =
    !isDefaultCatalog && sortedByRotation.length > visibleCatalog.length;

  // Línea del carrito o producto del catálogo con la pantalla de captura abierta.
  const quantityModalItem = quantityModalSku
    ? cart.find(item => item.sku === quantityModalSku) ||
      catalog.find(product => product.sku === quantityModalSku) ||
      null
    : null;
  const quantityModalInCart = quantityModalItem
    ? cart.some(item => item.sku === quantityModalItem.sku)
    : false;
  const quantityModalInitialBase = quantityModalItem
    ? quantityModalInCart
      ? toBaseUnits(
          Number((quantityModalItem as CartItem).quantity) || 0,
          measureTypeOf(quantityModalItem)
        )
      : Math.min(
          BASE_PER_UNIT[measureTypeOf(quantityModalItem)],
          availableBaseOf(quantityModalItem)
        )
    : 0;

  // Datos del comprobante para las tres opciones de impresión (Carta/80/58 mm),
  // con QR verificable y sello de integridad encadenado.
  const receiptData: ReceiptData | null = printDocument
    ? (() => {
        const business = getBusinessProfile();
        return {
          saleId: printDocument.saleId,
          docType: printDocument.docType,
          docNumber: printDocument.correlative,
          date: printDocument.date,
          issuedAt: printDocument.issuedAt,
          assignedAt: printDocument.assignedAt,
          paymentCondition: printDocument.paymentCondition,
          currencyLabel: printDocument.currencyLabel,
          controlNumber: printDocument.controlNumber,
          clientName: printDocument.client.name || 'Consumidor Final',
          clientDoc: printDocument.client.rif,
          clientAddress: printDocument.client.address,
          clientPhone: printDocument.client.phone,
          items: printDocument.items.map(item => ({
            sku: item.sku,
            name: item.name,
            quantity: item.quantity,
            unitPriceUSD: item.priceUSD
          })),
          subtotalUSD: printDocument.subtotalUSD,
          discountUSD: printDocument.discountUSD,
          discountPercent: printDocument.discountPercent,
          taxUSD: printDocument.taxUSD,
          igtfUSD: printDocument.igtfUSD,
          surchargeUSD: printDocument.surchargeUSD,
          surchargeReason: printDocument.surchargeReason,
          totalUSD: printDocument.totalUSD,
          totalVES: printDocument.totalVES,
          rate: printDocument.rate,
          payments: printDocument.payments,
          integrityHash: printDocument.integrityHash,
          previousHash: printDocument.previousHash,
          chainSeq: printDocument.chainSeq,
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
    <div className="content pos-root" style={{ paddingBottom: 40 }}>
      {/* Toast */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            top: 24,
            right: 24,
            background: toast.type === 'info' ? '#1e293b' : '#15803D',
            color: 'white',
            padding: '12px 20px',
            borderRadius: 8,
            boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
            zIndex: 1100,
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: 8
          }}
        >
          <CheckCircle size={16} />
          {toast.message}
        </div>
      )}

      {/* VIEW A: POS GRID & CART (when not in checkout stepper) */}
      {checkoutStep === null && (
        <>
          {/* Top Bar Header */}
          <div className="page-head pos-page-head" style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div
                className="pos-head-icon"
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 10,
                  background: '#f8fafc',
                  color: '#111827',
                  border: '1px solid var(--border)',
                  display: 'grid',
                  placeItems: 'center',
                  flexShrink: 0
                }}
              >
                <ShoppingCart size={18} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <h1 style={{ fontSize: 17, fontWeight: 800, margin: 0, color: 'var(--text)', letterSpacing: '-0.01em' }}>
                    VENTA FLASH
                  </h1>
                  <span
                    style={{
                      background: '#ecfdf5',
                      color: '#15803D',
                      border: '1px solid #a7f3d0',
                      fontSize: 10.5,
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: 999
                    }}
                  >
                    CAJA ABIERTA
                  </span>
                </div>
                <span className="muted small" style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums' }}>
                  Tasa BCV: <b>Bs. {activeRate.toFixed(2).replace('.', ',')}</b> = <b>$1,00 USD</b>
                </span>
              </div>
            </div>

            <div className="actions pos-toolbar-actions" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {/* Facturas en espera button */}
              <Button
                variant="secondary"
                style={{
                  height: 34,
                  padding: '0 12px',
                  fontSize: 12,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  whiteSpace: 'nowrap'
                }}
                onClick={() => setIsParkedModalOpen(true)}
              >
                <Clock size={14} style={{ color: '#64748b' }} />
                En espera
                <span
                  style={{
                    background: parkedInvoices.length > 0 ? '#111827' : '#e2e8f0',
                    color: parkedInvoices.length > 0 ? '#ffffff' : '#475569',
                    borderRadius: 999,
                    fontSize: 10,
                    fontWeight: 700,
                    padding: '1px 6px',
                    lineHeight: 1.4
                  }}
                >
                  {parkedInvoices.length}
                </span>
              </Button>

              <Button
                variant="secondary"
                onClick={() => setIsFreeItemOpen(true)}
                style={{
                  height: 34,
                  padding: '0 12px',
                  fontSize: 12,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  whiteSpace: 'nowrap'
                }}
              >
                <Tag size={14} style={{ color: '#64748b' }} />
                + Venta Libre
              </Button>
            </div>
          </div>

          {/* Main Layout Grid: Products on Left, Cart on Right */}
          <div className="pos-main-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 440px', gap: 14, alignItems: 'start' }}>
            
            {/* LEFT COLUMN: Search, Categories & Product Cards */}
            <div className="pos-catalog-col" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              
              {/* Search Bar */}
              <div className="card pos-search-card" style={{ padding: 8 }}>
                <MobileSearchBar
                  value={searchTerm}
                  onChange={setSearchTerm}
                  placeholder="Buscar producto por SKU, Nombre o escanear Código de Barras..."
                  onScan={() => setIsScannerOpen(true)}
                />
              </div>

              {/* Category Pills */}
              <div className="pos-cats-scroll" style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
                {categories.map(cat => (
                  <button
                    key={cat}
                    className="pos-cat-pill"
                    onClick={() => setSelectedCategory(cat)}
                    style={{
                      padding: '5px 12px',
                      borderRadius: 999,
                      border: selectedCategory === cat ? '1px solid #111827' : '1px solid var(--border)',
                      background: selectedCategory === cat ? '#111827' : '#fff',
                      color: selectedCategory === cat ? '#fff' : 'var(--text)',
                      fontSize: 11.5,
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              {/* Aviso de catálogo compacto (solo se ve en móvil por CSS) */}
              <p className="muted small pos-catalog-hint" style={{ margin: 0, fontSize: 11 }}>
                {isCompactViewport
                  ? 'Los 7 más vendidos según tus facturas. Usa el buscador o el escáner para el resto del catálogo.'
                  : 'Mostrando los productos más vendidos. Usa el buscador o el escáner para el resto del catálogo.'}
              </p>

              {/* Product Grid */}
              <div
                className="pos-products-grid"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))',
                  gap: 8
                }}
              >
                {/* Venta Libre Quick Card */}
                <div
                  className="pos-free-card"
                  onClick={() => setIsFreeItemOpen(true)}
                  style={{
                    border: '1.5px dashed #94a3b8',
                    borderRadius: 10,
                    background: '#f8fafc',
                    padding: '10px 11px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minHeight: 108,
                    height: '100%',
                    cursor: 'pointer',
                    textAlign: 'center',
                    gap: 5,
                    transition: 'all 0.15s ease'
                  }}
                >
                  <span className="pos-free-badge" style={{ background: '#e2e8f0', color: '#1e293b', fontSize: 9.5, fontWeight: 700, padding: '2px 7px', borderRadius: 5, letterSpacing: '0.04em' }}>
                    ÍTEM LIBRE
                  </span>
                  <Tag size={18} style={{ color: '#475569' }} />
                  <b className="pos-free-title" style={{ fontSize: 12.5, color: '#0f172a', lineHeight: 1.25 }}>Venta Libre</b>
                  <span className="muted small pos-free-sub" style={{ fontSize: 10.5, color: '#64748b' }}>Precio al momento</span>
                </div>

                {visibleCatalog.map(product => {
                  const priceVES = convertUSDtoVES(product.priceUSD, activeRate);
                  const isOutOfStock = product.stock <= 0;
                  const isLowStock = product.stock > 0 && product.stock <= 5;
                  return (
                    <div
                      key={product.sku}
                      className="pos-product-card"
                      onClick={() => {
                        if (isOutOfStock) return;
                        // Peso, volumen y longitud: captura exacta antes de enviar al carrito.
                        if (measureTypeOf(product) !== 'UNIDAD') {
                          setQuantityModalSku(product.sku);
                        } else {
                          addToCart(product);
                        }
                      }}
                      style={{
                        border: '1px solid var(--border)',
                        borderRadius: 10,
                        background: isOutOfStock ? '#fafafa' : '#fff',
                        opacity: isOutOfStock ? 0.68 : 1,
                        padding: '10px 11px',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        minHeight: 108,
                        height: '100%',
                        cursor: isOutOfStock ? 'not-allowed' : 'pointer',
                        position: 'relative',
                        transition: 'transform 0.12s ease, box-shadow 0.12s ease, border-color 0.12s ease',
                        boxShadow: '0 1px 2px rgba(15,23,42,0.03)'
                      }}
                      onMouseEnter={(e) => {
                        if (!isOutOfStock) {
                          e.currentTarget.style.transform = 'translateY(-1px)';
                          e.currentTarget.style.boxShadow = '0 4px 12px rgba(15,23,42,0.07)';
                          e.currentTarget.style.borderColor = '#94a3b8';
                        }
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.transform = 'none';
                        e.currentTarget.style.boxShadow = '0 1px 2px rgba(15,23,42,0.03)';
                        e.currentTarget.style.borderColor = 'var(--border)';
                      }}
                    >
                      <div>
                        <div className="pos-product-top" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 5 }}>
                          <span
                            className="muted small pos-product-sku"
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              color: '#64748b',
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap'
                            }}
                          >
                            {product.sku}
                          </span>
                          {isCompactViewport && (productRotation[product.sku] || 0) > 0 && (
                            <span
                              className="pos-product-rot"
                              style={{
                                fontSize: 9.5,
                                fontWeight: 800,
                                color: '#6d28d9',
                                background: '#f5f3ff',
                                border: '1px solid #e9e4ff',
                                padding: '1px 5px',
                                borderRadius: 5,
                                flexShrink: 0
                              }}
                              title="Unidades vendidas según el historial de facturas"
                            >
                              {productRotation[product.sku]} vend.
                            </span>
                          )}
                          <span
                            className="pos-product-stock"
                            style={{
                              fontSize: 9.5,
                              fontWeight: 700,
                              color: isOutOfStock ? '#dc2626' : isLowStock ? '#b45309' : '#15803D',
                              background: isOutOfStock ? '#fee2e2' : isLowStock ? '#fef3c7' : '#ecfdf5',
                              padding: '2px 6px',
                              borderRadius: 5,
                              flexShrink: 0,
                              fontVariantNumeric: 'tabular-nums'
                            }}
                          >
                            {isOutOfStock ? 'AGOTADO' : `${product.stock} disp.`}
                          </span>
                        </div>

                        {measureTypeOf(product) !== 'UNIDAD' && (
                          <span
                            className="pos-product-measure"
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 3,
                              marginBottom: 5,
                              padding: '1px 6px',
                              borderRadius: 5,
                              border: '1px solid #ddd6fe',
                              background: '#f5f3ff',
                              color: '#6d28d9',
                              fontSize: 9.5,
                              fontWeight: 800
                            }}
                          >
                            {measureTypeOf(product) === 'PESO'
                              ? 'Se vende por kg/g'
                              : measureTypeOf(product) === 'VOLUMEN'
                                ? 'Se vende por L/ml'
                                : 'Se vende por m/mm'}
                          </span>
                        )}

                        <div className="pos-product-title" style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a', lineHeight: 1.32, marginBottom: 6 }}>
                          {product.name}
                        </div>
                      </div>

                      <div className="pos-product-price-row" style={{ borderTop: '1px solid #f1f5f9', paddingTop: 7, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontVariantNumeric: 'tabular-nums' }}>
                        <b className="pos-product-price-bs" style={{ fontSize: 13, color: '#0f172a', fontWeight: 800 }}>
                          Bs. {priceVES.toLocaleString('es-VE', { minimumFractionDigits: 2 })}
                        </b>
                        <span
                          className="muted small pos-product-price-usd"
                          style={{
                            fontSize: 11.5,
                            fontWeight: 700,
                            color: '#1e293b',
                            background: '#f1f5f9',
                            padding: '2px 6px',
                            borderRadius: 5,
                            flexShrink: 0
                          }}
                        >
                          ${product.priceUSD.toFixed(2)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
              {hasMoreCatalog && (
                <div className="pos-load-more">
                  <span className="pos-load-more-info">
                    Mostrando {visibleCatalog.length} de {sortedByRotation.length} productos
                  </span>
                  <button
                    type="button"
                    className="pos-load-more-btn"
                    onClick={() => setCatalogVisibleLimit(limit => limit + POS_CATALOG_PAGE_SIZE)}
                  >
                    Ver más productos
                  </button>
                </div>
              )}
            </div>

            {/* RIGHT COLUMN: Cart Panel */}
            <div
              id="pos-cart-panel"
              className="card pos-cart-panel"
              style={{
                padding: 14,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
                position: 'sticky',
                top: 12
              }}
            >
              <div className="pos-cart-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border)', paddingBottom: 8, gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <b style={{ fontSize: 12.5, textTransform: 'uppercase', color: '#0f172a', display: 'flex', alignItems: 'center', gap: 6, letterSpacing: '0.02em' }}>
                    <ShoppingCart size={15} /> Venta actual
                  </b>
                  {cart.length > 0 && (
                    <span
                      style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        color: '#334155',
                        background: '#f1f5f9',
                        padding: '2px 7px',
                        borderRadius: 999,
                        whiteSpace: 'nowrap',
                        fontVariantNumeric: 'tabular-nums'
                      }}
                    >
                      {cart.length} {cart.length === 1 ? 'ítem' : 'ítems'} · {Number.isInteger(cartUnitsCount) ? cartUnitsCount : cartUnitsCount.toFixed(2)} uds.
                    </span>
                  )}
                </div>
                {cart.length > 0 && (
                  <button
                    type="button"
                    className="pos-cart-clear-btn"
                    onClick={clearCart}
                    style={{ background: 'transparent', border: 'none', color: '#DC2626', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', padding: '2px 6px', borderRadius: 6 }}
                  >
                    Vaciar
                  </button>
                )}
              </div>

              {/* Items List */}
              <div className="pos-cart-items" style={{ minHeight: 150, maxHeight: 'calc(100vh - 340px)', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                {cart.length === 0 ? (
                  <div className="pos-cart-empty" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: 150, color: '#94a3b8', textAlign: 'center', gap: 6 }}>
                    <ShoppingCart size={28} strokeWidth={1.5} />
                    <span style={{ fontSize: 12, lineHeight: 1.4 }}>La venta está vacía.<br />Selecciona productos de la parrilla para agregarlos.</span>
                  </div>
                ) : (
                  cart.map(item => {
                    const itemQty = Number(item.quantity) || 0;
                    const itemTotalUSD = Math.round(item.priceUSD * itemQty * 100) / 100;
                    const itemTotalVES = convertUSDtoVES(itemTotalUSD, activeRate);
                    const atMaxStock = isFreeItem(item)
                      ? itemQty >= FREE_ITEM_MAX_QTY
                      : itemQty >= item.stock - 0.0001;
                    return (
                      <div
                        key={item.sku}
                        className="pos-cart-item"
                        style={{
                          border: '1px solid #e2e8f0',
                          borderRadius: 9,
                          padding: '9px 10px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          background: '#ffffff',
                          gap: 8
                        }}
                      >
                        <div className="pos-cart-item-info" style={{ flex: 1, minWidth: 0 }}>
                          <div className="pos-cart-item-name" style={{ fontSize: 12.5, fontWeight: 700, color: '#0f172a', lineHeight: 1.3, marginBottom: 2 }}>
                            {item.name}
                          </div>
                          <span className="muted small pos-cart-item-unit" style={{ fontSize: 11, fontWeight: 600, color: '#64748b', fontVariantNumeric: 'tabular-nums' }}>
                            ${item.priceUSD.toFixed(2)} c/u · Disp: {isFreeItem(item) ? 'Libre' : item.stock}
                          </span>

                          {/* Productos fraccionados: cantidad exacta en kg/g o L/ml */}
                          {!isFreeItem(item) && measureTypeOf(item) !== 'UNIDAD' && (
                            <button
                              type="button"
                              className="pos-cart-measure-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                setQuantityModalSku(item.sku);
                              }}
                              title="Elegir la cantidad exacta en peso o volumen"
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                marginTop: 5,
                                padding: '2px 7px',
                                borderRadius: 6,
                                border: '1px solid #ddd6fe',
                                background: '#f5f3ff',
                                color: '#6d28d9',
                                fontSize: 10.5,
                                fontWeight: 800,
                                cursor: 'pointer',
                                minHeight: 22,
                                fontVariantNumeric: 'tabular-nums'
                              }}
                            >
                              {formatBaseQuantity(toBaseUnits(itemQty, measureTypeOf(item)), measureTypeOf(item))}
                              <span aria-hidden="true">·</span>
                              {measureTypeOf(item) === 'PESO'
                                ? 'Ajustar kg/g'
                                : measureTypeOf(item) === 'VOLUMEN'
                                  ? 'Ajustar L/ml'
                                  : 'Ajustar m/mm'}
                            </button>
                          )}

                          {/* Tipo de precio: por menor, al mayor o personalizado editable */}
                          <div className="pos-price-modes" style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                            {(['menor', 'mayor', 'personalizado'] as const).map(mode => {
                              const isActive = (item.priceMode || 'menor') === mode;
                              const isDisabled = mode === 'mayor' && !(Number(item.priceWholesale) > 0);
                              return (
                                <button
                                  key={mode}
                                  type="button"
                                  disabled={isDisabled}
                                  onClick={() => setCartItemPriceMode(item.sku, mode)}
                                  title={
                                    mode === 'mayor'
                                      ? isDisabled
                                        ? 'Sin precio al mayor configurado para este producto'
                                        : 'Aplicar precio al mayor'
                                      : mode === 'personalizado'
                                        ? 'Escribir un precio personalizado'
                                        : 'Aplicar precio por menor'
                                  }
                                  style={{
                                    padding: '2px 7px',
                                    borderRadius: 6,
                                    fontSize: 10,
                                    fontWeight: 700,
                                    cursor: isDisabled ? 'not-allowed' : 'pointer',
                                    border: isActive ? '1px solid #2D2E32' : '1px solid #e2e8f0',
                                    background: isActive ? '#2D2E32' : '#fff',
                                    color: isDisabled ? '#cbd5e1' : isActive ? '#fff' : '#64748b'
                                  }}
                                >
                                  {mode === 'menor' ? 'Menor' : mode === 'mayor' ? 'Mayor' : 'Personalizado'}
                                </button>
                              );
                            })}
                            {item.priceMode === 'personalizado' && (
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                className="pos-custom-price-input"
                                value={item.priceCustomText ?? String(item.priceCustom ?? item.priceUSD)}
                                onChange={(e) => setCartItemCustomPrice(item.sku, e.target.value)}
                                onClick={(e) => e.stopPropagation()}
                                aria-label="Precio personalizado"
                                style={{
                                  width: 78,
                                  height: 24,
                                  fontSize: 11,
                                  fontWeight: 700,
                                  padding: '0 6px',
                                  border: '1px solid #cbd5e1',
                                  borderRadius: 6,
                                  outline: 'none'
                                }}
                              />
                            )}
                          </div>
                        </div>

                        {/* Stepper & Price */}
                        <div className="pos-cart-item-controls" style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          <div className="pos-stepper-ctrl" style={{ display: 'flex', alignItems: 'center', border: '1px solid #cbd5e1', borderRadius: 8, background: '#fff', overflow: 'hidden' }}>
                            <button
                              type="button"
                              className="pos-stepper-btn"
                              title={itemQty <= 1 ? 'Quitar producto' : 'Disminuir cantidad (-1)'}
                              onClick={() => updateQuantity(item.sku, -1)}
                              style={{ width: 32, height: 30, background: '#f8fafc', border: 'none', cursor: 'pointer', fontWeight: 800, fontSize: 15, color: itemQty <= 1 ? '#dc2626' : '#334155', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                            >
                              -
                            </button>
                            <input
                              type="number"
                              className="pos-stepper-input"
                              min={isDecimalUnit(item.unit) ? '0.01' : '1'}
                              step={isDecimalUnit(item.unit) ? '0.01' : '1'}
                              max={item.stock}
                              value={item.quantity === ('' as any) ? '' : item.quantity}
                              onChange={(e) => setManualQuantity(item.sku, e.target.value)}
                              onFocus={(e) => e.target.select()}
                              onBlur={() => handleQuantityBlur(item.sku)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  (e.target as HTMLInputElement).blur();
                                }
                              }}
                              style={{
                                width: 46,
                                height: 30,
                                textAlign: 'center',
                                border: 'none',
                                borderLeft: '1px solid #cbd5e1',
                                borderRight: '1px solid #cbd5e1',
                                fontSize: 13,
                                fontWeight: 800,
                                color: '#0f172a',
                                background: '#fff',
                                outline: 'none',
                                padding: 0,
                                fontVariantNumeric: 'tabular-nums'
                              }}
                              title={
                                isFreeItem(item)
                                  ? `Cantidad máxima en Venta Libre: ${FREE_ITEM_MAX_QTY} unidades.`
                                  : `Stock disponible: ${item.stock}. Puedes escribir la cantidad deseada.`
                              }
                            />
                            <button
                              type="button"
                              className="pos-stepper-btn"
                              title={atMaxStock ? 'Límite alcanzado' : 'Aumentar cantidad (+1)'}
                              onClick={() => updateQuantity(item.sku, 1)}
                              style={{ width: 32, height: 30, background: '#f8fafc', border: 'none', cursor: atMaxStock ? 'not-allowed' : 'pointer', fontWeight: 800, fontSize: 15, color: atMaxStock ? '#cbd5e1' : '#334155', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                            >
                              +
                            </button>
                          </div>

                          <div className="pos-cart-item-total" style={{ textAlign: 'right', minWidth: 82, fontVariantNumeric: 'tabular-nums' }}>
                            <b className="pos-cart-item-bs" style={{ fontSize: 12.5, color: '#0f172a', fontWeight: 800, display: 'block' }}>
                              Bs. {itemTotalVES.toLocaleString('es-VE', { minimumFractionDigits: 2 })}
                            </b>
                            <span className="muted small pos-cart-item-usd" style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>
                              ${itemTotalUSD.toFixed(2)}
                            </span>
                          </div>

                          <button
                            type="button"
                            className="pos-cart-remove"
                            title="Eliminar producto"
                            onClick={() => removeFromCart(item.sku)}
                            style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: 4, display: 'grid', placeItems: 'center' }}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Cart Footer Summary */}
              {cart.length > 0 && (
                <div className="pos-cart-footer" style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div
                    className="pos-cart-bimonetary-box"
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: 10,
                      padding: '10px 12px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 10.5, color: '#64748b', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                      <span>Total bimonetario</span>
                      <span style={{ fontVariantNumeric: 'tabular-nums' }}>Tasa: Bs. {activeRate.toFixed(2).replace('.', ',')} / $1</span>
                    </div>

                    <div className="pos-cart-subtotal-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, alignItems: 'center' }}>
                      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '6px 10px' }}>
                        <span className="pos-cart-subtotal-label" style={{ fontSize: 10, color: '#64748b', fontWeight: 700, display: 'block', textTransform: 'uppercase' }}>
                          Total USD
                        </span>
                        <b className="pos-cart-subtotal-usd" style={{ fontSize: 17, color: '#0f172a', fontWeight: 800, fontVariantNumeric: 'tabular-nums', display: 'block' }}>
                          {formatUSD(grandTotalUSD)}
                        </b>
                      </div>

                      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: 8, padding: '6px 10px', textAlign: 'right' }}>
                        <span className="pos-cart-subtotal-label" style={{ fontSize: 10, color: '#64748b', fontWeight: 700, display: 'block', textTransform: 'uppercase' }}>
                          Total Bs. (VES)
                        </span>
                        <b className="pos-cart-subtotal-bs" style={{ fontSize: 17, color: '#0f172a', fontWeight: 800, fontVariantNumeric: 'tabular-nums', display: 'block' }}>
                          Bs. {grandTotalVES.toLocaleString('es-VE', { minimumFractionDigits: 2 })}
                        </b>
                      </div>
                    </div>

                    <div style={{ fontSize: 10.5, color: '#64748b', lineHeight: 1.3 }}>
                      Descuentos, IVA/IGTF y métodos de pago se confirman antes de emitir.
                    </div>
                  </div>

                  <Button
                    variant="primary"
                    className="pos-cobrar-btn"
                    onClick={startCheckout}
                    style={{
                      width: '100%',
                      height: 44,
                      fontSize: 14,
                      fontWeight: 800,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      padding: '0 16px',
                      borderRadius: 10,
                      fontVariantNumeric: 'tabular-nums'
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <CreditCard size={17} /> COBRAR VENTA
                    </span>
                    <span
                      style={{
                        background: 'var(--brand-accent)',
                        color: '#111827',
                        padding: '3px 10px',
                        borderRadius: 7,
                        fontSize: 12.5,
                        fontWeight: 800
                      }}
                    >
                      {formatUSD(grandTotalUSD)} &gt;
                    </span>
                  </Button>
                </div>
              )}
            </div>
          </div>

          {/* Barra móvil fija: resumen del carrito siempre visible (escritorio la oculta por CSS) */}
          {cart.length > 0 && (
            <div className="pos-mobile-cartbar">
              <div className="pos-mobile-cartbar-summary">
                <span className="pos-mobile-cartbar-count">
                  {cartUnitsCount} {cartUnitsCount === 1 ? 'artículo' : 'artículos'}
                </span>
                <b className="pos-mobile-cartbar-total">
                  {formatUSD(grandTotalUSD)}
                  {' '}
                  <span>· Bs. {grandTotalVES.toLocaleString('es-VE', { minimumFractionDigits: 2 })}</span>
                </b>
              </div>
              <button type="button" className="pos-mobile-cartbar-cta" onClick={startCheckout}>
                <CreditCard size={15} /> COBRAR &gt;
              </button>
            </div>
          )}
        </>
      )}

      {/* VIEW B: 3-STEP CHECKOUT (Paso 1, Paso 2, Paso 3) */}
      {checkoutStep !== null && (
        <div className="pos-checkout pos-checkout--wide">
          
          {/* Checkout Header Navigation */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
            <button
              onClick={() => {
                if (checkoutStep === 1) setCheckoutStep(null);
                else setCheckoutStep(checkoutStep - 1);
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#475569',
                fontSize: 13,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                cursor: 'pointer'
              }}
            >
              <ArrowLeft size={16} /> Volver a ventas directa
            </button>
            <span style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', color: '#94a3b8' }}>
              MÓDULO DE COBRANZA
            </span>
          </div>

          {/* Stepper Progress Indicator */}
          <div className="pos-stepper" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 24, marginBottom: 24 }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
              <div
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  background: checkoutStep >= 1 ? PAYMENT_PALETTE.anthracite : '#e2e8f0',
                  color: 'white',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 12,
                  fontWeight: 700
                }}
              >
                {checkoutStep > 1 ? <Check size={14} /> : '1'}
              </div>
              <span style={{ fontSize: 11, fontWeight: 600, color: checkoutStep >= 1 ? 'var(--text)' : '#94a3b8' }}>
                Datos del Cliente
              </span>
            </div>

            <div className="pos-stepper-connector" style={{ width: 40, height: 2, background: checkoutStep >= 2 ? PAYMENT_PALETTE.anthracite : '#e2e8f0' }} />

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
              <div
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  background: checkoutStep >= 2 ? PAYMENT_PALETTE.anthracite : '#e2e8f0',
                  color: 'white',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 12,
                  fontWeight: 700
                }}
              >
                {checkoutStep > 2 ? <Check size={14} /> : '2'}
              </div>
              <span style={{ fontSize: 11, fontWeight: 600, color: checkoutStep >= 2 ? 'var(--text)' : '#94a3b8' }}>
                Métodos de Pago
              </span>
            </div>

            <div className="pos-stepper-connector" style={{ width: 40, height: 2, background: checkoutStep >= 3 ? PAYMENT_PALETTE.anthracite : '#e2e8f0' }} />

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
              <div
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: '50%',
                  background: checkoutStep >= 3 ? PAYMENT_PALETTE.anthracite : '#e2e8f0',
                  color: 'white',
                  display: 'grid',
                  placeItems: 'center',
                  fontSize: 12,
                  fontWeight: 700
                }}
              >
                3
              </div>
              <span style={{ fontSize: 11, fontWeight: 600, color: checkoutStep >= 3 ? 'var(--text)' : '#94a3b8' }}>
                Resumen y Emisión
              </span>
            </div>
          </div>

          {/* STEP 1: Datos del Cliente */}
          {checkoutStep === 1 && (
            <div className="card pos-client-card" style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="pos-client-layout">

              <div className="pos-client-col pos-client-search">
              {/* Quick Customer Search Bar & Action Button */}
              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ fontSize: 13, fontWeight: 700, color: PAYMENT_PALETTE.inkBody, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Users size={16} style={{ color: PAYMENT_PALETTE.anthracite }} /> Buscar cliente registrado
                  </label>
                </div>
                <div style={{ display: 'flex', gap: 8, position: 'relative', flexWrap: 'wrap' }}>
                  <input
                    className="input"
                    placeholder="Buscar por Cédula, RIF, Nombre o Teléfono..."
                    value={customerSearch}
                    onChange={(e) => {
                      const value = e.target.value;
                      setCustomerSearch(value);
                      // El listado solo aparece cuando hay texto para buscar.
                      setIsCustomerDropdownOpen(value.trim().length > 0);
                    }}
                    onFocus={() => {
                      // Al enfocar sin texto no se muestra la lista de clientes.
                      if (customerSearch.trim().length > 0) setIsCustomerDropdownOpen(true);
                    }}
                    style={{ flex: '1 1 200px', minWidth: 0, fontWeight: 700, fontSize: 13, color: '#111827' }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setClientName('Consumidor final');
                      setClientRif('');
                      setClientPhone('');
                      setClientEmail('');
                      setClientAddress('');
                      setCustomerSearch('');
                      setCustomerSaveSuggestion(null);
                      setIsCustomerDropdownOpen(false);
                      showToast('Cliente asignado: Consumidor Final');
                    }}
                    style={{ height: 40, padding: '0 12px', borderRadius: 8, border: `1px solid ${PAYMENT_PALETTE.border}`, background: PAYMENT_PALETTE.canvas, fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  >
                    Consumidor Final
                  </button>
                </div>
              </div>

              {/* Suggestions Dropdown: solo con texto escrito */}
              {isCustomerDropdownOpen && customerSearchQuery !== '' && (
                <div style={{ border: `1px solid ${PAYMENT_PALETTE.border}`, borderRadius: 8, background: PAYMENT_PALETTE.canvas, padding: 8, display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 220, overflowY: 'auto' }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: '#64748b', padding: '2px 6px', textTransform: 'uppercase' }}>
                    Clientes que coinciden con «{customerSearchQuery}» (haz clic para seleccionar):
                  </div>
                  {customerSearchMatches.length === 0 ? (
                    <div style={{ padding: '10px 8px', fontSize: 12, color: '#64748b', lineHeight: 1.5 }}>
                      Sin coincidencias. Usa «+ Nuevo Cliente» para registrarlo.
                    </div>
                  ) : (
                    customerSearchMatches.map((c, index) => (
                      <div
                        key={c.id || c.rif || index}
                        onClick={() => {
                          setClientRif(c.rif);
                          setClientName(c.name);
                          if (c.phone) setClientPhone(c.phone);
                          if (c.email) setClientEmail(c.email);
                          if (c.address) setClientAddress(c.address);
                          setCustomerSearch('');
                          setCustomerSaveSuggestion(null);
                          setIsCustomerDropdownOpen(false);
                          showToast(`Cliente seleccionado: ${c.name}`);
                        }}
                        style={{ padding: '8px 10px', borderRadius: 6, cursor: 'pointer', background: '#fff', display: 'flex', justifyContent: 'space-between', fontSize: 12, border: `1px solid ${PAYMENT_PALETTE.border}` }}
                      >
                        <b>{c.name}</b>
                        <span className="muted small">{c.rif}</span>
                      </div>
                    ))
                  )}
                </div>
              )}

              </div>

              <div className="pos-client-col pos-client-form">
              {/* Customer Form Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                <span style={{ fontSize: 12, fontWeight: 800, color: PAYMENT_PALETTE.ink, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                  Datos del Cliente para la Venta
                </span>
                <Button
                  onClick={handleOpenNewCustomerModal}
                  style={{ height: 34, fontSize: 12, background: PAYMENT_PALETTE.anthracite, color: '#fff', border: `1px solid ${PAYMENT_PALETTE.ink}`, padding: '0 18px', borderRadius: PAYMENT_PALETTE.pill, fontWeight: 800, boxShadow: 'none' }}
                >
                  + Nuevo Cliente
                </Button>
              </div>

              {/* Customer Form Fields */}
              <div className="form-grid">
                <div className="field">
                  <label>Cédula / RIF *</label>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      className="input"
                      value={clientRif}
                      onChange={(e) => setClientRif(e.target.value)}
                      placeholder="V-12345678"
                      style={{ flex: 1, minWidth: 0 }}
                      required
                    />
                    <CedulaLookupButton
                      docInput={clientRif}
                      compact
                      onError={(m) => showToast(m, 'info')}
                      onFound={(d) => {
                        // Autocompleta RIF, nombre y dirección desde el registro.
                        applyClientFieldsCedula(d, {
                          setDoc: setClientRif,
                          setName: setClientName,
                          setAddress: setClientAddress
                        }, { name: clientName, address: clientAddress });
                        // Verifica la base de clientes y ofrece guardar si no existe.
                        checkCustomerAfterCedulaLookup(
                          d.identity.rif.trim() || clientRif,
                          d.identity.fullName,
                          buildCedulaLocationText(d.location)
                        );
                      }}
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Nombre / Razón Social *</label>
                  <input
                    className="input"
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div className="form-grid">
                <div className="field">
                  <label>Teléfono (Opcional)</label>
                  <input
                    className="input"
                    value={clientPhone}
                    onChange={(e) => setClientPhone(e.target.value)}
                    placeholder="04125556677"
                  />
                </div>
                <div className="field">
                  <label>Correo Electrónico (Opcional)</label>
                  <input
                    className="input"
                    type="email"
                    value={clientEmail}
                    onChange={(e) => setClientEmail(e.target.value)}
                    placeholder="cliente@correo.com"
                  />
                </div>
              </div>

              <div className="field">
                <label>Dirección Fiscal (Opcional)</label>
                <input
                  className="input"
                  value={clientAddress}
                  onChange={(e) => setClientAddress(e.target.value)}
                  placeholder="Dirección del cliente"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 12 }}>
                <Button
                  variant="primary"
                  onClick={handleConfirmClientData}
                  style={{ fontWeight: 700, padding: '10px 24px', borderRadius: PAYMENT_PALETTE.pill, background: PAYMENT_PALETTE.anthracite, color: '#fff', border: `1px solid ${PAYMENT_PALETTE.ink}` }}
                >
                  Confirmar Datos &gt;
                </Button>
              </div>
              </div>
              </div>
            </div>
          )}

          {/* STEP 2: Métodos de Pago & Bimonetariedad */}
          {checkoutStep === 2 && (
            <div className="pos-checkout-grid">
              
              {/* Summary Left Box */}
              <div className="card pos-summary-card" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <b className="pos-summary-title" style={{ fontSize: 12, textTransform: 'uppercase', color: PAYMENT_PALETTE.ink, fontWeight: 800 }}>
                  Resumen de la Venta
                </b>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="muted">Subtotal:</span>
                    <b>{formatUSD(rawSubtotalUSD)} <span className="muted small">({formatVES(convertUSDtoVES(rawSubtotalUSD, activeRate))})</span></b>
                  </div>
                  {discountPercent > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: PAYMENT_PALETTE.success }}>
                      <span>Descuento ({discountPercent}%):</span>
                      <b>-{formatUSD(discountAmountUSD)}</b>
                    </div>
                  )}
                  {isTaxSubject && (
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="muted">IVA (16%):</span>
                      <b>{formatUSD(taxAmountUSD)}</b>
                    </div>
                  )}
                  {isIgtfApplied && (
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="muted">IGTF (3%):</span>
                      <b>{formatUSD(igtfAmountUSD)}</b>
                    </div>
                  )}
                  {surchargeUSDNum > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span className="muted" style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        Cargo adicional{surchargeReason.trim() ? ` (${surchargeReason.trim()})` : ''}:
                      </span>
                      <b style={{ whiteSpace: 'nowrap' }}>{formatUSD(surchargeUSDNum)}</b>
                    </div>
                  )}
                </div>

                {/* Ajustes: descuento por porcentaje y cargo adicional con motivo */}
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {/* Descuento: se habilita con un check */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: 30, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                      <span>Aplicar descuento (%)</span>
                      <input
                        type="checkbox"
                        checked={discountEnabled}
                        style={{ width: 18, height: 18, cursor: 'pointer', accentColor: PAYMENT_PALETTE.anthracite }}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setDiscountEnabled(checked);
                          if (!checked) {
                            setDiscountPercent(0);
                            setDiscountPercentText('');
                            updatePaymentAmountsForTotals({ discountPct: 0 });
                          }
                        }}
                      />
                    </label>
                    {discountEnabled && (
                      <div className="field" style={{ margin: 0 }}>
                        <label style={{ fontSize: 10, fontWeight: 700 }}>PORCENTAJE DE DESCUENTO</label>
                        <input
                          className="input"
                          type="number"
                          inputMode="decimal"
                          min={0}
                          max={100}
                          step={0.01}
                          value={discountPercentText}
                          placeholder="0"
                          style={{ fontSize: 12.5, padding: '8px 10px', minHeight: 34, height: 34 }}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setDiscountPercentText(raw);
                            const pct = raw.trim() === '' ? 0 : Math.min(100, Math.max(0, Number(raw) || 0));
                            setDiscountPercent(pct);
                            updatePaymentAmountsForTotals({ discountPct: pct });
                          }}
                          onBlur={() => {
                            // Al salir del campo se normaliza el texto visible.
                            setDiscountPercentText(discountPercent > 0 ? String(discountPercent) : '');
                          }}
                        />
                      </div>
                    )}
                  </div>

                  {/* Cargo adicional: se habilita con un check */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px dashed var(--border)', paddingTop: 8 }}>
                    <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: 30, fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                      <span>Cargo adicional</span>
                      <input
                        type="checkbox"
                        checked={surchargeEnabled}
                        style={{ width: 18, height: 18, cursor: 'pointer', accentColor: PAYMENT_PALETTE.anthracite }}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSurchargeEnabled(checked);
                          if (!checked) {
                            setSurchargeAmountUSD('');
                            setSurchargeReason('');
                            updatePaymentAmountsForTotals({ surchargeUSD: 0 });
                          }
                        }}
                      />
                    </label>
                    {surchargeEnabled && (
                      <>
                        <div className="field" style={{ margin: 0 }}>
                          <label style={{ fontSize: 10, fontWeight: 700 }}>MONTO DEL CARGO (USD)</label>
                          <input
                            className="input"
                            type="number"
                            inputMode="decimal"
                            min={0}
                            step={0.01}
                            value={surchargeAmountUSD}
                            placeholder="0.00"
                            style={{ fontSize: 12.5, padding: '8px 10px', minHeight: 34, height: 34 }}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setSurchargeAmountUSD(raw);
                              updatePaymentAmountsForTotals({ surchargeUSD: Math.max(0, Number(raw) || 0) });
                            }}
                          />
                        </div>
                        <div className="field" style={{ margin: 0 }}>
                          <label style={{ fontSize: 10, fontWeight: 700 }}>MOTIVO DEL CARGO</label>
                          <input
                            className="input"
                            type="text"
                            value={surchargeReason}
                            maxLength={300}
                            placeholder="Ej.: flete, instalación, recargo por tarjeta"
                            style={{ fontSize: 12.5, padding: '8px 10px', minHeight: 34, height: 34 }}
                            onChange={(e) => setSurchargeReason(e.target.value)}
                          />
                        </div>
                      </>
                    )}
                  </div>
                </div>

                <div className="pos-summary-total" style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <b className="pos-summary-total-label" style={{ fontSize: 14 }}>Total a pagar:</b>
                  <div style={{ textAlign: 'right' }}>
                    <b className="pos-summary-total-usd" style={{ fontSize: 18, color: PAYMENT_PALETTE.success, display: 'block' }}>
                      {formatUSD(grandTotalUSD)}
                    </b>
                    <span className="muted small pos-summary-total-ves" style={{ fontSize: 12, fontWeight: 700, color: PAYMENT_PALETTE.success }}>
                      {formatVES(grandTotalVES)}
                    </span>
                  </div>
                </div>

                {/* Calculation Toggles */}
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: 30, fontSize: 12, cursor: 'pointer' }}>
                    <span>Sujeto a IVA (16%)</span>
                    <input
                      type="checkbox"
                      checked={isTaxSubject}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setIsTaxSubject(checked);
                        updatePaymentAmountsForTaxes(checked, isIgtfApplied);
                      }}
                    />
                  </label>

                  {(() => {
                    const selectedAcc = dbAccounts.find(a => a.id === currentPaymentMethod);
                    const isAdvanceSelected =
                      currentPaymentMethod === CUSTOMER_ADVANCE_METHOD_ID && hasCustomerAdvance;
                    const isUSDAccount =
                      !isAdvanceSelected && (!selectedAcc || selectedAcc.currency === 'USD');

                    if (isAdvanceSelected || !isUSDAccount) {
                      return (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: '#94a3b8' }}>
                          <span>Aplicar IGTF (3%)</span>
                          <span style={{ fontStyle: 'italic', fontSize: 10, background: '#f1f5f9', padding: '2px 6px', borderRadius: 4 }}>
                            {isAdvanceSelected ? 'No aplica con Saldo Cliente.' : 'No aplica en pagos Bs.'}
                          </span>
                        </div>
                      );
                    }

                    return (
                      <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: 30, fontSize: 12, cursor: 'pointer' }}>
                        <span>Aplicar IGTF (3%)</span>
                        <input
                          type="checkbox"
                          checked={isIgtfApplied}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setIsIgtfApplied(checked);
                            updatePaymentAmountsForTaxes(isTaxSubject, checked);
                          }}
                        />
                      </label>
                    );
                  })()}
                </div>
              </div>

              {/* Payments Configuration Right Box */}
              <div className="card pos-payment-box" style={{ width: '600px', maxWidth: '100%', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
                
                {/* Contado vs Crédito Buttons */}
                <div className="pos-paymode-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <button
                    className="pos-paymode-btn"
                    onClick={() => setPaymentType('CONTADO')}
                    style={{
                      padding: 10,
                      minHeight: 34,
                      borderRadius: PAYMENT_PALETTE.pill,
                      border: paymentType === 'CONTADO' ? `2px solid ${PAYMENT_PALETTE.ink}` : `1px solid ${PAYMENT_PALETTE.secondaryBorder}`,
                      background: paymentType === 'CONTADO' ? PAYMENT_PALETTE.anthracite : '#E2E8F0',
                      color: paymentType === 'CONTADO' ? '#ffffff' : PAYMENT_PALETTE.inkBody,
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    $ AL CONTADO
                  </button>
                  <button
                    className="pos-paymode-btn"
                    onClick={() => setPaymentType('CREDITO')}
                    style={{
                      padding: 10,
                      minHeight: 34,
                      borderRadius: PAYMENT_PALETTE.pill,
                      border: paymentType === 'CREDITO' ? `2px solid ${PAYMENT_PALETTE.ink}` : `1px solid ${PAYMENT_PALETTE.secondaryBorder}`,
                      background: paymentType === 'CREDITO' ? PAYMENT_PALETTE.anthracite : '#E2E8F0',
                      color: paymentType === 'CREDITO' ? '#ffffff' : PAYMENT_PALETTE.inkBody,
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    📄 CRÉDITO (CxC)
                  </button>
                </div>

                {paymentType === 'CONTADO' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    
                    {/* Add Payment Method Line */}
                    <div className="pos-method-line" style={{ border: `1px solid ${PAYMENT_PALETTE.border}`, padding: 14, borderRadius: 20, background: PAYMENT_PALETTE.card, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <div className="form-grid">
                        <div className="field">
                          <label>Cuenta Bancaria / Forma de Pago *</label>
                          {dbAccounts.length === 0 && !hasCustomerAdvance ? (
                            <div style={{ color: '#b91c1c', background: '#fef2f2', border: '1px solid #fca5a5', padding: '10px 14px', borderRadius: 8, fontSize: 11, fontWeight: 700 }}>
                              ⚠️ No hay cuentas bancarias activas registradas en Supabase. Registre una en "Cuentas Bancarias".
                            </div>
                          ) : (
                            <select
                              className="input"
                              value={currentPaymentMethod}
                              onChange={(e) => {
                                const newId = e.target.value;
                                setCurrentPaymentMethod(newId);
                                const currentPaid = Math.round(payments.reduce((sum, p) => sum + p.amountUSD, 0) * 100) / 100;
                                const calcTax = isTaxSubject ? taxableBaseUSD * 0.16 : 0;
                                if (newId === CUSTOMER_ADVANCE_METHOD_ID) {
                                  setIsIgtfApplied(false);
                                  const updatedGrandTotal = Math.round((taxableBaseUSD + calcTax + surchargeUSDNum) * 100) / 100;
                                  const diffUSD = Math.max(0, Math.round((updatedGrandTotal - currentPaid) * 100) / 100);
                                  const applyUSD = Math.min(diffUSD, advanceRemainingUSD);
                                  setCurrentPaymentAmountUSD(applyUSD.toFixed(2));
                                  setCurrentPaymentAmountVES(convertUSDtoVES(applyUSD, activeRate).toFixed(2));
                                  return;
                                }
                                const acc = dbAccounts.find(a => a.id === newId);
                                if (acc) {
                                  const isUSDAccount = acc.currency === 'USD';
                                  setIsIgtfApplied(isUSDAccount);
                                  // CRITICAL: Preserve all existing abonos in payments!
                                  // Calculate remaining difference for the selected account
                                  const calcIgtf = isUSDAccount ? taxableBaseUSD * 0.03 : 0;
                                  const updatedGrandTotal = Math.round((taxableBaseUSD + calcTax + calcIgtf + surchargeUSDNum) * 100) / 100;
                                  const diffUSD = Math.max(0, Math.round((updatedGrandTotal - currentPaid) * 100) / 100);
                                  const diffVES = convertUSDtoVES(diffUSD, activeRate);

                                  if (acc.currency === 'VES') {
                                    setCurrentPaymentAmountVES(diffVES.toFixed(2));
                                    setCurrentPaymentAmountUSD(diffUSD.toFixed(2));
                                  } else {
                                    setCurrentPaymentAmountUSD(diffUSD.toFixed(2));
                                    setCurrentPaymentAmountVES(diffVES.toFixed(2));
                                  }
                                }
                              }}
                            >
                              {dbAccounts.map(acc => (
                                <option key={acc.id} value={acc.id}>
                                  {acc.bank_name} ({acc.currency}) - Saldo: {acc.currency === 'VES' ? formatVES(acc.balance) : formatUSD(acc.balance, '$ ')}
                                </option>
                              ))}
                              {hasCustomerAdvance && (
                                <option value={CUSTOMER_ADVANCE_METHOD_ID}>
                                  Saldo Cliente — {formatUSD(customerAdvanceAvailableUSD)} a favor ({clientRif.trim()})
                                </option>
                              )}
                            </select>
                          )}
                        </div>

                        {/* Currency-dependent input field */}
                        {(() => {
                          if (currentPaymentMethod === CUSTOMER_ADVANCE_METHOD_ID && hasCustomerAdvance) {
                            const pendingBase = remainingUSD > 0 ? remainingUSD : grandTotalUSD;
                            const maxApplyUSD = Math.min(pendingBase, advanceRemainingUSD);
                            return (
                              <div className="field">
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <label>Monto a aplicar con Saldo Cliente ($ USD) *</label>
                                  {advanceRemainingUSD > 0.004 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const applyUSD = Math.min(remainingUSD > 0 ? remainingUSD : grandTotalUSD, advanceRemainingUSD);
                                        setCurrentPaymentAmountUSD(applyUSD.toFixed(2));
                                        setCurrentPaymentAmountVES(convertUSDtoVES(applyUSD, activeRate).toFixed(2));
                                      }}
                                      style={{ background: 'none', border: 'none', color: 'var(--brand-700)', fontSize: 11, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                                    >
                                      Llenar restante (hasta $ {maxApplyUSD.toFixed(2)})
                                    </button>
                                  )}
                                </div>
                                <input
                                  className="input"
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  max={advanceRemainingUSD}
                                  value={currentPaymentAmountUSD}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setCurrentPaymentAmountUSD(val);
                                    const num = parseFloat(val) || 0;
                                    setCurrentPaymentAmountVES(convertUSDtoVES(num, activeRate).toFixed(2));
                                  }}
                                  placeholder={maxApplyUSD.toFixed(2)}
                                />
                                <span className="muted small" style={{ fontSize: 11, marginTop: 2 }}>
                                  Saldo a favor disponible: <b>{formatUSD(advanceRemainingUSD)}</b>. Se descuenta del anticipo del cliente y no entra a ninguna cuenta bancaria.
                                </span>
                              </div>
                            );
                          }
                          const currentAcc = dbAccounts.find(a => a.id === currentPaymentMethod);
                          const isVES = currentAcc?.currency === 'VES';
                          return isVES ? (
                            <div className="field">
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <label>Monto a transferir en Bolívares (Bs. VES) *</label>
                                {remainingUSD > 0.01 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const remVES = convertUSDtoVES(remainingUSD, activeRate);
                                      setCurrentPaymentAmountVES(remVES.toFixed(2));
                                      setCurrentPaymentAmountUSD(remainingUSD.toFixed(2));
                                    }}
                                    style={{ background: 'none', border: 'none', color: 'var(--brand-700)', fontSize: 11, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                                  >
                                    Llenar restante (Bs. {convertUSDtoVES(remainingUSD, activeRate).toFixed(2)})
                                  </button>
                                )}
                              </div>
                              <input
                                className="input"
                                type="number"
                                step="0.01"
                                value={currentPaymentAmountVES}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCurrentPaymentAmountVES(val);
                                  const num = parseFloat(val) || 0;
                                  const calculatedUSD = Math.round((num / activeRate) * 100) / 100;
                                  setCurrentPaymentAmountUSD(calculatedUSD.toFixed(2));
                                }}
                                placeholder={convertUSDtoVES(remainingUSD, activeRate).toFixed(2)}
                              />
                            </div>
                          ) : (
                            <div className="field">
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <label>Monto a pagar en Dólares ($ USD) *</label>
                                {remainingUSD > 0.01 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCurrentPaymentAmountUSD(remainingUSD.toFixed(2));
                                      setCurrentPaymentAmountVES(convertUSDtoVES(remainingUSD, activeRate).toFixed(2));
                                    }}
                                    style={{ background: 'none', border: 'none', color: 'var(--brand-700)', fontSize: 11, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                                  >
                                    Llenar restante ($ {remainingUSD.toFixed(2)})
                                  </button>
                                )}
                              </div>
                              <input
                                className="input"
                                type="number"
                                step="0.01"
                                value={currentPaymentAmountUSD}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setCurrentPaymentAmountUSD(val);
                                  const num = parseFloat(val) || 0;
                                  const calculatedVES = convertUSDtoVES(num, activeRate);
                                  setCurrentPaymentAmountVES(calculatedVES.toFixed(2));
                                }}
                                placeholder={remainingUSD.toString()}
                              />
                            </div>
                          );
                        })()}
                      </div>

                      <div className="pos-method-actions" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        {(() => {
                          if (currentPaymentMethod === CUSTOMER_ADVANCE_METHOD_ID && hasCustomerAdvance) {
                            const applyUSD = Math.min(parseFloat(currentPaymentAmountUSD) || 0, advanceRemainingUSD);
                            return (
                              <span className="pos-rate-pill" style={{ background: PAYMENT_PALETTE.yellow, color: PAYMENT_PALETTE.inkBody, fontSize: 11, fontWeight: 700, padding: '6px 12px', borderRadius: PAYMENT_PALETTE.pill, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                Saldo Cliente a aplicar: <b>{formatUSD(applyUSD)}</b> (disponible {formatUSD(advanceRemainingUSD)})
                              </span>
                            );
                          }
                          const currentAcc = dbAccounts.find(a => a.id === currentPaymentMethod);
                          const isVES = currentAcc?.currency === 'VES';
                          return (
                            <span className="pos-rate-pill" style={{ background: PAYMENT_PALETTE.yellow, color: PAYMENT_PALETTE.inkBody, fontSize: 11, fontWeight: 700, padding: '6px 12px', borderRadius: PAYMENT_PALETTE.pill, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                              {isVES ? (
                                <>Equivale a: <b>{formatUSD(parseFloat(currentPaymentAmountUSD) || 0, '$')}</b> (Tasa oficial BCV: Bs. {activeRate.toFixed(2)})</>
                              ) : (
                                <>Equivale a: <b>{formatVES(convertUSDtoVES(parseFloat(currentPaymentAmountUSD) || 0, activeRate))}</b></>
                              )}
                            </span>
                          );
                        })()}
                        <Button
                          onClick={handleAddPayment}
                          style={{ background: '#111827', fontSize: 11, fontWeight: 800, borderRadius: PAYMENT_PALETTE.pill, border: '1px solid #111827', color: '#fff', padding: '0 18px', height: 34, boxShadow: 'none' }}
                        >
                          + Abonar a cuenta
                        </Button>
                      </div>
                    </div>

                    {/* Recorded Payments List (Multi-abonos) */}
                    {payments.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, fontWeight: 700, color: '#475569', textTransform: 'uppercase' }}>
                          <span>Abonos Registrados ({payments.length})</span>
                          <span style={{ color: PAYMENT_PALETTE.success }}>Total Abonado: {formatUSD(totalPaidUSD)}</span>
                        </div>
                        {payments.map((p, idx) => (
                          <div
                            key={p.id}
                            style={{
                              border: `1px solid ${PAYMENT_PALETTE.border}`,
                              borderRadius: 16,
                              padding: '8px 12px',
                              background: '#fff',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontSize: 12
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ background: '#f1f5f9', color: '#475569', fontSize: 10, fontWeight: 800, padding: '2px 6px', borderRadius: 4 }}>
                                #{idx + 1}
                              </span>
                              <div>
                                <b>{p.method}</b>
                                <span className="muted small" style={{ display: 'block' }}>
                                  Abono: {p.method.includes('VES') ? formatVES(p.amountVES) : formatUSD(p.amountUSD, '$')}
                                </span>
                              </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div style={{ textAlign: 'right' }}>
                                <b>{formatUSD(p.amountUSD)}</b>
                                <span className="muted small" style={{ display: 'block', fontSize: 10 }}>
                                  {formatVES(p.amountVES)}
                                </span>
                              </div>
                              <button
                                onClick={() => removePayment(p.id)}
                                style={{ background: 'transparent', border: 'none', color: '#DC2626', cursor: 'pointer', padding: 4 }}
                                title="Eliminar este abono"
                              >
                                <X size={15} />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Distribution Badge */}
                    <div
                      className="pos-remaining-badge"
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        background: remainingUSD <= 0.01 ? '#ecfdf5' : PAYMENT_PALETTE.yellow,
                        border: remainingUSD <= 0.01 ? '1px solid #bbf7d0' : `1px solid ${PAYMENT_PALETTE.yellowAlt}`,
                        color: remainingUSD <= 0.01 ? PAYMENT_PALETTE.success : PAYMENT_PALETTE.inkBody,
                        fontSize: 12,
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {remainingUSD <= 0.01 ? (
                          <>
                            <CheckCircle size={16} /> ¡Monto total distribuido perfectamente! ({formatUSD(totalPaidUSD)} de {formatUSD(grandTotalUSD)})
                          </>
                        ) : (
                          <>
                            <AlertCircle size={16} /> Restante por distribuir: {formatUSD(remainingUSD)} ({formatVES(convertUSDtoVES(remainingUSD, activeRate))})
                          </>
                        )}
                      </div>
                      {remainingUSD > 0.01 && (
                        <span style={{ fontSize: 11, fontWeight: 700, color: PAYMENT_PALETTE.ink }}>
                          Abonado: {formatUSD(totalPaidUSD)} / {formatUSD(grandTotalUSD)}
                        </span>
                      )}
                    </div>

                  </div>
                ) : (
                  /* CRÉDITO (CxC) SECTION */
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    {(() => {
                      const isCustomerValid = 
                        Boolean(clientName && clientName.trim() !== '' && clientName.trim() !== 'Consumidor final') &&
                        Boolean(clientRif && clientRif.trim() !== '') &&
                        Boolean(clientPhone && clientPhone.trim() !== '') &&
                        Boolean(clientAddress && clientAddress.trim() !== '');

                      return isCustomerValid ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                          {/* 1. Resumen del Cliente Deudor */}
                          <div style={{ background: PAYMENT_PALETTE.canvas, padding: 16, borderRadius: 8, border: `1px solid ${PAYMENT_PALETTE.border}`, display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <b style={{ fontSize: 13, color: '#1e293b' }}>Autorización de Cuenta por Cobrar (CxC)</b>
                              <Badge tone="accent">Crédito Comercial</Badge>
                            </div>
                            <div style={{ fontSize: 12, color: '#334155', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, background: '#fff', padding: 12, borderRadius: 6, border: `1px solid ${PAYMENT_PALETTE.border}` }}>
                              <div>
                                <span className="muted small" style={{ display: 'block' }}>Cliente Deudor:</span>
                                <b>{clientName}</b>
                              </div>
                              <div>
                                <span className="muted small" style={{ display: 'block' }}>Cédula / RIF:</span>
                                <b>{clientRif}</b>
                              </div>
                              <div>
                                <span className="muted small" style={{ display: 'block' }}>Teléfono:</span>
                                <span>{clientPhone}</span>
                              </div>
                              <div>
                                <span className="muted small" style={{ display: 'block' }}>Dirección:</span>
                                <span>{clientAddress}</span>
                              </div>
                            </div>
                          </div>

                          {/* 2. Sección: ¿El cliente desea abonar algo de capital inicial? */}
                          <div style={{ background: '#fff', border: `1px solid ${PAYMENT_PALETTE.border}`, borderRadius: 8, padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', margin: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <input
                                  type="checkbox"
                                  checked={hasInitialCapitalDownPayment}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setHasInitialCapitalDownPayment(checked);
                                    if (checked) {
                                      if (!initialCapitalBankId && dbAccounts.length > 0) {
                                        setInitialCapitalBankId(dbAccounts[0].id);
                                      }
                                    } else {
                                      setInitialCapitalAmountUSD('');
                                      setInitialCapitalAmountVES('');
                                      setInitialCapitalReference('');
                                    }
                                  }}
                                  style={{ width: 18, height: 18, accentColor: 'var(--brand-600)', cursor: 'pointer' }}
                                />
                                <div>
                                  <b style={{ fontSize: 13, color: '#0f172a' }}>¿El cliente desea abonar algo de capital inicial?</b>
                                  <span className="muted small" style={{ display: 'block', fontSize: 11, color: '#64748b' }}>
                                    El abono se cargará directamente a una cuenta bancaria existente y el saldo restante quedará en Cuenta por Cobrar.
                                  </span>
                                </div>
                              </div>
                              <span style={{
                                fontSize: 11,
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: 6,
                                background: hasInitialCapitalDownPayment ? '#ecfdf5' : '#f1f5f9',
                                color: hasInitialCapitalDownPayment ? '#047857' : '#64748b',
                                border: hasInitialCapitalDownPayment ? '1px solid #a7f3d0' : '1px solid #e2e8f0'
                              }}>
                                {hasInitialCapitalDownPayment ? 'Abono Activado' : 'Sin Abono Inicial'}
                              </span>
                            </label>

                            {hasInitialCapitalDownPayment && (
                              <div style={{ borderTop: '1px dashed #e2e8f0', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
                                {/* Selector de Cuenta Bancaria Existente */}
                                <div className="field">
                                  <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                                    Cuenta Bancaria de Destino (donde ingresa el capital abonado) *
                                  </label>
                                  {dbAccounts.length === 0 ? (
                                    <div style={{ color: '#b91c1c', background: '#fef2f2', border: '1px solid #fca5a5', padding: '8px 12px', borderRadius: 6, fontSize: 11, fontWeight: 700 }}>
                                      ⚠️ No hay cuentas bancarias activas registradas. Vaya a "Cuentas Bancarias" para registrar una.
                                    </div>
                                  ) : (
                                    <select
                                      className="input"
                                      value={initialCapitalBankId || (dbAccounts[0]?.id || '')}
                                      onChange={(e) => {
                                        const newId = e.target.value;
                                        setInitialCapitalBankId(newId);
                                        const acc = dbAccounts.find(a => a.id === newId);
                                        if (acc) {
                                          const curUSD = parseFloat(initialCapitalAmountUSD) || 0;
                                          if (curUSD > 0) {
                                            if (acc.currency === 'VES') {
                                              setInitialCapitalAmountVES(convertUSDtoVES(curUSD, activeRate).toFixed(2));
                                            } else {
                                              setInitialCapitalAmountUSD(curUSD.toFixed(2));
                                            }
                                          }
                                        }
                                      }}
                                    >
                                      {dbAccounts.map(acc => (
                                        <option key={acc.id} value={acc.id}>
                                          {acc.bank_name} ({acc.currency}) — Saldo actual: {acc.currency === 'VES' ? formatVES(acc.balance) : formatUSD(acc.balance, '$ ')}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </div>

                                {/* Monto a Abonar (Bimonetario según la moneda de la cuenta bancaria seleccionada) */}
                                {(() => {
                                  const curAcc = dbAccounts.find(a => a.id === (initialCapitalBankId || dbAccounts[0]?.id));
                                  const isVES = curAcc?.currency === 'VES';
                                  const numUSD = parseFloat(initialCapitalAmountUSD) || 0;
                                  const isExceeding = numUSD > grandTotalUSD + 0.01;

                                  return (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                                      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                        {isVES ? (
                                          <>
                                            <div className="field">
                                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <label style={{ fontSize: 12, fontWeight: 700 }}>Monto a Abonar en Bolívares (Bs. VES) *</label>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    const maxVES = convertUSDtoVES(grandTotalUSD, activeRate);
                                                    setInitialCapitalAmountVES(maxVES.toFixed(2));
                                                    setInitialCapitalAmountUSD(grandTotalUSD.toFixed(2));
                                                  }}
                                                  style={{ background: 'none', border: 'none', color: 'var(--brand-700)', fontSize: 11, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                                                >
                                                  Total (Bs. {convertUSDtoVES(grandTotalUSD, activeRate).toFixed(2)})
                                                </button>
                                              </div>
                                              <input
                                                className="input"
                                                type="number"
                                                step="0.01"
                                                placeholder="0.00"
                                                value={initialCapitalAmountVES}
                                                onChange={(e) => {
                                                  const val = e.target.value;
                                                  setInitialCapitalAmountVES(val);
                                                  const n = parseFloat(val) || 0;
                                                  const calcUSD = Math.round((n / activeRate) * 100) / 100;
                                                  setInitialCapitalAmountUSD(calcUSD.toFixed(2));
                                                }}
                                              />
                                              <span className="muted small" style={{ fontSize: 11, marginTop: 2 }}>
                                                Equivale a: <b>${numUSD.toFixed(2)} USD</b> (Tasa oficial BCV: Bs. {activeRate.toFixed(2)})
                                              </span>
                                            </div>

                                            <div className="field">
                                              <label style={{ fontSize: 12, fontWeight: 700 }}>Equivalente en Dólares ($ USD)</label>
                                              <input
                                                className="input"
                                                type="number"
                                                step="0.01"
                                                placeholder="0.00"
                                                value={initialCapitalAmountUSD}
                                                onChange={(e) => {
                                                  const val = e.target.value;
                                                  setInitialCapitalAmountUSD(val);
                                                  const n = parseFloat(val) || 0;
                                                  const calcVES = convertUSDtoVES(n, activeRate);
                                                  setInitialCapitalAmountVES(calcVES.toFixed(2));
                                                }}
                                              />
                                            </div>
                                          </>
                                        ) : (
                                          <>
                                            <div className="field">
                                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <label style={{ fontSize: 12, fontWeight: 700 }}>Monto a Abonar en Dólares ($ USD) *</label>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setInitialCapitalAmountUSD(grandTotalUSD.toFixed(2));
                                                    setInitialCapitalAmountVES(convertUSDtoVES(grandTotalUSD, activeRate).toFixed(2));
                                                  }}
                                                  style={{ background: 'none', border: 'none', color: 'var(--brand-700)', fontSize: 11, fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}
                                                >
                                                  Total (${grandTotalUSD.toFixed(2)})
                                                </button>
                                              </div>
                                              <input
                                                className="input"
                                                type="number"
                                                step="0.01"
                                                placeholder="0.00"
                                                value={initialCapitalAmountUSD}
                                                onChange={(e) => {
                                                  const val = e.target.value;
                                                  setInitialCapitalAmountUSD(val);
                                                  const n = parseFloat(val) || 0;
                                                  const calcVES = convertUSDtoVES(n, activeRate);
                                                  setInitialCapitalAmountVES(calcVES.toFixed(2));
                                                }}
                                              />
                                              <span className="muted small" style={{ fontSize: 11, marginTop: 2 }}>
                                                Equivale a: <b>Bs. {convertUSDtoVES(numUSD, activeRate).toFixed(2)}</b>
                                              </span>
                                            </div>

                                            <div className="field">
                                              <label style={{ fontSize: 12, fontWeight: 700 }}>Equivalente en Bolívares (Bs. VES)</label>
                                              <input
                                                className="input"
                                                type="number"
                                                step="0.01"
                                                placeholder="0.00"
                                                value={initialCapitalAmountVES}
                                                onChange={(e) => {
                                                  const val = e.target.value;
                                                  setInitialCapitalAmountVES(val);
                                                  const n = parseFloat(val) || 0;
                                                  const calcUSD = Math.round((n / activeRate) * 100) / 100;
                                                  setInitialCapitalAmountUSD(calcUSD.toFixed(2));
                                                }}
                                              />
                                            </div>
                                          </>
                                        )}
                                      </div>

                                      {/* Atajos rápidos de porcentaje */}
                                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                        <span style={{ fontSize: 10, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Atajos de abono:</span>
                                        {[0.25, 0.5, 0.75].map(pct => {
                                          const amt = Math.round(grandTotalUSD * pct * 100) / 100;
                                          return (
                                            <button
                                              key={pct}
                                              type="button"
                                              onClick={() => {
                                                setInitialCapitalAmountUSD(amt.toFixed(2));
                                                setInitialCapitalAmountVES(convertUSDtoVES(amt, activeRate).toFixed(2));
                                              }}
                                              style={{
                                                background: PAYMENT_PALETTE.yellow,
                                                border: `1px solid ${PAYMENT_PALETTE.yellowAlt}`,
                                                borderRadius: PAYMENT_PALETTE.pill,
                                                padding: '3px 10px',
                                                fontSize: 11,
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                color: PAYMENT_PALETTE.ink
                                              }}
                                            >
                                              {pct * 100}% (${amt.toFixed(2)})
                                            </button>
                                          );
                                        })}
                                      </div>

                                      {/* Referencia bancaria opcional */}
                                      <div className="field">
                                        <label style={{ fontSize: 11, fontWeight: 600, color: '#475569' }}>
                                          Referencia Bancaria / N° de Operación (Opcional)
                                        </label>
                                        <input
                                          className="input"
                                          placeholder="Ej: 054129 o REF-ABONO"
                                          value={initialCapitalReference}
                                          onChange={(e) => setInitialCapitalReference(e.target.value)}
                                        />
                                      </div>

                                      {/* Advertencia si supera el total */}
                                      {isExceeding && (
                                        <div style={{ color: '#b91c1c', background: '#fef2f2', border: '1px solid #fca5a5', padding: '8px 12px', borderRadius: 6, fontSize: 11, fontWeight: 600 }}>
                                          ⚠️ El abono (${numUSD.toFixed(2)}) no puede exceder el total a pagar de la venta (${grandTotalUSD.toFixed(2)}).
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}
                              </div>
                            )}
                          </div>

                          {/* 3. Resumen del Crédito y Abono */}
                          {(() => {
                            const abonoUSD = hasInitialCapitalDownPayment ? (parseFloat(initialCapitalAmountUSD) || 0) : 0;
                            const abonoVES = convertUSDtoVES(abonoUSD, activeRate);
                            const remUSD = Math.max(0, Math.round((grandTotalUSD - abonoUSD) * 100) / 100);
                            const remVES = convertUSDtoVES(remUSD, activeRate);
                            const targetBank = dbAccounts.find(a => a.id === (initialCapitalBankId || dbAccounts[0]?.id));

                            return (
                              <div style={{ fontSize: 12, color: '#1e293b', background: hasInitialCapitalDownPayment && abonoUSD > 0 ? '#f0fdf4' : PAYMENT_PALETTE.canvas, padding: 12, borderRadius: 6, border: hasInitialCapitalDownPayment && abonoUSD > 0 ? '1px solid #bbf7d0' : `1px solid ${PAYMENT_PALETTE.border}`, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <span style={{ fontWeight: 600, color: '#475569' }}>Total de la Venta:</span>
                                  <b>{formatUSD(grandTotalUSD)} <span className="muted small">({formatVES(grandTotalVES)})</span></b>
                                </div>
                                {hasInitialCapitalDownPayment && abonoUSD > 0 && (
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: PAYMENT_PALETTE.success }}>
                                    <span>Abono de Capital inicial a cargar en {targetBank ? `${targetBank.bank_name} (${targetBank.currency})` : 'cuenta bancaria'}:</span>
                                    <b>-{formatUSD(abonoUSD)} <span className="muted small">(-{formatVES(abonoVES)})</span></b>
                                  </div>
                                )}
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px dashed #cbd5e1', paddingTop: 6, fontSize: 13, fontWeight: 800 }}>
                                  <span style={{ color: remUSD > 0 ? '#1e293b' : PAYMENT_PALETTE.success }}>Saldo Restante en Cuenta por Cobrar (CxC):</span>
                                  <span style={{ color: remUSD > 0 ? PAYMENT_PALETTE.danger : PAYMENT_PALETTE.success }}>
                                    {formatUSD(remUSD)} <span style={{ fontSize: 11, fontWeight: 700, color: PAYMENT_PALETTE.success }}>({formatVES(remVES)})</span>
                                  </span>
                                </div>
                                <div style={{ fontSize: 11, color: '#475569', marginTop: 2 }}>
                                  {remUSD > 0 ? (
                                    <>
                                      El saldo restante de <b>{formatUSD(remUSD)}</b> quedará registrado en <b>Cuentas por Cobrar</b> con estado <b>{abonoUSD > 0 ? 'PARCIAL' : 'PENDIENTE'}</b>. Al cobrar en Bolívares se liquidará a la tasa oficial BCV del día del cobro.
                                    </>
                                  ) : (
                                    <b style={{ color: '#15803d' }}>
                                      ✓ El abono cubre el total de la venta. Se asentará la CxC con saldo $0.00 y estado PAGADA.
                                    </b>
                                  )}
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      ) : (
                        <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', padding: 16, borderRadius: 8, display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', color: '#991b1b' }}>
                            <AlertCircle size={18} />
                            <b style={{ fontSize: 13 }}>Datos Requeridos Incompletos para Venta a Crédito</b>
                          </div>
                          <p style={{ margin: 0, fontSize: 12, color: '#7f1d1d', lineHeight: 1.5 }}>
                            Para emitir una venta a crédito y asentar la Cuenta por Cobrar (CxC), el cliente debe contar con información legal completa: <b>Nombre real</b> (no Consumidor Final), <b>Cédula o RIF válido</b>, <b>Teléfono de contacto</b> y <b>Dirección fiscal/física</b>.
                          </p>
                          <button
                            type="button"
                            onClick={() => setCheckoutStep(1)}
                            className="button"
                            style={{ height: 34, padding: '0 14px', borderRadius: 6, background: '#dc2626', color: '#fff', border: 'none', fontSize: 11, fontWeight: 700, width: 'fit-content', cursor: 'pointer' }}
                          >
                            ← Ir al Paso 1 para Completar Datos del Cliente
                          </button>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Actions */}
                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10 }}>
                  <Button
                    style={{ background: '#fff', borderRadius: PAYMENT_PALETTE.pill, border: `1px solid ${PAYMENT_PALETTE.secondaryBorder}`, color: PAYMENT_PALETTE.inkBody, fontWeight: 600 }}
                    onClick={() => setCheckoutStep(1)}
                  >
                    Anterior
                  </Button>
                  <Button
                    variant="primary"
                    style={{ fontWeight: 700, borderRadius: PAYMENT_PALETTE.pill, background: PAYMENT_PALETTE.anthracite, color: '#fff', border: `1px solid ${PAYMENT_PALETTE.ink}`, padding: '10px 24px' }}
                    onClick={() => {
                      if (paymentType === 'CONTADO') {
                        let finalPayments = [...payments];
                        const isAdvanceMethod = currentPaymentMethod === CUSTOMER_ADVANCE_METHOD_ID;

                        // Si no hay ningún abono guardado previamente, usar el método seleccionado.
                        if (finalPayments.length === 0 && currentPaymentMethod) {
                          if (isAdvanceMethod) {
                            if (!hasCustomerAdvance) {
                              showToast('El cliente no tiene saldo a favor disponible.', 'info');
                              return;
                            }
                            const availableApply = Math.min(grandTotalUSD, advanceRemainingUSD);
                            if (availableApply + 0.004 < grandTotalUSD) {
                              showToast(
                                `El Saldo Cliente cubre ${formatUSD(availableApply)} de ${formatUSD(grandTotalUSD)}. Aplica ese monto con "+ Abonar a cuenta" y cubre el restante con otro método.`,
                                'info'
                              );
                              return;
                            }
                            const singlePayment: PaymentEntry = {
                              id: `ABONO-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
                              method: 'Saldo Cliente (USD)',
                              amountUSD: availableApply,
                              amountVES: convertUSDtoVES(availableApply, activeRate),
                              isCustomerAdvance: true
                            };
                            finalPayments = [singlePayment];
                            setPayments(finalPayments);
                          } else {
                            const acc = dbAccounts.find(a => a.id === currentPaymentMethod);
                            const isVES = acc?.currency === 'VES';
                            const numVES = parseFloat(currentPaymentAmountVES) || 0;
                            const numUSD = parseFloat(currentPaymentAmountUSD) || 0;

                            const pUSD = isVES
                              ? (numVES > 0 ? Math.round((numVES / activeRate) * 100) / 100 : grandTotalUSD)
                              : (numUSD > 0 ? numUSD : grandTotalUSD);
                            const pVES = isVES ? (numVES > 0 ? numVES : convertUSDtoVES(pUSD, activeRate)) : convertUSDtoVES(pUSD, activeRate);

                            const singlePayment: PaymentEntry = {
                              id: `ABONO-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
                              method: acc ? `${acc.bank_name} (${acc.currency})` : 'Efectivo / Caja Mostrador (USD)',
                              amountUSD: pUSD,
                              amountVES: pVES,
                              bank_account_id: acc?.id || 'ACC-CASH-DEFAULT'
                            };
                            finalPayments = [singlePayment];
                            setPayments(finalPayments);
                          }
                        }

                        const currentTotalPaid = Math.round(finalPayments.reduce((sum, p) => sum + p.amountUSD, 0) * 100) / 100;
                        const currRemaining = Math.max(0, Math.round((grandTotalUSD - currentTotalPaid) * 100) / 100);

                        // Si aún queda una diferencia por cubrir
                        if (currRemaining > 0.05) {
                          if (isAdvanceMethod) {
                            if (!hasCustomerAdvance) {
                              showToast('El cliente no tiene saldo a favor disponible.', 'info');
                              return;
                            }
                            const enteredAdvance = parseFloat(currentPaymentAmountUSD) || 0;
                            if (!(enteredAdvance > 0)) {
                              showToast('Ingresa el monto de Saldo Cliente a aplicar.', 'info');
                              return;
                            }
                            if (enteredAdvance > advanceRemainingUSD + 0.01) {
                              showToast(`El cliente solo tiene ${formatUSD(advanceRemainingUSD)} de saldo a favor disponible.`, 'info');
                              return;
                            }
                            if (Math.abs(enteredAdvance - currRemaining) <= 0.05 || enteredAdvance + 0.004 >= currRemaining) {
                              const applyUSD = Math.min(enteredAdvance, currRemaining, advanceRemainingUSD);
                              const autoPayment: PaymentEntry = {
                                id: `ABONO-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
                                method: 'Saldo Cliente (USD)',
                                amountUSD: applyUSD,
                                amountVES: convertUSDtoVES(applyUSD, activeRate),
                                isCustomerAdvance: true
                              };
                              finalPayments = [...finalPayments, autoPayment];
                              setPayments(finalPayments);
                            } else {
                              showToast(`Falta cubrir ${formatUSD(currRemaining)} del total. Aplica el Saldo Cliente con "+ Abonar a cuenta" o completa el monto para cubrir el restante.`, 'info');
                              return;
                            }
                          } else {
                            const acc = dbAccounts.find(a => a.id === currentPaymentMethod);
                            const isVES = acc?.currency === 'VES';
                            const enteredUSD = isVES
                              ? (parseFloat(currentPaymentAmountVES) ? Math.round((parseFloat(currentPaymentAmountVES) / activeRate) * 100) / 100 : 0)
                              : (parseFloat(currentPaymentAmountUSD) || 0);

                            // Si el monto en pantalla corresponde a la diferencia restante, abonarlo automáticamente y continuar
                            if (Math.abs(enteredUSD - currRemaining) <= 0.05 && enteredUSD > 0) {
                              const autoPayment: PaymentEntry = {
                                id: `ABONO-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
                                method: acc ? `${acc.bank_name} (${acc.currency})` : 'Cuenta Bancaria',
                                amountUSD: currRemaining,
                                amountVES: isVES ? convertUSDtoVES(currRemaining, activeRate) : convertUSDtoVES(currRemaining, activeRate),
                                bank_account_id: acc?.id || 'ACC-CASH-DEFAULT'
                              };
                              finalPayments = [...finalPayments, autoPayment];
                              setPayments(finalPayments);
                            } else {
                              showToast(`Falta cubrir ${formatUSD(currRemaining)} del total. Añada el abono restante con "+ Abonar a cuenta" o seleccione Crédito.`, 'info');
                              return;
                            }
                          }
                        }
                      } else if (paymentType === 'CREDITO') {
                        // Validaciones de abono inicial de capital en Crédito
                        if (hasInitialCapitalDownPayment) {
                          const numUSD = parseFloat(initialCapitalAmountUSD) || 0;
                          if (numUSD <= 0) {
                            showToast('Por favor ingrese el monto a abonar de capital o desactive la casilla de abono.', 'info');
                            return;
                          }
                          if (numUSD > grandTotalUSD + 0.01) {
                            showToast(`El abono ($${numUSD.toFixed(2)}) no puede exceder el total a pagar ($${grandTotalUSD.toFixed(2)}).`, 'info');
                            return;
                          }
                        }
                      }
                      setCheckoutStep(3);
                      updateCorrelativeForDocType(documentType === 'ESPERA' ? 'FACTURA' : documentType);
                    }}
                    disabled={
                      paymentType === 'CONTADO' 
                        ? (payments.length === 0 && (!currentPaymentMethod || (parseFloat(currentPaymentAmountUSD) <= 0 && parseFloat(currentPaymentAmountVES) <= 0)))
                        : !(
                            clientName && clientName.trim() !== '' && clientName.trim() !== 'Consumidor final' &&
                            clientRif && clientRif.trim() !== '' &&
                            clientPhone && clientPhone.trim() !== '' &&
                            clientAddress && clientAddress.trim() !== '' &&
                            (!hasInitialCapitalDownPayment || ((parseFloat(initialCapitalAmountUSD) || 0) > 0 && (parseFloat(initialCapitalAmountUSD) || 0) <= grandTotalUSD + 0.01))
                          )
                    }
                  >
                    Siguiente &gt;
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Resumen y Emisión del Documento (Matching Image 6 layout) */}
          {checkoutStep === 3 && (
            <div className="pos-checkout-grid pos-checkout-grid--issue">
              
              {/* LEFT COLUMN: RESUMEN DE COMPRA (List of items in the sale) */}
              <div className="card pos-summary-card pos-purchase-summary" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <b className="pos-summary-title" style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>
                  RESUMEN DE COMPRA
                </b>

                <div className="pos-purchase-list" style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 380, overflowY: 'auto' }}>
                  {cart.map(item => {
                    const itemTotalVES = convertUSDtoVES(item.priceUSD * item.quantity, activeRate);
                    return (
                      <div
                        key={item.sku}
                        style={{
                          border: '1px solid var(--border)',
                          borderRadius: 8,
                          padding: '10px 12px',
                          background: '#fafbfc',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center'
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 700, color: '#1e293b' }}>
                            {item.name}
                          </div>
                          <span className="muted small" style={{ fontSize: 11 }}>
                            ${item.priceUSD.toFixed(2)} × {item.quantity}
                          </span>
                          <span className="muted small" style={{ display: 'block', fontSize: 10, color: '#15803D' }}>
                            ≈ {formatVES(itemTotalVES)}
                          </span>
                        </div>

                        <span
                          style={{
                            background: '#e2e8f0',
                            color: '#334155',
                            fontSize: 11,
                            fontWeight: 800,
                            padding: '4px 8px',
                            borderRadius: 6
                          }}
                        >
                          X{item.quantity}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="pos-purchase-client" style={{ borderTop: '1px solid var(--border)', paddingTop: 10, fontSize: 11, color: '#64748b' }}>
                  <span><b>Cliente:</b> {clientName} ({clientRif})</span>
                </div>
              </div>

              {/* RIGHT COLUMN: TIPO DE COMPROBANTE & FINANCIAL SUMMARY */}
              <div className="card pos-issue-box" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
                
                {/* Header */}
                <div style={{ display: 'flex', justifyContent: 'flex-start', alignItems: 'center' }}>
                  <label style={{ fontSize: 11, fontWeight: 800, color: '#475569', textTransform: 'uppercase', margin: 0 }}>
                    TIPO DE DOCUMENTO
                  </label>
                </div>

                {/* Option 3 buttons */}
                <div className="pos-doctype-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                  <div
                    onClick={() => {
                      setDocumentType('FACTURA');
                      updateCorrelativeForDocType('FACTURA');
                    }}
                    className="pos-doctype-btn"
                    style={{
                      border: documentType === 'FACTURA' ? '2px solid #0a2540' : '1px solid var(--border)',
                      padding: 8,
                      borderRadius: 8,
                      cursor: 'pointer',
                      background: documentType === 'FACTURA' ? '#0a2540' : '#fff',
                      color: documentType === 'FACTURA' ? '#fff' : '#1e293b',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      transition: 'all 0.15s ease',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    <FileText size={16} />
                    <b style={{ fontSize: 11.5 }}>FACTURA</b>
                  </div>

                  <div
                    onClick={() => {
                      setDocumentType('NOTA');
                      updateCorrelativeForDocType('NOTA');
                    }}
                    className="pos-doctype-btn"
                    style={{
                      border: documentType === 'NOTA' ? '2px solid #15803D' : '1px solid var(--border)',
                      padding: 8,
                      borderRadius: 8,
                      cursor: 'pointer',
                      background: documentType === 'NOTA' ? '#15803D' : '#fff',
                      color: documentType === 'NOTA' ? '#fff' : '#1e293b',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      transition: 'all 0.15s ease',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    <FileText size={16} />
                    <b style={{ fontSize: 11.5 }}>NOTA</b>
                  </div>

                  <div
                    onClick={() => setDocumentType('ESPERA')}
                    className="pos-doctype-btn"
                    style={{
                      border: documentType === 'ESPERA' ? '2px solid #D97706' : '1px solid var(--border)',
                      padding: 8,
                      borderRadius: 8,
                      cursor: 'pointer',
                      background: documentType === 'ESPERA' ? '#D97706' : '#fff',
                      color: documentType === 'ESPERA' ? '#fff' : '#1e293b',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      transition: 'all 0.15s ease',
                      whiteSpace: 'nowrap'
                    }}
                  >
                    <Clock size={16} />
                    <b style={{ fontSize: 11.5 }}>ESPERA</b>
                  </div>
                </div>

                {/* Form fields: Fecha & Número */}
                {documentType !== 'ESPERA' && (
                  <div className="form-grid pos-doc-fields" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 8 }}>
                    <div className="field">
                      <label style={{ fontSize: 10, fontWeight: 700 }}>FECHA</label>
                      <input className="input" style={{ fontSize: 12.5, padding: '8px 10px' }} value={new Date().toLocaleDateString('es-VE')} disabled />
                    </div>
                    <div className="field">
                      <label style={{ fontSize: 10, fontWeight: 700 }}>{documentType === 'FACTURA' ? 'NÚMERO DE FACTURA' : 'NÚMERO DE NOTA'}</label>
                      <input
                        className="input"
                        style={{ fontSize: 12.5, padding: '8px 10px' }}
                        value={invoiceNumber}
                        onChange={(e) => setInvoiceNumber(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {/* Detailed financial breakdown as in Image 6 */}
                <div className="pos-issue-breakdown" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="muted">Subtotal:</span>
                    <b>{formatUSD(rawSubtotalUSD)} <span className="muted small">({formatVES(convertUSDtoVES(rawSubtotalUSD, activeRate))})</span></b>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: '#15803D' }}>
                    <span>Descuento{discountPercent > 0 ? ` (${discountPercent}%)` : ''}:</span>
                    <b>-{formatUSD(discountAmountUSD)} <span className="muted small">({formatVES(convertUSDtoVES(discountAmountUSD, activeRate))})</span></b>
                  </div>
                  {isTaxSubject && (
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="muted">IVA (16%):</span>
                      <b>{formatUSD(taxAmountUSD)} <span className="muted small">({formatVES(convertUSDtoVES(taxAmountUSD, activeRate))})</span></b>
                    </div>
                  )}
                  {surchargeUSDNum > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span className="muted" style={{ minWidth: 0 }}>
                        Cargo adicional{surchargeReason.trim() ? ` (${surchargeReason.trim()})` : ''}:
                      </span>
                      <b style={{ whiteSpace: 'nowrap' }}>{formatUSD(surchargeUSDNum)} <span className="muted small">({formatVES(convertUSDtoVES(surchargeUSDNum, activeRate))})</span></b>
                    </div>
                  )}
                  {isIgtfApplied && (
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span className="muted">IGTF (3%):</span>
                      <b>{formatUSD(igtfAmountUSD)} <span className="muted small">({formatVES(convertUSDtoVES(igtfAmountUSD, activeRate))})</span></b>
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="muted">Exento (0%):</span>
                    <b>$0.00 (Bs. 0,00)</b>
                  </div>

                  <div className="pos-issue-total" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, fontWeight: 900, borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 4 }}>
                    <span style={{ color: 'var(--brand-700)' }}>Total a pagar:</span>
                    <span style={{ color: 'var(--brand-700)' }}>
                      {formatUSD(grandTotalUSD)} <span style={{ fontSize: 13 }}>({formatVES(grandTotalVES)})</span>
                    </span>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span className="muted">Total pagado / abonado:</span>
                    <b>
                      {formatUSD(
                        paymentType === 'CONTADO'
                          ? totalPaidUSD
                          : (hasInitialCapitalDownPayment ? (parseFloat(initialCapitalAmountUSD) || 0) : 0)
                      )}
                    </b>
                  </div>

                  {paymentType === 'CONTADO' && payments.length > 0 && (
                    <div style={{ background: '#f8fafc', padding: '8px 12px', borderRadius: 6, border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, fontWeight: 700, color: '#475569' }}>
                        <span>Abonos asignados:</span>
                        <span>{payments.length} {payments.length === 1 ? 'método' : 'métodos'}</span>
                      </div>
                      {payments.map((p, idx) => (
                        <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#334155' }}>
                          <span>#{idx + 1} {p.method}</span>
                          <b>{formatUSD(p.amountUSD)} <span className="muted small">({formatVES(p.amountVES)})</span></b>
                        </div>
                      ))}
                    </div>
                  )}

                  {paymentType === 'CONTADO' && payments.some(p => p.isCustomerAdvance) && (
                    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 6, padding: '8px 12px', fontSize: 11, color: '#166534', marginTop: 4 }}>
                      <b>Saldo Cliente aplicado:</b>{' '}
                      {formatUSD(payments.filter(p => p.isCustomerAdvance).reduce((sum, p) => sum + p.amountUSD, 0))}.
                      La venta se asentará como cuenta por cobrar y el anticipo se cruzará automáticamente al finalizar.
                    </div>
                  )}

                  {paymentType === 'CREDITO' && (
                    <div style={{ background: '#f8fafc', padding: '10px 12px', borderRadius: 6, border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4, fontSize: 11 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, color: '#334155' }}>
                        <span>Modalidad de Cobro:</span>
                        <span style={{ color: 'var(--brand-700)' }}>Crédito (Cuenta por Cobrar)</span>
                      </div>
                      {hasInitialCapitalDownPayment && (parseFloat(initialCapitalAmountUSD) || 0) > 0 ? (
                        <>
                          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#15803D' }}>
                            <span>Abono de Capital inicial:</span>
                            <b>{formatUSD(parseFloat(initialCapitalAmountUSD) || 0)}</b>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#475569' }}>
                            <span>Cuenta bancaria destino:</span>
                            <span>{dbAccounts.find(a => a.id === (initialCapitalBankId || dbAccounts[0]?.id))?.bank_name || 'Cuenta Bancaria'}</span>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px dashed #cbd5e1', paddingTop: 4, fontWeight: 800 }}>
                            <span>Saldo Restante en CxC:</span>
                            <span style={{ color: (grandTotalUSD - (parseFloat(initialCapitalAmountUSD) || 0)) > 0 ? 'var(--brand-700)' : '#15803D' }}>
                              {formatUSD(Math.max(0, grandTotalUSD - (parseFloat(initialCapitalAmountUSD) || 0)))}
                            </span>
                          </div>
                        </>
                      ) : (
                        <div style={{ display: 'flex', justifyContent: 'space-between', color: '#64748b' }}>
                          <span>Saldo en CxC (100%):</span>
                          <b>{formatUSD(grandTotalUSD)} (PENDIENTE)</b>
                        </div>
                      )}
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', color: '#15803D', fontWeight: 700 }}>
                    <span>Vuelto:</span>
                    <span>$0.00 (Bs. 0,00)</span>
                  </div>
                </div>

                {/* Actions */}
                <div className="pos-issue-actions" style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
                  <Button
                    style={{ background: '#fff' }}
                    onClick={() => setCheckoutStep(2)}
                  >
                    Anterior
                  </Button>
                  <Button
                    variant="primary"
                    onClick={handleFinalizeSale}
                    disabled={isSubmittingSale}
                    style={{
                      fontWeight: 700,
                      padding: '10px 24px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      opacity: isSubmittingSale ? 0.7 : 1,
                      cursor: isSubmittingSale ? 'not-allowed' : 'pointer'
                    }}
                  >
                    {isSubmittingSale ? (
                      <>
                        <RefreshCw size={16} className="animate-spin" /> PROCESANDO...
                      </>
                    ) : documentType === 'ESPERA' ? (
                      <>
                        <Clock size={16} /> GUARDAR EN ESPERA
                      </>
                    ) : (
                      <>
                        <Printer size={16} /> FINALIZAR E IMPRIMIR
                      </>
                    )}
                  </Button>
                </div>

              </div>
            </div>
          )}

        </div>
      )}

      {/* MODAL: FACTURAS EN ESPERA (Parked Invoices Drawer) */}
      {isParkedModalOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.4)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1100,
            padding: 16
          }}
        >
          <div
            className="card"
            style={{
              width: '100%',
              maxWidth: 550,
              padding: 24,
              boxShadow: '0 10px 30px rgba(0,0,0,0.15)',
              background: '#fff'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#0a2540' }}>
                  Facturas y Pedidos en Espera
                </h3>
                <span className="muted small">
                  Selecciona una orden en espera para restaurar los productos al carrito.
                </span>
              </div>
              <button
                onClick={() => setIsParkedModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: '#9aa0ad', cursor: 'pointer' }}
              >
                <X size={20} />
              </button>
            </div>

            {parkedInvoices.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '30px 0', color: '#94a3b8' }}>
                <Clock size={36} strokeWidth={1.5} style={{ marginBottom: 8 }} />
                <p style={{ margin: 0, fontSize: 13 }}>No hay facturas pausadas en este momento.</p>
              </div>
            ) : (
              <>
                {/* Búsqueda por nombre del cliente o número de control */}
                <input
                  className="input"
                  placeholder="Buscar por nombre o número de control (ESP-001)..."
                  value={parkedSearch}
                  onChange={(e) => setParkedSearch(e.target.value)}
                  style={{ marginBottom: 10, fontSize: 12 }}
                />
                {(() => {
                  const term = parkedSearch.trim().toLowerCase();
                  const filtered = parkedInvoices.filter(
                    (p) => !term || p.clientName.toLowerCase().includes(term) || p.id.toLowerCase().includes(term)
                  );
                  if (filtered.length === 0) {
                    return (
                      <div style={{ textAlign: 'center', padding: '18px 0', color: '#94a3b8', fontSize: 12 }}>
                        Sin resultados para «{parkedSearch}».
                      </div>
                    );
                  }
                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 340, overflowY: 'auto' }}>
                      {filtered.map(parked => (
                        <div
                          key={parked.id}
                          style={{
                            border: '1px solid var(--border)',
                            borderRadius: 8,
                            padding: 12,
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            background: '#fafbfc'
                          }}
                        >
                          <div>
                            <b style={{ fontSize: 13, color: '#0f172a' }}>{parked.clientName}</b>
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: 10,
                                fontWeight: 800,
                                color: 'var(--brand-700)',
                                background: 'var(--brand-accent)',
                                border: '1px solid var(--brand-200, #e2e8f0)',
                                borderRadius: 6,
                                padding: '1px 6px'
                              }}
                            >
                              {parked.id}
                            </span>
                            <span className="muted small" style={{ display: 'block', fontSize: 11 }}>
                              {parked.items.length} productos · Creado a las {parked.createdAt}
                            </span>
                            <b style={{ fontSize: 12, color: 'var(--brand-700)' }}>
                              {formatUSD(parked.totalUSD)} · {formatVES(convertUSDtoVES(parked.totalUSD, activeRate))}
                            </b>
                          </div>

                          <div style={{ display: 'flex', gap: 6 }}>
                            <Button
                              variant="primary"
                              onClick={() => handleRestoreParkedInvoice(parked)}
                              style={{ fontSize: 11, padding: '6px 12px' }}
                            >
                              Enganchar / Cobrar
                            </Button>
                            <Button
                              type="button"
                              variant="danger"
                              className="btn-icon danger-subtle"
                              onClick={() => handleDiscardParkedInvoice(parked.id)}
                              aria-label={`Eliminar venta pendiente de ${parked.clientName}`}
                            >
                              <Trash2 size={16} />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </>
            )}
          </div>
        </div>
      )}

      {/* MODAL: Venta Libre / Ítem Abierto */}
      {isFreeItemOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.4)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1100,
            padding: 16
          }}
        >
          <div className="card" style={{ width: '100%', maxWidth: 400, padding: 24, boxShadow: '0 10px 25px rgba(0,0,0,0.1)' }}>
            <div style={{ marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Venta Libre / Ítem Abierto</h3>
              <span className="muted small">Agrega un servicio o producto no catalogado.</span>
            </div>

            <form onSubmit={handleAddFreeItem} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="field">
                <label>Descripción del Ítem</label>
                <input
                  className="input"
                  value={freeItemName}
                  onChange={(e) => setFreeItemName(e.target.value)}
                  required
                />
              </div>

              <div className="field">
                <label>Precio en Dólares ($ USD) *</label>
                <input
                  className="input"
                  type="number"
                  step="0.01"
                  value={freeItemPriceUSD}
                  onChange={(e) => setFreeItemPriceUSD(e.target.value)}
                  placeholder="0.00"
                  required
                />
                <span className="muted small" style={{ color: '#15803D', fontSize: 11, marginTop: 4, display: 'block' }}>
                  ≈ {formatVES(convertUSDtoVES(parseFloat(freeItemPriceUSD) || 0, activeRate))}
                </span>
              </div>

              <div className="field">
                <label>Cantidad *</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setFreeItemQuantity(prev => Math.max(1, (parseInt(prev) || 1) - 1).toString())}
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 8,
                      border: '1px solid #cbd5e1',
                      background: '#f8fafc',
                      fontSize: 18,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'grid',
                      placeItems: 'center',
                      color: '#475569'
                    }}
                    title="Disminuir cantidad (-1)"
                  >
                    -
                  </button>
                  <input
                    className="input"
                    type="number"
                    min="1"
                    max={FREE_ITEM_MAX_QTY}
                    step="1"
                    value={freeItemQuantity}
                    onChange={(e) => setFreeItemQuantity(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    placeholder="1"
                    required
                    style={{
                      flex: 1,
                      textAlign: 'center',
                      fontWeight: 700,
                      fontSize: 15,
                      height: 38
                    }}
                    title="Ingresa la cantidad manualmente"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setFreeItemQuantity(prev => {
                        const current = parseInt(prev) || 0;
                        // Nunca reduce una cantidad escrita a mano por encima del tope.
                        return current >= FREE_ITEM_MAX_QTY ? prev : (current + 1).toString();
                      })
                    }
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 8,
                      border: '1px solid #cbd5e1',
                      background: '#f8fafc',
                      fontSize: 18,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'grid',
                      placeItems: 'center',
                      color: '#475569'
                    }}
                    title="Aumentar cantidad (+1)"
                  >
                    +
                  </button>
                </div>
                <span className="muted small" style={{ fontSize: 11, marginTop: 4, display: 'block' }}>
                  Máximo <b>{FREE_ITEM_MAX_QTY}</b> unidades por ítem de Venta Libre.
                </span>
              </div>

              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 }}>
                <Button
                  type="button"
                  style={{ background: '#fff' }}
                  onClick={() => setIsFreeItemOpen(false)}
                >
                  Cancelar
                </Button>
                <Button type="submit" variant="primary">
                  Agregar a Venta
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* PRINT VIEW / TICKET DIGITAL EXACTO (Image 1) */}
      {printDocument && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.6)',
            backdropFilter: 'blur(4px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1200,
            padding: 16,
            overflowY: 'auto'
          }}
        >
          <div
            className="print-preview-panel"
            style={{
              background: '#fff',
              width: '100%',
              maxWidth: 680,
              padding: '36px 40px',
              borderRadius: 8,
              boxShadow: '0 20px 40px rgba(0,0,0,0.2)',
              fontFamily: 'system-ui, -apple-system, sans-serif',
              color: '#0f172a'
            }}
          >
            {/* Action Bar */}
            <div className="print-preview-actions" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: 14, marginBottom: 20 }}>
              <span className="muted small" style={{ fontWeight: 700 }}>
                VISTA PREVIA DE IMPRESIÓN
              </span>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {receiptData && <ReceiptPrintButtons data={receiptData} variant="primary" />}
                <Button
                  style={{ background: '#FFF275', color: '#111827', borderColor: '#FDF06F', fontSize: 12, fontWeight: 800 }}
                  onClick={() => setPrintDocument(null)}
                >
                  Cerrar
                </Button>
              </div>
            </div>

            {/* Document Header */}
            {(() => {
              const business = getBusinessProfile();
              return (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '2px solid #0f172a', paddingBottom: 12, marginBottom: 16 }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: 20, fontWeight: 900, color: 'var(--brand-700)' }}>
                      {business.businessName}
                    </h2>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                      {printDocument.docType === 'FACTURA' ? 'FACTURA DE VENTA' : 'NOTA DE ENTREGA'}: {printDocument.correlative}
                    </span>
                  </div>
                  <div style={{ textAlign: 'right', fontSize: 11, color: '#475569', lineHeight: 1.4 }}>
                    <b>RIF:</b> {business.rif}<br />
                    {business.address ? <>{business.address}<br /></> : null}
                    <b>Telf:</b> {business.phone}
                  </div>
                </div>
              );
            })()}

            {/* Client Info Grid as in Image 1 */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, background: '#f8fafc', padding: 12, borderRadius: 6, marginBottom: 18, fontSize: 11 }}>
              <div>
                <span className="muted" style={{ display: 'block', fontSize: 10 }}>CLIENTE</span>
                <b>{printDocument.client.name}</b>
                <span className="muted" style={{ display: 'block', marginTop: 6, fontSize: 10 }}>DIRECCIÓN</span>
                <span>{printDocument.client.address || '—'}</span>
              </div>
              <div>
                <span className="muted" style={{ display: 'block', fontSize: 10 }}>C.I. / RIF</span>
                <b>{printDocument.client.rif}</b>
                <span className="muted" style={{ display: 'block', marginTop: 6, fontSize: 10 }}>MÉTODO DE PAGO</span>
                <span>{printDocument.paymentMethod}</span>
              </div>
            </div>

            {/* Items Table as in Image 1 */}
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, marginBottom: 18 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #cbd5e1', textAlign: 'left', color: '#64748b' }}>
                  <th style={{ padding: '6px 4px' }}>CANT</th>
                  <th style={{ padding: '6px 4px' }}>DESCRIPCIÓN</th>
                  <th style={{ padding: '6px 4px', textAlign: 'right' }}>PRECIO USD</th>
                  <th style={{ padding: '6px 4px', textAlign: 'right' }}>TOTAL USD</th>
                  <th style={{ padding: '6px 4px', textAlign: 'right' }}>PRECIO BS</th>
                  <th style={{ padding: '6px 4px', textAlign: 'right' }}>TOTAL BS</th>
                </tr>
              </thead>
              <tbody>
                {printDocument.items.map(item => {
                  const pVES = convertUSDtoVES(item.priceUSD, printDocument.rate);
                  const tUSD = item.priceUSD * item.quantity;
                  const tVES = convertUSDtoVES(tUSD, printDocument.rate);
                  return (
                    <tr key={item.sku} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '8px 4px' }}>{item.quantity}</td>
                      <td style={{ padding: '8px 4px' }}>
                        <b>{item.name}</b> <span className="muted small">({item.sku})</span>
                      </td>
                      <td style={{ padding: '8px 4px', textAlign: 'right' }}>${item.priceUSD.toFixed(2)}</td>
                      <td style={{ padding: '8px 4px', textAlign: 'right' }}>${tUSD.toFixed(2)}</td>
                      <td style={{ padding: '8px 4px', textAlign: 'right' }}>Bs. {pVES.toFixed(2)}</td>
                      <td style={{ padding: '8px 4px', textAlign: 'right' }}><b>Bs. {tVES.toFixed(2)}</b></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {/* Totals Box as in Image 1 */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, borderTop: '2px solid #0f172a', paddingTop: 8, marginBottom: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', width: 280, fontSize: 12 }}>
                <span className="muted">Subtotal:</span>
                <b>${printDocument.subtotalUSD.toFixed(2)} &nbsp;·&nbsp; Bs. {printDocument.subtotalVES.toFixed(2)}</b>
              </div>
              {(printDocument.discountUSD || 0) > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', width: 280, fontSize: 12, color: '#15803D' }}>
                  <span>Descuento{printDocument.discountPercent ? ` (${printDocument.discountPercent}%)` : ''}:</span>
                  <b>-${(printDocument.discountUSD || 0).toFixed(2)}</b>
                </div>
              )}
              {(printDocument.surchargeUSD || 0) > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', width: 280, fontSize: 12, gap: 8 }}>
                  <span style={{ minWidth: 0, textAlign: 'left' }}>
                    Cargo adicional{printDocument.surchargeReason ? ` (${printDocument.surchargeReason})` : ''}:
                  </span>
                  <b style={{ whiteSpace: 'nowrap' }}>+${(printDocument.surchargeUSD || 0).toFixed(2)}</b>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', width: 280, fontSize: 14, fontWeight: 900, color: '#0f172a', marginTop: 4 }}>
                <span>TOTAL A PAGAR:</span>
                <span>${printDocument.totalUSD.toFixed(2)} &nbsp;·&nbsp; Bs. {printDocument.totalVES.toFixed(2)}</span>
              </div>
            </div>

            {/* Rate Badge banner as in Image 1 */}
            <div
              style={{
                border: '1px solid #93c5fd',
                background: '#eff6ff',
                color: '#1e40af',
                padding: '6px 12px',
                borderRadius: 6,
                fontSize: 11,
                textAlign: 'center',
                fontWeight: 600,
                marginBottom: 16
              }}
            >
              Tasa BCV Aplicada: 1 USD = Bs. {printDocument.rate.toFixed(2).replace('.', ',')}
            </div>

            {printDocument.saleId && (
              <div style={{ marginBottom: 16 }}>
                <ReceiptIntegrityBadge
                  saleId={printDocument.saleId}
                  integrityHash={printDocument.integrityHash}
                  docType={printDocument.docType}
                  docNumber={printDocument.correlative}
                  controlNumber={printDocument.controlNumber}
                  issuedAt={printDocument.issuedAt}
                  assignedAt={printDocument.assignedAt}
                  paymentCondition={printDocument.paymentCondition}
                  currencyLabel={printDocument.currencyLabel}
                  issuedDateText={printDocument.date}
                />
              </div>
            )}

            <div style={{ textAlign: 'center', fontSize: 10, color: '#94a3b8' }}>
              *** GRACIAS POR SU COMPRA ***<br />
              Este documento es una representación digital del comprobante de venta emitido por {getBusinessProfile().businessName}.
            </div>
          </div>
        </div>
      )}

      {/* MODAL: REGISTRAR NUEVO CLIENTE (DESDE VENTAS FLASH) */}
      {isNewCustomerModalOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0,0,0,0.5)',
            backdropFilter: 'blur(3px)',
            display: 'grid',
            placeItems: 'center',
            zIndex: 1200,
            padding: 16
          }}
        >
          <div
            className="card"
            style={{
              width: '100%',
              maxWidth: 480,
              padding: 0,
              overflow: 'hidden',
              boxShadow: '0 20px 40px rgba(0,0,0,0.2)',
              background: '#fff',
              borderRadius: 12
            }}
          >
            {/* Header */}
            <div
              style={{
                background: 'var(--brand-accent)',
                color: '#111827',
                padding: '16px 20px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                borderBottom: '1px solid #FDF06F'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Users size={18} style={{ color: '#111827' }} />
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  REGISTRAR NUEVO CLIENTE
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsNewCustomerModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: '#111827', cursor: 'pointer' }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Form */}
            <form onSubmit={handleSaveNewCustomer} style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase', marginBottom: 4 }}>
                    TIPO IDENTIFICACIÓN *
                  </label>
                  <select
                    className="input"
                    value={newCustomerDocType}
                    onChange={(e) => setNewCustomerDocType(e.target.value)}
                  >
                    <option value="Natural (V / E)">Natural (V / E)</option>
                    <option value="Jurídico (J)">Jurídico (J)</option>
                    <option value="Gubernamental (G)">Gubernamental (G)</option>
                    <option value="Pasaporte (P)">Pasaporte (P)</option>
                  </select>
                </div>

                <div className="field">
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase', marginBottom: 4 }}>
                    CÉDULA O RIF *
                  </label>
                  <input
                    className="input"
                    value={newCustomerDocNumber}
                    onChange={(e) => setNewCustomerDocNumber(e.target.value)}
                    placeholder="Ej: V-12345678 o J-314569..."
                    required
                    autoFocus
                  />
                  {isConsultaDocType(newCustomerDocType) && (
                    <div style={{ marginTop: 8, display: 'flex', justifyContent: 'flex-end' }}>
                      <CedulaLookupButton
                        docInput={newCustomerDocNumber}
                        onError={(m) => showToast(m, 'info')}
                        onFound={(d) => applyNewCustomerCedula(d, {
                          setDoc: setNewCustomerDocNumber,
                          setName: setNewCustomerName,
                          setAddress: setNewCustomerAddress
                        }, { name: newCustomerName, address: newCustomerAddress })}
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="field">
                <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase', marginBottom: 4 }}>
                  NOMBRE COMPLETO / RAZÓN SOCIAL *
                </label>
                <input
                  className="input"
                  value={newCustomerName}
                  onChange={(e) => setNewCustomerName(e.target.value)}
                  placeholder="Ej: Inversiones Pérez C.A., María Gómez"
                  required
                />
              </div>

              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase', marginBottom: 4 }}>
                    TELÉFONO
                  </label>
                  <input
                    className="input"
                    value={newCustomerPhone}
                    onChange={(e) => setNewCustomerPhone(e.target.value)}
                    placeholder="Ej: 0412-1234567"
                  />
                </div>

                <div className="field">
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase', marginBottom: 4 }}>
                    LÍMITE CRÉDITO ($)
                  </label>
                  <input
                    className="input"
                    type="number"
                    step="0.01"
                    value={newCustomerCreditLimit}
                    onChange={(e) => setNewCustomerCreditLimit(e.target.value)}
                    placeholder="0.00"
                  />
                </div>
              </div>

              <div className="field">
                <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase', marginBottom: 4 }}>
                  CORREO ELECTRÓNICO
                </label>
                <input
                  className="input"
                  type="email"
                  value={newCustomerEmail}
                  onChange={(e) => setNewCustomerEmail(e.target.value)}
                  placeholder="ejemplo@correo.com"
                />
              </div>

              <div className="field">
                <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase', marginBottom: 4 }}>
                  DIRECCIÓN FISCAL / ENTREGA
                </label>
                <input
                  className="input"
                  value={newCustomerAddress}
                  onChange={(e) => setNewCustomerAddress(e.target.value)}
                  placeholder="Av. Principal, Edificio, Local, Ciudad..."
                />
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 12, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
                <button
                  type="button"
                  onClick={() => setIsNewCustomerModalOpen(false)}
                  style={{
                    height: 38,
                    padding: '0 16px',
                    borderRadius: 6,
                    border: '1px solid #d1d5db',
                    background: 'white',
                    color: '#475569',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer'
                  }}
                >
                  Cancelar
                </button>
                <Button
                  variant="primary"
                  type="submit"
                  disabled={isSavingCustomer}
                  style={{
                    height: 38,
                    fontSize: 12,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    background: 'linear-gradient(135deg, #2D2E32 0%, #111827 100%)',
                    border: 'none',
                    fontWeight: 700
                  }}
                >
                  {isSavingCustomer ? (
                    <>
                      <RefreshCw size={14} className="animate-spin" />
                      <span>Guardando...</span>
                    </>
                  ) : (
                    <>
                      <Check size={14} />
                      <span>Guardar y Asignar a la Venta</span>
                    </>
                  )}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Cantidad exacta para productos fraccionados (kg/g · L/ml) */}
      <QuantityModal
        isOpen={quantityModalItem !== null}
        productName={quantityModalItem?.name || ''}
        sku={quantityModalItem?.sku}
        measureType={quantityModalItem ? measureTypeOf(quantityModalItem) : 'UNIDAD'}
        unitPriceUSD={Number(quantityModalItem?.priceUSD) || 0}
        exchangeRate={activeRate}
        availableBase={quantityModalItem ? availableBaseOf(quantityModalItem) : 0}
        initialBase={quantityModalInitialBase}
        onClose={() => setQuantityModalSku(null)}
        onConfirm={(base) => {
          if (quantityModalItem) applyExactQuantity(quantityModalItem.sku, base);
        }}
      />

      {/* Confirmación: guardar en la base de clientes a una persona
          encontrada por cédula que aún no está registrada */}
      <ConfirmationDialog
        open={pendingCustomerSuggestion !== null}
        title="Guardar cliente"
        message={
          pendingCustomerSuggestion
            ? `${pendingCustomerSuggestion.name} (${pendingCustomerSuggestion.doc}) no está registrado en tu base de clientes. ¿Deseas guardarlo?`
            : ''
        }
        confirmLabel={isSavingSuggestedCustomer ? 'Guardando...' : 'Guardar cliente'}
        onCancel={() => setPendingCustomerSuggestion(null)}
        onConfirm={handleSaveSuggestedCustomer}
      />

      {/* Modal / Ventana Emergente: Alerta Producto sin Stock */}
      {stockAlertModal.isOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999999, // Increased z-index
            backgroundColor: 'rgba(0, 0, 0, 0.6)', // Darker backdrop
            backdropFilter: 'blur(8px)', // More blur
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          onClick={() => setStockAlertModal(prev => ({ ...prev, isOpen: false }))}
        >
          <div
            style={{
              backgroundColor: 'white',
              border: '2px solid #DC2626',
              borderRadius: 20,
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.2), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
              width: '100%',
              maxWidth: 400,
              padding: 32,
              overflow: 'hidden',
              position: 'relative',
              animation: 'fadeIn 0.2s ease-out'
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header decorativo rojo */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: 16,
                borderBottom: '1px solid var(--border, #f1f5f9)',
                marginBottom: 16
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div
                  style={{
                    width: 42,
                    height: 42,
                    borderRadius: 12,
                    backgroundColor: 'rgba(239, 68, 68, 0.12)',
                    color: '#DC2626',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}
                >
                  <AlertCircle size={24} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#dc2626' }}>
                    Producto sin stock
                  </h3>
                  <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--muted, #64748b)' }}>
                    Alerta de Control de Inventario
                  </p>
                </div>
              </div>

              <button
                onClick={() => setStockAlertModal(prev => ({ ...prev, isOpen: false }))}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--muted, #94a3b8)',
                  cursor: 'pointer',
                  padding: 6,
                  borderRadius: 8,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Contenido de la alerta */}
            <div
              style={{
                backgroundColor: 'rgba(239, 68, 68, 0.05)',
                border: '1px solid rgba(239, 68, 68, 0.2)',
                borderRadius: 12,
                padding: 16,
                marginBottom: 16
              }}
            >
              <div style={{ fontWeight: 700, fontSize: '1.05rem', color: 'var(--fg, #0f172a)', marginBottom: 4 }}>
                {stockAlertModal.productName || 'Producto no disponible'}
              </div>
              {stockAlertModal.sku && (
                <div style={{ fontSize: '0.82rem', color: 'var(--muted, #64748b)', marginBottom: 10 }}>
                  Código SKU: <span style={{ fontWeight: 600 }}>{stockAlertModal.sku}</span>
                </div>
              )}
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: '0.85rem',
                  color: '#dc2626',
                  fontWeight: 700,
                  backgroundColor: '#fee2e2',
                  padding: '4px 10px',
                  borderRadius: 20
                }}
              >
                Stock Disponible: {stockAlertModal.availableStock} unidades
              </div>
            </div>

            <p style={{ fontSize: '0.92rem', color: 'var(--fg, #334155)', lineHeight: 1.5, margin: '0 0 20px 0' }}>
              {stockAlertModal.message ||
                'No es posible realizar la venta de este producto porque no cuenta con existencia disponible en el inventario.'}
            </p>

            {/* Footer con botón principal */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <Button
                variant="primary"
                style={{
                  backgroundColor: '#dc2626',
                  borderColor: '#dc2626',
                  color: '#ffffff',
                  minWidth: 130,
                  fontWeight: 700,
                  height: 40,
                  fontSize: '0.9rem',
                  borderRadius: 10
                }}
                onClick={() => setStockAlertModal(prev => ({ ...prev, isOpen: false }))}
              >
                Entendido
              </Button>
            </div>
          </div>
        </div>
      )}

      <BarcodeScanner
        open={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onDetected={handleScannedCode}
        title="Escanear producto"
        hint="Apunta al código de barras del producto."
      />

    </div>
  );
}
