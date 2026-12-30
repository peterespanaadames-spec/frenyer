import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Banknote,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  CreditCard,
  Delete,
  Ellipsis,
  Minus,
  Package,
  Plus,
  Receipt,
  Search,
  Star,
  Trash,
  UserPlus,
  Wallet
} from 'lucide-react';
import { getActiveExchangeRate } from '../../../lib/currency';
import { getProductThumbnailUrl, handleProductImageError } from '../../../lib/productImages';
import { saleSubtotalFor } from '../../../lib/sales/totals';
import {
  MEASURE_UNITS,
  formatBaseQuantity,
  type MeasureType
} from '../../../lib/inventory/measure';
import { enqueueOfflineCommand, getCommandResultByIdempotency } from '../../../lib/offline/catalog';
import {
  applyCustomerAdvance,
  createQuickProduct,
  createQuickSale,
  discountPercentFor,
  deleteParkedOrder,
  findReceivableBySale,
  loadBankAccounts,
  loadCustomerAdvances,
  loadCustomers,
  loadParkedOrders,
  loadProductRotation,
  loadProducts,
  nextDocumentNumber,
  productAvailable,
  roundMoney,
  saveParkedOrder,
  type M2Account,
  type M2Advance,
  type M2Customer,
  type M2ParkedOrder,
  type M2Product
} from '../data';
import {
  M2Empty,
  M2Error,
  M2PageHead,
  M2Loading,
  M2Sheet,
  M2Toast,
  formatBs,
  formatUsd,
  useToast
} from '../ui';
import {
  isWhatsAppCompatible,
  prepareReceiptShare,
  receiptLink,
  sharePreparedReceipt,
  type PreparedReceipt
} from '../receipt';
import { loadReceiptDataForSale, lookupCustomerPhone } from '../saleReceipt';
import { BarcodeScanner } from '../../../components/scanner/BarcodeScanner';
import { codeMatches } from '../../../lib/barcode/codeMatching';
import type { DetectedCode } from '../../../lib/barcode/scanner';
import { CustomerForm } from './contacts/ContactScreens';
import { applyAtmInput, formatAtmNumber, parseDecimalInput } from '../../../lib/input/atmInput';

/* -------------------------------- Tipos ---------------------------------- */

type Screen = 'catalog' | 'quantity' | 'cart' | 'payments' | 'received' | 'done';

/** Primera tanda del catálogo (los más vendidos) y cuántos se suman al hacer scroll. */
const SELL_INITIAL_PRODUCTS = 6;
const SELL_PRODUCTS_PAGE = 12;
type MethodKey = 'fiado' | 'advance' | `acc:${string}`;
type DiscountKind = 'percent' | 'amount';
type DiscountTarget = 'cart' | string;

interface CartDiscount {
  type: DiscountKind;
  value: number;
}

interface CartLine {
  sku: string;
  name: string;
  unitPriceUsd: number;
  pricePreviousUsd: number | null;
  quantity: number;
  quantityBase: number;
  stock: number;
  unit: string;
  measureType: MeasureType;
  basePerUnit: number;
  allowDecimal: boolean;
  discount: CartDiscount | null;
}

/** Un pago del cobro, ya expresado en dólares para sumar contra el total. */
interface SalePaymentDraft {
  id: string;
  method: string;
  methodKey: MethodKey;
  amountUsd: number;
  currency: 'USD' | 'VES';
  bankAccountId: string | null;
  affectsTreasury: boolean;
  /** Si viene de un anticipo del cliente, se aplica después de crear la venta. */
  advanceId?: string;
}

interface DoneState {
  saleId: string;
  docType: 'FACTURA' | 'NOTA';
  docNumber: string;
  totalUsd: number;
  customerId: string;
  customerName: string;
  customerDoc: string;
  customerPhone: string;
  changeUsd: number;
  warning: string;
  /** Tasa con la que el servidor registró la venta. */
  rate: number;
  offlineCommandId?: string;
}

interface MethodInfo {
  key: MethodKey;
  label: string;
  icon: typeof Banknote;
}

/* ------------------------------ Utilidades -------------------------------- */

const KEYPAD = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

const roundQty = (value: number) => Math.round((Number(value) || 0) * 1000) / 1000;

/** Cantidad legible: enteros tal cual y decimales con coma («1,584»). */
const formatQty = (value: number) => {
  const rounded = roundQty(value);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(3).replace(/0+$/, '').replace('.', ',');
};

/** Texto de un monto para el teclado numérico («5,54»). */
const formatInputAmount = (value: number) => {
  const fixed = roundMoney(value).toFixed(2);
  return fixed.replace('.', ',');
};

/** Lee un monto escrito con coma o punto decimal («1.234,56» o «1234.56»). */
const parseAmount = (text: string): number => {
  const cleaned = text.replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return 0;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;
  if (lastComma > -1 && lastDot > -1) {
    normalized =
      lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (lastComma > -1) {
    normalized = cleaned.replace(',', '.');
  } else if (lastDot > -1 && /^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, '');
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : 0;
};

const formatMoney = (amount: number, currency: 'USD' | 'VES') =>
  currency === 'VES' ? formatBs(amount) : formatUsd(amount);

/** Normaliza cédulas/RIF para emparejar al cliente con sus anticipos. */
const normalizeDoc = (value: string) => String(value || '').trim().toUpperCase().replace(/[\s.\-–]/g, '');

const docMatches = (left: string, right: string) => {
  const a = normalizeDoc(left);
  const b = normalizeDoc(right);
  if (!a || !b) return false;
  return a === b || a.replace(/^[VE]/, '') === b.replace(/^[VE]/, '');
};

const unitLabelFor = (line: CartLine) =>
  line.allowDecimal ? MEASURE_UNITS[line.measureType].major : 'u.';

/** Stock visible (kg, L, m o unidades) a partir de la cantidad mínima. */
const stockInUnits = (product: M2Product, stockBase: number) => {
  if (!product.allowDecimal) return Math.max(0, Math.round(stockBase));
  const perUnit = product.basePerUnit > 0 ? product.basePerUnit : 1;
  return Math.max(0, Math.round((stockBase / perUnit) * 1000) / 1000);
};

const lineGrossRaw = (line: CartLine) => line.unitPriceUsd * line.quantity;
const lineGross = (line: CartLine) => roundMoney(lineGrossRaw(line));

const lineDiscountAmount = (line: CartLine) => {
  const gross = lineGross(line);
  if (!line.discount || gross <= 0) return 0;
  const raw =
    line.discount.type === 'percent'
      ? (gross * Math.min(100, Math.max(0, line.discount.value))) / 100
      : Math.min(gross, Math.max(0, line.discount.value));
  return roundMoney(raw);
};

const lineNet = (line: CartLine) => roundMoney(lineGross(line) - lineDiscountAmount(line));

function SellHead({
  title,
  onBack,
  action
}: {
  title: string;
  onBack?: () => void;
  action?: ReactNode;
}) {
  return (
    <div className="m2-sell-head">
      {onBack ? (
        <button type="button" className="m2-back" onClick={onBack} aria-label="Volver">
          <ChevronLeft size={22} strokeWidth={2.5} />
        </button>
      ) : null}
      <h1 className="m2-page-title m2-sell-head__title">{title}</h1>
      {action ? <div className="m2-sell-head__action">{action}</div> : null}
    </div>
  );
}

/* ------------------------------- Pantalla --------------------------------- */

export function Mobile2Sell() {
  const { message, show } = useToast();
  const navigate = useNavigate();
  const [rate, setRate] = useState(() => getActiveExchangeRate());
  useEffect(() => {
    const syncRate = () => setRate(getActiveExchangeRate());
    window.addEventListener('frenyer:rate-changed', syncRate);
    return () => window.removeEventListener('frenyer:rate-changed', syncRate);
  }, []);
  const safeRate = rate > 0 ? rate : 1;

  const rootRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const checkoutStartedRef = useRef(false);
  const mountedRef = useRef(true);

  const [products, setProducts] = useState<M2Product[]>([]);
  const [rotation, setRotation] = useState<Record<string, number>>({});
  const [visibleCount, setVisibleCount] = useState(SELL_INITIAL_PRODUCTS);
  const [hasScrolledCatalog, setHasScrolledCatalog] = useState(false);
  const [highlightSku, setHighlightSku] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [customers, setCustomers] = useState<M2Customer[]>([]);
  const [advances, setAdvances] = useState<M2Advance[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCheckoutLoading, setIsCheckoutLoading] = useState(false);
  const [checkoutRequested, setCheckoutRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [screen, setScreen] = useState<Screen>('catalog');
  const [search, setSearch] = useState('');
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const [docType, setDocType] = useState<'FACTURA' | 'NOTA'>('FACTURA');
  const [docNumber, setDocNumber] = useState('');
  const [isDocLoading, setIsDocLoading] = useState(false);
  const [activeCategory, setActiveCategory] = useState('ALL');

  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartDiscount, setCartDiscount] = useState<CartDiscount | null>(null);

  const [customer, setCustomer] = useState<M2Customer | null>(null);
  const [creditMode, setCreditMode] = useState(false);

  const [payments, setPayments] = useState<SalePaymentDraft[]>([]);
  const [activeMethod, setActiveMethod] = useState<MethodKey | ''>('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [done, setDone] = useState<DoneState | null>(null);

  useEffect(() => {
    const commandId = done?.offlineCommandId;
    if (!commandId || !done?.docNumber.startsWith('OFFLINE-')) return;
    let active = true;
    const check = async () => {
      const result = await getCommandResultByIdempotency(commandId).catch(() => null);
      if (!active || !result) return;
      const docNumber = String((result as any).doc_number || '').trim();
      const controlNumber = String((result as any).control_number || '').trim();
      if (!docNumber) return;
      setDone((prev) => {
        if (!prev || prev.offlineCommandId !== commandId) return prev;
        if (prev.docNumber === docNumber) return prev;
        return {
          ...prev,
          docNumber,
          saleId: String((result as any).sale_id || prev.saleId),
          warning: `Venta sincronizada. Número definitivo: ${docNumber}${controlNumber ? ` (control ${controlNumber})` : ''}.`
        };
      });
    };
    void check();
    const timer = window.setInterval(() => { void check(); }, 4000);
    return () => { active = false; window.clearInterval(timer); };
  }, [done?.offlineCommandId, done?.docNumber]);

  // Pantalla Cantidad
  const [qtyProduct, setQtyProduct] = useState<M2Product | null>(null);
  const [qtyText, setQtyText] = useState('');
  const [qtyReturn, setQtyReturn] = useState<'catalog' | 'cart'>('catalog');

  // Pantalla Valor recibido
  const [receivedText, setReceivedText] = useState('');
  const [receivedCurrency, setReceivedCurrency] = useState<'USD' | 'VES'>('VES');
  const [receivedAccountId, setReceivedAccountId] = useState('');
  const [receivedFresh, setReceivedFresh] = useState(true);

  // Hojas
  const [isCustomerSheetOpen, setIsCustomerSheetOpen] = useState(false);
  const [isNewCustomerOpen, setIsNewCustomerOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');

  const [isNewProductOpen, setIsNewProductOpen] = useState(false);
  const [productName, setProductName] = useState('');
  const [productPrice, setProductPrice] = useState('');
  const [productStock, setProductStock] = useState('');
  const [productCategory, setProductCategory] = useState('');
  const [productUnit, setProductUnit] = useState('Unidad');
  const [isSavingProduct, setIsSavingProduct] = useState(false);

  const [isDiscountOpen, setIsDiscountOpen] = useState(false);
  const [discountTarget, setDiscountTarget] = useState<DiscountTarget>('cart');
  const [discountKind, setDiscountKind] = useState<DiscountKind>('percent');
  const [discountValue, setDiscountValue] = useState('');

  const [isAdvanceOpen, setIsAdvanceOpen] = useState(false);
  const [isParkOpen, setIsParkOpen] = useState(false);
  const [parkName, setParkName] = useState('');
  const [parkDoc, setParkDoc] = useState('');
  const [parkPhone, setParkPhone] = useState('');
  const [isSavingPark, setIsSavingPark] = useState(false);
  const [isParkedOpen, setIsParkedOpen] = useState(false);
  const [parkedOrders, setParkedOrders] = useState<M2ParkedOrder[]>([]);
  const [isLoadingParked, setIsLoadingParked] = useState(false);
  const [isPreparingDone, setIsPreparingDone] = useState(false);
  const [isSharingDone, setIsSharingDone] = useState(false);
  const [doneShare, setDoneShare] = useState<{
    phone: string;
    prepared: PreparedReceipt | null;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      setError(null);
      // La rotación se pide en paralelo y nunca bloquea el catálogo: si tarda
      // o falla, los productos se muestran igual y se reordenan al llegar.
      void loadProductRotation().then((map) => {
        if (active && Object.keys(map).length > 0) setRotation(map);
      });
      const productResult = await loadProducts();
      if (!active) return;
      if (productResult.ok) {
        setProducts(productResult.data || []);
      } else {
        setError(productResult.error || 'No se pudo cargar la mercancía.');
      }
      setIsLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  // Cuentas, clientes y anticipos solo se piden al entrar al cobro (o abrir
  // pedidos guardados): el catálogo inicial no espera por ellos.
  const needsCheckoutData = checkoutRequested || (screen !== 'catalog' && screen !== 'quantity');
  useEffect(() => {
    if (!needsCheckoutData || checkoutStartedRef.current) return;
    checkoutStartedRef.current = true;
    setIsCheckoutLoading(true);
    void Promise.all([loadBankAccounts(), loadCustomers(), loadCustomerAdvances()]).then(
      ([accountResult, customerResult, advanceResult]) => {
        if (!mountedRef.current) return;
        if (accountResult.ok) {
          const list = accountResult.data || [];
          setAccounts(list);
          setActiveMethod((prev) => {
            if (prev && (prev === 'advance' || prev.startsWith('acc:'))) {
              const exists = prev === 'advance' || list.some((item) => `acc:${item.id}` === prev);
              if (exists) return prev;
            }
            return list[0] ? `acc:${list[0].id}` : 'fiado';
          });
        }
        if (customerResult.ok) setCustomers(customerResult.data || []);
        if (advanceResult.ok) setAdvances(advanceResult.data || []);
        setIsCheckoutLoading(false);
      }
    );
  }, [needsCheckoutData]);

  // Cada pantalla empieza desde arriba.
  useEffect(() => {
    const scroller = rootRef.current?.parentElement;
    if (scroller) scroller.scrollTop = 0;
    setHasScrolledCatalog(false);
  }, [screen]);

  // La carga automática por scroll solo actúa cuando la persona se desplaza:
  // así la primera pantalla muestra exactamente los 6 más vendidos.
  useEffect(() => {
    if (screen !== 'catalog') return;
    const scroller = rootRef.current?.parentElement;
    if (!scroller) return;
    const handleScroll = () => {
      if (scroller.scrollTop > 8) setHasScrolledCatalog(true);
    };
    scroller.addEventListener('scroll', handleScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', handleScroll);
  }, [screen]);

  // Número que tocaría según el tipo de documento (factura o nota de entrega).
  useEffect(() => {
    if (screen !== 'payments') return;
    let active = true;
    setIsDocLoading(true);
    nextDocumentNumber(docType).then((number) => {
      if (!active) return;
      setDocNumber(number);
      setIsDocLoading(false);
    });
    return () => {
      active = false;
    };
  }, [docType, screen]);

  // Deja el PDF y el teléfono listos al llegar a «Hecho», para que al tocar
  // «Hablar con el cliente» el menú nativo reciba el archivo adjunto.
  useEffect(() => {
    if (!done) {
      setDoneShare(null);
      setIsPreparingDone(false);
      setIsSharingDone(false);
      return;
    }
    if (!(done.customerId || done.customerPhone)) {
      setDoneShare(null);
      setIsPreparingDone(false);
      return;
    }
    let active = true;
    setIsPreparingDone(true);
    setDoneShare(null);
    (async () => {
      try {
        const phone = await lookupCustomerPhone({
          customerId: done.customerId,
          customerName: done.customerName,
          customerDoc: done.customerDoc,
          fallbackPhone: done.customerPhone
        });
        if (!active) return;
        let prepared: PreparedReceipt | null = null;
        if (phone.trim() && isWhatsAppCompatible(phone) && done.saleId) {
          const receiptData = await loadReceiptDataForSale(done.saleId);
          if (receiptData) {
            prepared = await prepareReceiptShare(receiptData, receiptLink(receiptData.saleId));
          }
        }
        if (active) setDoneShare({ phone, prepared });
      } catch {
        if (active) setDoneShare({ phone: done.customerPhone || '', prepared: null });
      } finally {
        if (active) setIsPreparingDone(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [done]);

  /* ------------------------------- Totales -------------------------------- */

  const grossSubtotal = useMemo(() => saleSubtotalFor(cart), [cart]);
  const lineDiscounts = useMemo(
    () => roundMoney(cart.reduce((sum, line) => sum + lineDiscountAmount(line), 0)),
    [cart]
  );
  const netAfterLines = roundMoney(grossSubtotal - lineDiscounts);

  const cartDiscountUsd = useMemo(() => {
    if (!cartDiscount) return 0;
    const raw =
      cartDiscount.type === 'percent'
        ? (netAfterLines * Math.min(100, Math.max(0, cartDiscount.value))) / 100
        : Math.min(netAfterLines, Math.max(0, cartDiscount.value));
    return roundMoney(raw);
  }, [cartDiscount, netAfterLines]);

  const totalDiscountUsd = roundMoney(lineDiscounts + cartDiscountUsd);
  const discountPercent = discountPercentFor(grossSubtotal, totalDiscountUsd);
  const discountUsd = roundMoney(grossSubtotal * (discountPercent / 100));
  const totalUsd = roundMoney(grossSubtotal - discountUsd);
  const totalBs = roundMoney(totalUsd * safeRate);
  const itemsCount = roundQty(cart.reduce((sum, line) => sum + line.quantity, 0));

  const paidUsd = roundMoney(payments.reduce((sum, payment) => sum + payment.amountUsd, 0));
  const remainingUsd = roundMoney(Math.max(0, totalUsd - paidUsd));

  /* ------------------------------- Catálogo ------------------------------- */

  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach((product) => {
      const name = product.category.trim();
      if (name && name.toLowerCase() !== 'general') set.add(name);
    });
    return Array.from(set).slice(0, 14);
  }, [products]);

  const sortedProducts = useMemo(() => {
    const indexed = products.map((product, index) => ({ product, index }));
    const hasRotation = Object.keys(rotation).length > 0;
    indexed.sort((a, b) => {
      if (highlightSku) {
        if (a.product.sku === highlightSku) return -1;
        if (b.product.sku === highlightSku) return 1;
      }
      if (hasRotation) {
        const diff = (rotation[b.product.sku] || 0) - (rotation[a.product.sku] || 0);
        if (diff !== 0) return diff;
      }
      const aOut = productAvailable(a.product) <= 0 ? 1 : 0;
      const bOut = productAvailable(b.product) <= 0 ? 1 : 0;
      if (aOut !== bOut) return aOut - bOut;
      if (!hasRotation && a.product.isFeatured !== b.product.isFeatured) {
        return a.product.isFeatured ? -1 : 1;
      }
      return a.index - b.index;
    });
    return indexed.map((entry) => entry.product);
  }, [products, rotation, highlightSku]);

  const filteredProducts = useMemo(() => {
    const term = search.trim().toLowerCase();
    return sortedProducts.filter((product) => {
      if (activeCategory === 'FEATURED' && !product.isFeatured) return false;
      if (activeCategory !== 'ALL' && activeCategory !== 'FEATURED' && product.category !== activeCategory) {
        return false;
      }
      if (!term) return true;
      return (
        product.name.toLowerCase().includes(term) ||
        product.sku.toLowerCase().includes(term) ||
        product.barcode.toLowerCase().includes(term) ||
        product.category.toLowerCase().includes(term)
      );
    });
  }, [sortedProducts, search, activeCategory]);

  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, visibleCount),
    [filteredProducts, visibleCount]
  );
  const hasMoreProducts = visibleProducts.length < filteredProducts.length;

  // Cada búsqueda o categoría empieza de nuevo con la primera tanda.
  useEffect(() => {
    setVisibleCount(SELL_INITIAL_PRODUCTS);
    setHasScrolledCatalog(false);
  }, [search, activeCategory]);

  const loadMoreProducts = () => {
    setVisibleCount((prev) => Math.min(prev + SELL_PRODUCTS_PAGE, filteredProducts.length));
  };

  // Carga incremental: al asomar el final de la lista se suma la siguiente tanda.
  useEffect(() => {
    if (screen !== 'catalog' || !hasMoreProducts || !hasScrolledCatalog) return;
    const target = sentinelRef.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;
    const root = rootRef.current?.parentElement || null;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((prev) => Math.min(prev + SELL_PRODUCTS_PAGE, filteredProducts.length));
        }
      },
      { root, rootMargin: '160px 0px', threshold: 0 }
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [screen, hasMoreProducts, hasScrolledCatalog, filteredProducts.length, visibleCount]);

  const quantityInCart = (sku: string) => {
    const line = cart.find((item) => item.sku === sku);
    return line ? line.quantity : 0;
  };

  const makeLine = (product: M2Product, quantity: number): CartLine => ({
    sku: product.sku,
    name: product.name,
    // El precio se fija a 2 decimales desde el carrito: es lo que se guarda en
    // la venta y lo que el servidor usa para validar el subtotal.
    unitPriceUsd: roundMoney(product.priceUsd),
    pricePreviousUsd: product.pricePreviousUsd,
    quantity: roundQty(quantity),
    quantityBase: Math.max(0, Math.round(quantity * product.basePerUnit)),
    stock: productAvailable(product),
    unit: product.unit,
    measureType: product.measureType,
    basePerUnit: product.basePerUnit,
    allowDecimal: product.allowDecimal,
    discount: null
  });

  const openQuantity = (
    sku: string,
    from: 'catalog' | 'cart',
    preset?: string
  ) => {
    const product = products.find((item) => item.sku === sku);
    if (!product) return;
    const line = cart.find((item) => item.sku === sku);
    setQtyProduct(product);
    setQtyReturn(from);
    setQtyText(preset ?? (line ? formatQty(line.quantity) : ''));
    setScreen('quantity');
  };

  const pickProduct = (product: M2Product) => {
    if (productAvailable(product) <= 0) {
      show(`"${product.name}" está agotado.`);
      return;
    }
    if (product.allowDecimal) {
      openQuantity(product.sku, 'catalog');
      return;
    }

    const existing = cart.find((line) => line.sku === product.sku);
    if (existing) {
      const next = roundQty(existing.quantity + 1);
      if (next > existing.stock + 0.0001) {
        show(`Solo hay ${formatQty(existing.stock)} ${unitLabelFor(existing)} de "${product.name}".`);
        return;
      }
      setCart((prev) =>
        prev.map((line) =>
          line.sku === product.sku
            ? { ...line, quantity: next, quantityBase: Math.round(next * line.basePerUnit) }
            : line
        )
      );
      return;
    }

    const available = productAvailable(product);
    const quantity = Math.min(1, Math.floor(available));
    if (quantity <= 0) {
      show(`"${product.name}" está agotado.`);
      return;
    }
    setCart((prev) => [...prev, makeLine(product, quantity)]);
  };

  /** Lectura del escáner: agrega el producto o deja el código en la búsqueda. */
  const handleScannedCode = (code: DetectedCode) => {
    const matches = products.filter((product) =>
      codeMatches(code.value, [product.barcode, product.sku])
    );
    if (matches.length === 1) {
      pickProduct(matches[0]);
      return;
    }
    setSearch(code.value);
    show(
      matches.length > 1
        ? `${matches.length} productos coinciden con el código.`
        : 'Código no registrado.'
    );
  };

  const confirmQuantity = () => {
    if (!qtyProduct) return;
    const quantity = roundQty(parseAmount(qtyText));
    if (!(quantity > 0)) {
      show('Escribe una cantidad mayor que cero.');
      return;
    }
    const available = productAvailable(qtyProduct);
    if (quantity > available + 0.0001) {
      show(
        `Solo hay ${formatBaseQuantity(qtyProduct.stockBase, qtyProduct.measureType)} de "${qtyProduct.name}".`
      );
      return;
    }

    const line = cart.find((item) => item.sku === qtyProduct.sku);
    const nextLine = line
      ? {
          ...line,
          quantity,
          quantityBase: Math.max(0, Math.round(quantity * line.basePerUnit))
        }
      : makeLine(qtyProduct, quantity);

    setCart((prev) =>
      line ? prev.map((item) => (item.sku === qtyProduct.sku ? nextLine : item)) : [...prev, nextLine]
    );
    setQtyProduct(null);
    setScreen(qtyReturn);
  };

  /* -------------------------------- Carrito ------------------------------- */

  const stepLine = (sku: string, direction: 1 | -1) => {
    setCart((prev) =>
      prev
        .map((line) => {
          if (line.sku !== sku) return line;
          const step = line.allowDecimal ? 0.5 : 1;
          const next = roundQty(line.quantity + step * direction);
          if (next > line.stock + 0.0001) {
            show(`Solo hay ${formatQty(line.stock)} ${unitLabelFor(line)} de "${line.name}".`);
            return line;
          }
          return {
            ...line,
            quantity: next,
            quantityBase: Math.max(0, Math.round(next * line.basePerUnit))
          };
        })
        .filter((line) => line.quantity > 0)
    );
  };

  const removeLine = (sku: string) => {
    setCart((prev) => prev.filter((line) => line.sku !== sku));
  };

  const openDiscountSheet = () => {
    setDiscountTarget('cart');
    setDiscountKind('percent');
    setDiscountValue('');
    setIsDiscountOpen(true);
  };

  const applyDiscount = () => {
    const value = parseAmount(discountValue);
    if (!(value > 0)) {
      show('Escribe el descuento que quieres dar.');
      return;
    }
    const discount: CartDiscount = { type: discountKind, value };
    if (discountTarget === 'cart') {
      setCartDiscount(discount);
    } else {
      setCart((prev) =>
        prev.map((line) => (line.sku === discountTarget ? { ...line, discount } : line))
      );
    }
    setIsDiscountOpen(false);
  };

  const clearDiscount = () => {
    if (discountTarget === 'cart') {
      setCartDiscount(null);
    } else {
      setCart((prev) =>
        prev.map((line) => (line.sku === discountTarget ? { ...line, discount: null } : line))
      );
    }
    setIsDiscountOpen(false);
  };

  /* -------------------------------- Cobro --------------------------------- */

  const filteredCustomers = useMemo(() => {
    const term = customerSearch.trim().toLowerCase();
    const list = customers.filter(
      (item) =>
        !term ||
        item.name.toLowerCase().includes(term) ||
        item.docNumber.toLowerCase().includes(term) ||
        item.phone.includes(term)
    );
    return list.slice(0, 40);
  }, [customers, customerSearch]);

  /** Solo el saldo a favor del cliente cuya cédula coincide con el cobro. */
  const customerAdvances = useMemo(
    () =>
      customer
        ? advances.filter(
            (item) =>
              item.customerId === customer.id || docMatches(item.docNumber, customer.docNumber)
          )
        : [],
    [advances, customer]
  );

  /**
   * Tarjetas del cobro: una por cada cuenta bancaria registrada, fiado y
   * saldo del cliente (este último solo si su cédula tiene anticipos).
   */
  const payMethods = useMemo<MethodInfo[]>(() => {
    const list: MethodInfo[] = [
      ...accounts.map((account) => ({
        key: `acc:${account.id}` as const,
        label: account.name,
        icon: CreditCard
      })),
      { key: 'fiado', label: 'Fiado', icon: Receipt }
    ];
    if (customerAdvances.length > 0) {
      list.push({ key: 'advance', label: 'Saldo Cliente', icon: Wallet });
    }
    return list;
  }, [accounts, customerAdvances]);

  const usedMethodKeys = useMemo(
    () => new Set<string>(payments.map((payment) => payment.methodKey)),
    [payments]
  );

  /** Siguiente método disponible sin repetir y respetando el máximo de 3. */
  const nextMethodAfter = (list: SalePaymentDraft[]): MethodKey | '' => {
    if (list.length >= 3) return '';
    const used = new Set<string>(list.map((payment) => payment.methodKey));
    const account = accounts.find((item) => !used.has(`acc:${item.id}`));
    if (account) return `acc:${account.id}`;
    if (customerAdvances.length > 0 && !used.has('advance')) return 'advance';
    if (!used.has('fiado')) return 'fiado';
    return '';
  };

  // Mantiene una forma de pago activa que exista y no se haya usado aún.
  useEffect(() => {
    if (isCheckoutLoading) return;
    if (
      activeMethod &&
      payMethods.some((item) => item.key === activeMethod) &&
      !usedMethodKeys.has(activeMethod)
    ) {
      return;
    }
    const next = payMethods.find((item) => !usedMethodKeys.has(item.key));
    setActiveMethod(next ? next.key : '');
  }, [activeMethod, isCheckoutLoading, payMethods, usedMethodKeys]);

  const selectCustomer = (next: M2Customer | null) => {
    setCustomer(next);
    setIsCustomerSheetOpen(false);
    setIsNewCustomerOpen(false);
    setCustomerSearch('');
  };

  const openReceived = (key: MethodKey) => {
    if (key === 'fiado') {
      setCreditMode(true);
      return;
    }
    if (payments.length >= 3) {
      show('Puedes combinar como máximo 3 formas de pago por venta.');
      return;
    }
    if (usedMethodKeys.has(key)) {
      show('Esa forma de pago ya está usada en este cobro.');
      return;
    }
    if (!(remainingUsd > 0)) {
      show('El pago ya está completo.');
      return;
    }
    if (key === 'advance') {
      if (!customer || customerAdvances.length === 0) {
        show('Elige un cliente con saldo a favor.');
        if (!customer) setIsCustomerSheetOpen(true);
        return;
      }
      setActiveMethod(key);
      setIsAdvanceOpen(true);
      return;
    }
    const account = key.startsWith('acc:')
      ? accounts.find((item) => `acc:${item.id}` === key) || null
      : null;
    if (!account) {
      show('Elige una cuenta bancaria registrada.');
      return;
    }
    setActiveMethod(key);
    setReceivedAccountId(account.id);
    const currency: 'USD' | 'VES' = account.currency;
    setReceivedCurrency(currency);
    setReceivedText(formatInputAmount(currency === 'VES' ? remainingUsd * safeRate : remainingUsd));
    setReceivedFresh(true);
    setScreen('received');
  };

  const receivedValue = parseAmount(receivedText);
  const receivedUsd = roundMoney(
    receivedCurrency === 'VES' ? receivedValue / safeRate : receivedValue
  );
  const receivedEnough = receivedUsd + 0.004 >= remainingUsd;
  const receivedChangeUsd = roundMoney(Math.max(0, receivedUsd - remainingUsd));
  const receivedChange = roundMoney(
    receivedCurrency === 'VES' ? receivedChangeUsd * safeRate : receivedChangeUsd
  );
  const receivedMissingUsd = roundMoney(Math.max(0, remainingUsd - receivedUsd));
  const receivedMissing = roundMoney(
    receivedCurrency === 'VES' ? receivedMissingUsd * safeRate : receivedMissingUsd
  );
  const receivedAccount = accounts.find((item) => item.id === receivedAccountId) || null;

  const pressKey = (key: string) => {
    if (key === 'back') {
      setReceivedText((prev) => (receivedFresh ? '' : prev.slice(0, -1)));
      setReceivedFresh(false);
      return;
    }
    if (key === ',') {
      setReceivedText((prev) => {
        if (receivedFresh) return '0,';
        if (prev.includes(',')) return prev;
        return prev === '' ? '0,' : `${prev},`;
      });
      setReceivedFresh(false);
      return;
    }
    setReceivedText((prev) => (receivedFresh ? key : `${prev}${key}`));
    setReceivedFresh(false);
  };

  const currentMethod =
    payMethods.find((item) => item.key === activeMethod) ||
    (payMethods[0] as MethodInfo);

  const addPaymentAndContinue = () => {
    if (
      !currentMethod ||
      currentMethod.key === 'fiado' ||
      currentMethod.key === 'advance'
    ) {
      show('Elige una cuenta bancaria registrada.');
      return;
    }
    if (payments.length >= 3) {
      show('Puedes combinar como máximo 3 formas de pago por venta.');
      return;
    }
    if (usedMethodKeys.has(currentMethod.key)) {
      show('Esa forma de pago ya está usada en este cobro.');
      return;
    }
    if (!receivedAccount) {
      show('Elige una cuenta bancaria registrada.');
      return;
    }
    if (!(receivedUsd > 0)) {
      show('Escribe el valor recibido.');
      return;
    }

    // Se acepta un pago parcial: se suma a los anteriores hasta cubrir el total.
    const appliedUsd = roundMoney(Math.min(receivedUsd, remainingUsd));
    if (!(appliedUsd > 0)) {
      show('El cobro ya está completo.');
      return;
    }
    const draft: SalePaymentDraft = {
      id: `pay-${Date.now()}`,
      method: currentMethod.label,
      methodKey: currentMethod.key,
      amountUsd: appliedUsd,
      currency: receivedCurrency,
      bankAccountId: receivedAccount.id,
      // Todo cobro que pasa por aquí entra a la cuenta bancaria elegida.
      affectsTreasury: true
    };

    if (appliedUsd + 0.004 >= remainingUsd) {
      void finalizeSale(draft, receivedChangeUsd);
      return;
    }

    const nextPayments = [...payments, draft];
    setPayments(nextPayments);
    setActiveMethod(nextMethodAfter(nextPayments));
    setScreen('payments');
    show(`Pago agregado. Falta ${formatUsd(roundMoney(remainingUsd - appliedUsd))}.`);
  };

  const addAdvancePayment = (advance: M2Advance) => {
    if (payments.length >= 3) {
      show('Puedes combinar como máximo 3 formas de pago por venta.');
      return;
    }
    if (usedMethodKeys.has('advance')) {
      show('Ya aplicaste Saldo Cliente en este cobro.');
      return;
    }
    if (!(advance.balanceUsd > 0)) {
      show('Ese anticipo no tiene saldo disponible.');
      return;
    }
    const amountUsd = roundMoney(Math.min(advance.balanceUsd, remainingUsd || totalUsd));
    if (!(amountUsd > 0)) {
      show('El cobro ya está completo.');
      return;
    }
    const nextPayments: SalePaymentDraft[] = [
      ...payments,
      {
        id: `adv-${Date.now()}`,
        method: 'Saldo Cliente',
        methodKey: 'advance',
        amountUsd,
        currency: 'USD',
        bankAccountId: null,
        affectsTreasury: false,
        advanceId: advance.id
      }
    ];
    setPayments(nextPayments);
    if (!customer || customer.id !== advance.customerId) {
      const known = customers.find((item) => item.id === advance.customerId);
      setCustomer(
        known || {
          id: advance.customerId,
          name: advance.customerName,
          docNumber: advance.docNumber || '',
          phone: ''
        }
      );
    }
    setIsAdvanceOpen(false);
    setActiveMethod(nextMethodAfter(nextPayments));
    const restUsd = roundMoney(
      Math.max(0, totalUsd - nextPayments.reduce((sum, payment) => sum + payment.amountUsd, 0))
    );
    show(
      restUsd > 0.02
        ? `Saldo del cliente aplicado por ${formatUsd(amountUsd)}. Falta ${formatUsd(restUsd)}.`
        : `Saldo del cliente aplicado por ${formatUsd(amountUsd)}.`
    );
  };

  const removePayment = (id: string) => {
    setPayments((prev) => prev.filter((payment) => payment.id !== id));
  };

  /** `changeUsd` es el vuelto que el cajero ya entregó al cerrar el cobro. */
  const finalizeSale = async (extra: SalePaymentDraft | null, changeUsd = 0) => {
    if (isSubmitting) return;
    if (cart.length === 0) {
      show('El carrito está vacío.');
      return;
    }

    const allPayments = extra ? [...payments, extra] : payments;
    if (allPayments.length > 3) {
      show('Puedes combinar como máximo 3 formas de pago por venta.');
      return;
    }
    const advancePayments = allPayments.filter((payment) => payment.advanceId);
    const normalPayments = allPayments.filter(
      (payment) => !payment.advanceId && payment.amountUsd > 0
    );
    const totalPaid = roundMoney(
      allPayments.reduce((sum, payment) => sum + payment.amountUsd, 0)
    );
    const needsCredit = creditMode || advancePayments.length > 0;

    if ((creditMode || advancePayments.length > 0) && !customer) {
      show('Elige el cliente para registrar la cuenta por cobrar.');
      return;
    }
    if (!needsCredit && totalPaid + 0.02 < totalUsd) {
      show(`Falta por cobrar ${formatUsd(roundMoney(totalUsd - totalPaid))}.`);
      return;
    }

    setIsSubmitting(true);

    const offlineEligible = !needsCredit && advancePayments.length === 0;
    const isOfflineNow = typeof navigator !== 'undefined' && navigator.onLine === false;

    const enqueueLocalSale = async () => {
      const localRef = `OFFLINE-${Date.now().toString().slice(-8)}`;
      const commandPayload = {
        command_type: 'sale.create',
        captured_at: new Date().toISOString(),
        local_reference: localRef,
        sale: {
          doc_type: docType,
          doc_number: docNumber.trim() || localRef,
          payment_type: 'CONTADO',
          customer_id: customer?.id || null,
          discount_percent: discountPercent,
          notes: 'Venta offline (Móvil 2)'
        },
        items: cart.map((line) => ({
          sku: line.sku,
          name: line.name,
          quantity: line.quantity,
          quantity_base: line.quantityBase,
          unit_price_usd: line.unitPriceUsd
        })),
        payments: normalPayments.map((payment) => ({
          method: payment.method,
          amount_usd: payment.amountUsd,
          currency: payment.currency,
          bank_account_id: payment.bankAccountId || null
        }))
      };
      const queued = await enqueueOfflineCommand('sale.create', commandPayload, localRef);

      // Descontar stock local para evitar doble venta offline.
      setProducts((prev) =>
        prev.map((product) => {
          const sold = cart.find((line) => line.sku === product.sku);
          if (!sold) return product;
          const nextBase = Math.max(0, (product.stockBase || 0) - Math.round(sold.quantityBase || 0));
          return { ...product, stockBase: nextBase, stock: product.allowDecimal ? product.stock : Math.max(0, Math.round(nextBase)) };
        })
      );

      setIsSubmitting(false);
      setDone({
        saleId: localRef,
        docType,
        docNumber: localRef,
        totalUsd,
        customerId: customer?.id || '',
        customerName: customer?.name || '',
        customerDoc: customer?.docNumber || '',
        customerPhone: customer?.phone || '',
        changeUsd: roundMoney(changeUsd),
        warning: 'Venta guardada offline. Se sincronizará y se asignará número definitivo al volver internet.',
        rate: safeRate,
        offlineCommandId: queued.id
      } as any);
      setDoneShare(null);
      setIsPreparingDone(false);
      setCart([]);
      setCartDiscount(null);
      setPayments([]);
      setCustomer(null);
      setCreditMode(false);
      setActiveMethod('');
      setReceivedText('');
      setReceivedAccountId('');
      setQtyProduct(null);
      setScreen('done');
      show('Venta guardada offline. Se sincronizará al volver internet.');
    };

    if (isOfflineNow) {
      if (!offlineEligible) {
        setIsSubmitting(false);
        show('Las ventas a crédito/anticipo requieren conexión para sincronizar correctamente.');
        return;
      }
      try {
        await enqueueLocalSale();
        return;
      } catch (err: any) {
        setIsSubmitting(false);
        show(err?.message || 'No se pudo guardar la venta offline.');
        return;
      }
    }

    const result = await createQuickSale({
      lines: cart.map((line) => ({
        sku: line.sku,
        name: line.name,
        quantity: line.quantity,
        unitPriceUsd: line.unitPriceUsd,
        quantityBase: line.quantityBase
      })),
      rate: safeRate,
      paymentType: needsCredit ? 'CREDITO' : 'CONTADO',
      customerId: customer?.id || null,
      payments: normalPayments.map((payment) => ({
        method: payment.method,
        amountUsd: payment.amountUsd,
        currency: payment.currency,
        bankAccountId: payment.bankAccountId,
        affectsTreasury: payment.affectsTreasury
      })),
      discountPercent,
      docType,
      docNumber: docNumber.trim() || undefined
    });
    if (!result.success) {
      const msg = String(result.error || '').toLowerCase();
      const looksNetwork =
        (typeof navigator !== 'undefined' && navigator.onLine === false) ||
        msg.includes('failed to fetch') ||
        msg.includes('networkerror') ||
        msg.includes('load failed') ||
        msg.includes('network request failed') ||
        msg.includes('fetch') ||
        msg.includes('conex');
      if (offlineEligible && looksNetwork) {
        try {
          await enqueueLocalSale();
          return;
        } catch (err: any) {
          setIsSubmitting(false);
          show(err?.message || 'No se pudo guardar la venta offline.');
          return;
        }
      }
      setIsSubmitting(false);
      show(result.error || 'No se pudo registrar la venta.');
      return;
    }

    let warning = result.warning || '';
    if (advancePayments.length > 0) {
      if (!result.saleId) {
        warning = [warning, 'No se pudo aplicar el anticipo: la venta no devolvió su identificador.']
          .filter(Boolean)
          .join(' ');
      } else {
        const receivableId = await findReceivableBySale(result.saleId);
        if (!receivableId) {
          warning = [
            warning,
            'No se encontró la cuenta por cobrar para aplicar el anticipo.'
          ]
            .filter(Boolean)
            .join(' ');
        } else {
          for (const payment of advancePayments) {
            if (!payment.advanceId) continue;
            const applied = await applyCustomerAdvance(
              payment.advanceId,
              receivableId,
              payment.amountUsd
            );
            if (!applied.ok) {
              warning = [warning, applied.error || 'No se pudo aplicar el anticipo.']
                .filter(Boolean)
                .join(' ');
            }
          }
        }
      }
    }

    const soldLines = cart;
    setProducts((prev) =>
      prev.map((product) => {
        const line = soldLines.find((item) => item.sku === product.sku);
        if (!line) return product;
        const stockBase = Math.max(0, product.stockBase - line.quantityBase);
        return {
          ...product,
          stockBase,
          stock: stockInUnits(product, stockBase)
        };
      })
    );

    setDone({
      saleId: result.saleId || '',
      docType,
      docNumber: result.docNumber || docNumber,
      totalUsd,
      customerId: customer?.id || '',
      customerName: customer?.name || '',
      customerDoc: customer?.docNumber || '',
      customerPhone: customer?.phone || '',
      changeUsd: roundMoney(changeUsd),
      warning,
      rate: result.rate && result.rate > 0 ? result.rate : safeRate
    });
    setDoneShare(null);
    setIsPreparingDone(true);
    setCart([]);
    setCartDiscount(null);
    setPayments([]);
    setCustomer(null);
    setCreditMode(false);
    setActiveMethod('');
    setReceivedText('');
    setReceivedAccountId('');
    setQtyProduct(null);
    setIsSubmitting(false);
    setScreen('done');
  };

  const handleAdvance = () => {
    if (creditMode) {
      void finalizeSale(null);
      return;
    }
    if (remainingUsd <= 0.02) {
      void finalizeSale(null);
      return;
    }
    if (payments.length >= 3) {
      show('Puedes combinar como máximo 3 formas de pago por venta.');
      return;
    }
    if (activeMethod === 'advance') {
      if (!customer || customerAdvances.length === 0) {
        show('Elige un cliente con saldo a favor.');
        if (!customer) setIsCustomerSheetOpen(true);
        return;
      }
      if (usedMethodKeys.has('advance')) {
        show('Ya aplicaste Saldo Cliente en este cobro.');
        return;
      }
      setIsAdvanceOpen(true);
      return;
    }
    if (!activeMethod) {
      show('Selecciona una forma de pago.');
      return;
    }
    openReceived(activeMethod);
  };

  /* ------------------------------- Producto ------------------------------- */

  const saveNewProduct = async () => {
    const price = parseAmount(productPrice);
    const stock = parseAmount(productStock);
    if (!productName.trim()) {
      show('Escribe el nombre del producto.');
      return;
    }
    if (!(price > 0)) {
      show('Escribe un precio mayor que cero.');
      return;
    }
    setIsSavingProduct(true);
    const result = await createQuickProduct({
      name: productName,
      category: productCategory,
      priceUsd: price,
      stock: Number.isFinite(stock) ? stock : 0,
      unit: productUnit
    });
    setIsSavingProduct(false);
    if (!result.ok || !result.data) {
      show(result.error || 'No se pudo guardar el producto.');
      return;
    }
    setProducts((prev) => [result.data as M2Product, ...prev]);
    setHighlightSku(result.data.sku);
    setSearch('');
    setActiveCategory('ALL');
    setVisibleCount(SELL_INITIAL_PRODUCTS);
    setProductName('');
    setProductPrice('');
    setProductStock('');
    setProductCategory('');
    setProductUnit('Unidad');
    setIsNewProductOpen(false);
    show(`"${result.data.name}" agregado al catálogo.`);
  };

  /* -------------------------------- Pedido -------------------------------- */

  /** Abre la hoja con los datos del cliente ya elegido (o vacíos). */
  const openPark = () => {
    setParkName(customer?.name || '');
    setParkDoc(customer?.docNumber || '');
    setParkPhone(customer?.phone || '');
    setIsParkOpen(true);
  };

  const saveParked = async () => {
    if (cart.length === 0) {
      show('No hay productos en el carrito.');
      return;
    }
    if (!parkName.trim()) {
      show('Escribe el nombre de la persona antes de guardar.');
      return;
    }
    setIsSavingPark(true);
    const result = await saveParkedOrder({
      lines: cart.map((line) => ({
        sku: line.sku,
        name: line.name,
        quantity: line.quantity,
        unitPriceUsd: line.unitPriceUsd,
        quantityBase: line.quantityBase
      })),
      customerName: parkName,
      customerDoc: parkDoc,
      customerPhone: parkPhone
    });
    setIsSavingPark(false);
    if (!result.ok) {
      show(result.error || 'No se pudo guardar el pedido.');
      return;
    }

    setCart([]);
    setCartDiscount(null);
    setPayments([]);
    setCustomer(null);
    setCreditMode(false);
    setIsParkOpen(false);
    setParkName('');
    setParkDoc('');
    setParkPhone('');
    setScreen('catalog');
    show(`Pedido ${result.data} guardado.`);
  };

  const openParked = async () => {
    setCheckoutRequested(true);
    setIsParkedOpen(true);
    setIsLoadingParked(true);
    const result = await loadParkedOrders();
    setIsLoadingParked(false);
    if (result.ok) setParkedOrders(result.data || []);
    else show(result.error || 'No se pudieron cargar los pedidos guardados.');
  };

  /** Retoma un pedido guardado: vuelve sus líneas al carrito y lo quita de la lista. */
  const resumeParked = async (order: M2ParkedOrder) => {
    const restored: CartLine[] = order.items.map((item) => {
      const product = products.find((entry) => entry.sku === item.sku);
      if (product) return makeLine(product, item.quantity);
      return {
        sku: item.sku,
        name: item.name,
        unitPriceUsd: roundMoney(item.unitPriceUsd),
        pricePreviousUsd: null,
        quantity: item.quantity,
        quantityBase: item.quantityBase ?? Math.round(item.quantity),
        stock: item.quantity,
        unit: 'Unidad',
        measureType: 'UNIDAD',
        basePerUnit: 1,
        allowDecimal: false,
        discount: null
      };
    });

    setCart(restored);
    setCartDiscount(null);
    setPayments([]);
    setActiveMethod('');
    const matched = customers.find(
      (entry) =>
        (order.customerDoc && entry.docNumber === order.customerDoc) ||
        entry.name.toLowerCase() === order.customerName.toLowerCase()
    );
    setCustomer(matched || null);
    setIsParkedOpen(false);
    setScreen('cart');
    const removed = await deleteParkedOrder(order.controlNumber);
    if (!removed.ok) show(removed.error || 'El pedido se retomó pero no se pudo quitar de la lista.');
    else show('Pedido recuperado.');
  };

  const resetSale = () => {
    setCart([]);
    setCartDiscount(null);
    setPayments([]);
    setCustomer(null);
    setCreditMode(false);
    setActiveMethod('');
    setDone(null);
    setSearch('');
    setActiveCategory('ALL');
    setHighlightSku(null);
    setVisibleCount(SELL_INITIAL_PRODUCTS);
    setReceivedText('');
    setReceivedAccountId('');
    setQtyProduct(null);
    setScreen('catalog');
  };

  const openReceipt = () => {
    if (!done?.saleId) {
      show('No se encontró el comprobante de esta venta.');
      return;
    }
    navigate(`/movil2/recibo/${done.saleId}`);
  };

  /** «Hablar con el cliente»: abre WhatsApp con el saludo, el agradecimiento y el PDF almacenado. */
  const shareDoneReceipt = async () => {
    if (!done || isSharingDone || isPreparingDone) return;
    if (!doneShare) {
      show('No se pudo preparar el comprobante de esta venta.');
      return;
    }
    if (!doneShare.phone.trim()) {
      show('El cliente no tiene teléfono registrado en la base de datos.');
      return;
    }
    if (!isWhatsAppCompatible(doneShare.phone)) {
      show('El teléfono del cliente no es compatible con WhatsApp.');
      return;
    }
    if (!doneShare.prepared) {
      show(
        done.saleId
          ? 'No se pudo preparar el PDF del comprobante.'
          : 'No se encontró el comprobante de esta venta.'
      );
      return;
    }
    setIsSharingDone(true);
    try {
      const result = sharePreparedReceipt(doneShare.prepared, doneShare.phone);
      show(
        result === 'whatsapp'
          ? 'WhatsApp del cliente abierto con el PDF almacenado.'
          : 'PDF descargado y WhatsApp del cliente abierto.'
      );
    } catch (error: any) {
      show(error?.message || 'No se pudo generar el PDF.');
    } finally {
      setIsSharingDone(false);
    }
  };

  const consumidorFinalOption = (
    <button type="button" className="m2-product" onClick={() => selectCustomer(null)}>
      <div className="m2-product__main">
        <div className="m2-product__name">Consumidor final</div>
        <div className="m2-product__meta">Sin datos del cliente</div>
      </div>
    </button>
  );

  const customerResultOptions = filteredCustomers.map((item) => (
    <button
      key={item.id}
      type="button"
      className="m2-product"
      onClick={() => selectCustomer(item)}
    >
      <div className="m2-product__main">
        <div className="m2-product__name">{item.name}</div>
        <div className="m2-product__meta">
          {item.docNumber || item.phone || 'Sin documento'}
        </div>
      </div>
      {customer?.id === item.id ? (
        <span className="m2-badge m2-badge--ok">Elegido</span>
      ) : null}
    </button>
  ));

  const customerSheetOptions = customerSearch.trim() ? (
    <>
      {customerResultOptions}
      {consumidorFinalOption}
    </>
  ) : (
    <>
      {consumidorFinalOption}
      {customerResultOptions}
    </>
  );

  /* -------------------------------- Render -------------------------------- */

  return (
    <div className="m2-screen m2-sell" ref={rootRef}>
      {/* ------------------------------ Catálogo ------------------------------ */}
      {screen === 'catalog' ? (
        <>
          <SellHead title="Vender" onBack={() => navigate('/movil2')} />

          <div className="m2-sell-tools">
            <div className="m2-search m2-search--scan">
              <span className="m2-search__icon" aria-hidden="true">
                <Search size={20} />
              </span>
              <input
                className="m2-input"
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Buscar producto o código"
                aria-label="Buscar producto"
              />
              <button
                type="button"
                className="m2-search__scan"
                onClick={() => setIsScannerOpen(true)}
                aria-label="Escanear código"
                title="Escanear código"
              >
                <Camera size={20} />
              </button>
            </div>
            <button
              type="button"
              className="m2-parked-btn"
              onClick={() => void openParked()}
              aria-label="Pedidos guardados"
              title="Pedidos guardados"
            >
              <ClipboardList size={20} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>

          <div className="m2-sell-tabs" role="tablist" aria-label="Categorías">
            <button
              type="button"
              role="tab"
              aria-selected={activeCategory === 'ALL'}
              className={`m2-chip${activeCategory === 'ALL' ? ' is-active' : ''}`}
              onClick={() => setActiveCategory('ALL')}
            >
              Todos
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeCategory === 'FEATURED'}
              className={`m2-chip${activeCategory === 'FEATURED' ? ' is-active' : ''}`}
              onClick={() => setActiveCategory('FEATURED')}
            >
              Destacados
            </button>
            {categories.map((category) => (
              <button
                key={category}
                type="button"
                role="tab"
                aria-selected={activeCategory === category}
                className={`m2-chip${activeCategory === category ? ' is-active' : ''}`}
                onClick={() => setActiveCategory(category)}
              >
                {category}
              </button>
            ))}
          </div>

          {error ? <M2Error message={error} /> : null}
          {isLoading ? <M2Loading label="Cargando mercancía…" /> : null}

          {!isLoading && filteredProducts.length === 0 ? (
            <M2Empty
              title="No hay productos"
              hint={
                search.trim() || activeCategory !== 'ALL'
                  ? 'Prueba con otra búsqueda o categoría.'
                  : 'Registra mercancía o usa el recuadro + para crear un producto.'
              }
            />
          ) : null}

          <div className="m2-prodgrid">
            {visibleProducts.map((product) => {
              const quantity = quantityInCart(product.sku);
              const available = productAvailable(product);
              return (
                <button
                  key={product.sku}
                  type="button"
                  className="m2-prod"
                  onClick={() => pickProduct(product)}
                  disabled={available <= 0}
                >
                  <span className="m2-prod__media">
                    {product.imageUrl ? (
                      <img
                        src={getProductThumbnailUrl(product.imageUrl, 320)}
                        onError={e => handleProductImageError(e, product.imageUrl)}
                        alt=""
                        width={160}
                        height={160}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <Package size={28} strokeWidth={1.8} aria-hidden="true" />
                    )}
                    {product.isFeatured ? (
                      <span className="m2-prod__star" aria-hidden="true">
                        <Star size={13} strokeWidth={2.4} fill="currentColor" />
                      </span>
                    ) : null}
                    {quantity > 0 ? (
                      <span className="m2-prod__qty">{formatQty(quantity)}x</span>
                    ) : null}
                  </span>
                  <span className="m2-prod__body">
                    <span className="m2-prod__name">{product.name}</span>
                    <span className="m2-prod__stock">
                      {available > 0 ? formatBaseQuantity(product.stockBase, product.measureType) : 'Agotado'}
                    </span>
                    <span className="m2-prod__prices">
                      {product.pricePreviousUsd ? (
                        <span className="m2-prod__prev">{formatUsd(product.pricePreviousUsd)}</span>
                      ) : null}
                      <span className="m2-prod__price">{formatUsd(product.priceUsd)}</span>
                    </span>
                    <span className="m2-prod__bs">{formatBs(roundMoney(product.priceUsd * safeRate))}</span>
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              className="m2-prod m2-prod--add"
              onClick={() => setIsNewProductOpen(true)}
            >
              <span className="m2-prod__media m2-prod__media--add">
                <Plus size={30} strokeWidth={2.2} aria-hidden="true" />
              </span>
              <span className="m2-prod__body">
                <span className="m2-prod__name">Nuevo producto</span>
              </span>
            </button>
          </div>

          {!isLoading && hasMoreProducts ? (
            <div className="m2-prodmore" ref={sentinelRef}>
              <span className="m2-prodmore__count">
                Mostrando {visibleProducts.length} de {filteredProducts.length}
              </span>
              <button
                type="button"
                className="m2-btn m2-btn--quiet m2-prodmore__btn"
                onClick={loadMoreProducts}
              >
                Ver más productos
              </button>
            </div>
          ) : null}

          <div className="m2-totalbar">
            {cart.length === 0 ? (
              <button type="button" className="m2-btn m2-btn--block m2-cartbar is-idle" disabled>
                Ningún ítem
              </button>
            ) : (
              <button
                type="button"
                className="m2-btn m2-btn--green m2-btn--block m2-cartbar"
                onClick={() => setScreen('cart')}
              >
                <span>
                  {formatQty(itemsCount)} {itemsCount === 1 ? 'ítem' : 'ítems'} = {formatBs(totalBs)}
                </span>
                <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
              </button>
            )}
          </div>
        </>
      ) : null}

      {/* ------------------------------ Cantidad ------------------------------ */}
      {screen === 'quantity' && qtyProduct ? (
        <>
          <M2PageHead
            title={`Cantidad de ${qtyProduct.name}`}
            onBack={() => {
              setQtyProduct(null);
              setScreen(qtyReturn);
            }}
          />

          <div className="m2-qty">
            <p className="m2-qty__prompt">Digite la cantidad a vender:</p>
            <div className="m2-qty__display" aria-live="polite">
              {qtyText || '0'}
            </div>
            <p className="m2-qty__meta">
              {formatUsd(qtyProduct.priceUsd)} por {unitLabelFor(makeLine(qtyProduct, 1))} ·{' '}
              {formatBaseQuantity(qtyProduct.stockBase, qtyProduct.measureType)} disponibles
            </p>
            <p className="m2-qty__meta">
              {qtyProduct.allowDecimal
                ? `Se vende por ${MEASURE_UNITS[qtyProduct.measureType].majorName} y admite decimales.`
                : 'Se vende por unidades enteras.'}
            </p>
          </div>

          <div className="m2-keypad" role="group" aria-label="Teclado numérico">
            {KEYPAD.map((digit) => (
              <button key={digit} type="button" className="m2-key" onClick={() => setQtyText((prev) => `${prev}${digit}`)}>
                {digit}
              </button>
            ))}
            <button
              type="button"
              className="m2-key"
              onClick={() => setQtyText((prev) => (prev.includes(',') ? prev : prev === '' ? '0,' : `${prev},`))}
              disabled={!qtyProduct.allowDecimal}
              aria-label="Separador decimal"
            >
              ,
            </button>
            <button type="button" className="m2-key" onClick={() => setQtyText((prev) => `${prev}0`)}>
              0
            </button>
            <button
              type="button"
              className="m2-key"
              onClick={() => setQtyText((prev) => prev.slice(0, -1))}
              aria-label="Borrar último dígito"
            >
              <Delete size={22} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            className="m2-btn m2-btn--green m2-btn--block m2-btn--cta"
            onClick={confirmQuantity}
          >
            Enviar al carrito
          </button>
        </>
      ) : null}

      {/* ------------------------------- Carrito ------------------------------ */}
      {screen === 'cart' ? (
        <>
          <SellHead title="Carrito" onBack={() => setScreen('catalog')} />

          {customer ? (
            <div className="m2-cartcustomer">
              <div>
                <div className="m2-row__title">{customer.name}</div>
                <div className="m2-row__sub">
                  {customer.docNumber || customer.phone || 'Cliente seleccionado'}
                </div>
              </div>
              <button
                type="button"
                className="m2-btn m2-btn--quiet"
                onClick={() => selectCustomer(null)}
              >
                Quitar
              </button>
            </div>
          ) : null}

          <div className="m2-cartlist">
            {cart.map((line) => (
              <div key={line.sku} className="m2-cartline">
                <div className="m2-cartline__top">
                  <button
                    type="button"
                    className="m2-cartline__qty"
                    onClick={() => openQuantity(line.sku, 'cart')}
                    aria-label={`Editar la cantidad de ${line.name}`}
                  >
                    {formatQty(line.quantity)}
                    <span aria-hidden="true"> ×</span>
                  </button>
                  <div className="m2-cartline__main">
                    <div className="m2-cartline__name">{line.name}</div>
                    <div className="m2-cartline__prices">
                      {line.pricePreviousUsd ? (
                        <span className="m2-cartline__prev">{formatUsd(line.pricePreviousUsd)}</span>
                      ) : null}
                      <span>
                        {formatUsd(line.unitPriceUsd)} / {unitLabelFor(line)}
                      </span>
                    </div>
                  </div>
                  <div className="m2-cartline__value">{formatUsd(lineNet(line))}</div>
                </div>
                <div className="m2-cartline__bottom">
                  <div className="m2-cartline__flags">
                    {line.discount ? (
                      <span className="m2-badge m2-badge--warn">
                        Descuento{' '}
                        {line.discount.type === 'percent'
                          ? `${formatQty(line.discount.value)} %`
                          : formatUsd(line.discount.value)}
                      </span>
                    ) : null}
                  </div>
                  <div className="m2-stepper">
                    <button
                      type="button"
                      className="m2-stepper__btn"
                      onClick={() => stepLine(line.sku, -1)}
                      aria-label={`Quitar uno de ${line.name}`}
                    >
                      <Minus size={16} strokeWidth={2.5} />
                    </button>
                    <button
                      type="button"
                      className="m2-stepper__value"
                      onClick={() => openQuantity(line.sku, 'cart')}
                      aria-label={`Editar la cantidad de ${line.name}`}
                    >
                      {formatQty(line.quantity)}
                    </button>
                    <button
                      type="button"
                      className="m2-stepper__btn"
                      onClick={() => stepLine(line.sku, 1)}
                      aria-label={`Agregar uno de ${line.name}`}
                    >
                      <Plus size={16} strokeWidth={2.5} />
                    </button>
                    <button
                      type="button"
                      className="m2-stepper__btn"
                      onClick={() => removeLine(line.sku)}
                      aria-label={`Quitar ${line.name}`}
                    >
                      <Trash size={16} strokeWidth={2.4} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="m2-carttotal">
            <button type="button" className="m2-carttotal__link" onClick={openDiscountSheet}>
              Dar descuento
            </button>
            {totalDiscountUsd > 0 ? (
              <div className="m2-carttotal__row">
                <span className="m2-meta">Descuento</span>
                <span className="m2-amount m2-amount--sm m2-tone-down">
                  − {formatUsd(discountUsd)}
                </span>
              </div>
            ) : null}
            <div className="m2-carttotal__row">
              <span className="m2-carttotal__label">TOTAL:</span>
              <span className="m2-carttotal__value">{formatBs(totalBs)}</span>
            </div>
            <div className="m2-carttotal__row">
              <span className="m2-meta">En dólares</span>
              <span className="m2-amount m2-amount--sm">{formatUsd(totalUsd)}</span>
            </div>
          </div>

          <div className="m2-totalbar">
            <div className="m2-cartbar-row">
              <button
                type="button"
                className="m2-btn m2-btn--quiet m2-btn--icon"
                onClick={openDiscountSheet}
                aria-label="Descuento y opciones"
                title="Descuento"
              >
                <Ellipsis size={20} strokeWidth={2.4} />
              </button>
              <button
                type="button"
                className="m2-btn m2-btn--green m2-cartbar"
                onClick={() => setScreen('payments')}
              >
                <span>
                  {formatQty(itemsCount)} {itemsCount === 1 ? 'ítem' : 'ítems'} = {formatBs(totalBs)}
                </span>
                <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
              </button>
            </div>
          </div>
        </>
      ) : null}

      {/* ------------------------------- Pagos -------------------------------- */}
      {screen === 'payments' ? (
        <>
          <SellHead title="Pagos" onBack={() => setScreen('cart')} />

          <div className="m2-payhead">
            <p className="m2-payhead__amount">{formatBs(totalBs)}</p>
            <p className="m2-payhead__alt">{formatUsd(totalUsd)}</p>
            {totalDiscountUsd > 0 ? (
              <p className="m2-payhead__note">Incluye descuento de {formatUsd(discountUsd)}</p>
            ) : null}
          </div>

          <div className="m2-card m2-docpick">
            <span className="m2-field__label">Documento a emitir</span>
            <div className="m2-docrow" role="group" aria-label="Documento a emitir">
              <button
                type="button"
                className={`m2-docrow__type${docType === 'FACTURA' ? ' is-active' : ''}`}
                onClick={() => setDocType('FACTURA')}
                aria-pressed={docType === 'FACTURA'}
              >
                Factura
              </button>
              <button
                type="button"
                className={`m2-docrow__type${docType === 'NOTA' ? ' is-active' : ''}`}
                onClick={() => setDocType('NOTA')}
                aria-pressed={docType === 'NOTA'}
              >
                Nota de entrega
              </button>
              <span className="m2-docrow__number" aria-label="Número del documento">
                {isDocLoading ? '…' : docNumber || '—'}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-client-btn"
            onClick={() => setIsCustomerSheetOpen(true)}
            disabled={isCheckoutLoading}
          >
            <UserPlus size={19} strokeWidth={2.4} aria-hidden="true" />
            {customer ? customer.name : 'Ver cliente'}
          </button>

          {creditMode ? (
            <p className="m2-paynote">
              {customer
                ? `El saldo quedará en cuentas por cobrar a nombre de ${customer.name}.`
                : 'Para vender a crédito primero incluye un cliente.'}
            </p>
          ) : null}

          {payments.length > 0 ? (
            <div className="m2-field">
              <span className="m2-field__label">Pagos del cobro</span>
              <div className="m2-list">
                {payments.map((payment) => (
                  <div key={payment.id} className="m2-row">
                    <div className="m2-row__main">
                      <div className="m2-row__title">{payment.method}</div>
                      <div className="m2-row__sub">
                        {formatMoney(
                          payment.currency === 'VES'
                            ? roundMoney(payment.amountUsd * safeRate)
                            : payment.amountUsd,
                          payment.currency
                        )}
                        {payment.bankAccountId
                          ? ` · ${accounts.find((item) => item.id === payment.bankAccountId)?.name || 'Cuenta'}`
                          : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="m2-stepper__btn"
                      onClick={() => removePayment(payment.id)}
                      aria-label={`Quitar pago con ${payment.method}`}
                    >
                      <Trash size={16} strokeWidth={2.4} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {isCheckoutLoading ? <M2Loading label="Cargando formas de pago…" /> : null}

          <div className="m2-methodgrid" role="group" aria-label="Formas de pago">
            {payMethods.map((method) => {
              const Icon = method.icon;
              const used = usedMethodKeys.has(method.key);
              const limitReached = payments.length >= 3;
              const active =
                method.key === 'fiado' ? creditMode : !creditMode && activeMethod === method.key;
              return (
                <button
                  key={method.key}
                  type="button"
                  className={`m2-method${active ? ' is-active' : ''}`}
                  disabled={used || limitReached || isCheckoutLoading}
                  title={used ? 'Ya usado en este cobro' : undefined}
                  onClick={() => {
                    if (method.key === 'fiado') {
                      // Sin cliente asociado no se puede fiar: se abre «Incluir un cliente».
                      if (!customer) {
                        setIsCustomerSheetOpen(true);
                        return;
                      }
                      setCreditMode((prev) => !prev);
                      return;
                    }
                    setCreditMode(false);
                    setActiveMethod(method.key);
                  }}
                  aria-pressed={active}
                >
                  <Icon size={26} strokeWidth={1.8} aria-hidden="true" />
                  <span>{method.label}</span>
                </button>
              );
            })}
          </div>

          {payments.length >= 3 ? (
            <p className="m2-paynote">
              Máximo 3 formas de pago por venta. Quita una para cambiarla.
            </p>
          ) : null}

          {!creditMode ? (
            <div className="m2-paybalance">
              <div className="m2-inline">
                <span className="m2-meta">Pagado</span>
                <span className="m2-amount m2-amount--sm">{formatUsd(paidUsd)}</span>
              </div>
              <div className="m2-inline">
                <span className="m2-meta">{remainingUsd > 0.02 ? 'Falta' : 'Completo'}</span>
                <span
                  className={`m2-amount m2-amount--sm${remainingUsd > 0.02 ? ' m2-tone-down' : ''}`}
                >
                  {formatUsd(remainingUsd)}
                </span>
              </div>
            </div>
          ) : null}

          <div className="m2-totalbar m2-paybar">
            <button
              type="button"
              className="m2-btn m2-btn--block m2-btn--quiet"
              onClick={openPark}
              disabled={isSubmitting}
            >
              Guardar pedido
            </button>
            <button
              type="button"
              className="m2-btn m2-btn--green m2-btn--block"
              onClick={handleAdvance}
              disabled={isSubmitting || isCheckoutLoading || (creditMode && !customer)}
            >
              {isSubmitting
                ? 'Guardando…'
                : creditMode
                  ? `Vender a crédito ${formatUsd(totalUsd)}`
                  : remainingUsd <= 0.02
                    ? `Finalizar venta ${formatUsd(totalUsd)}`
                    : 'Avanzar'}
              <ChevronRight size={20} strokeWidth={2.6} aria-hidden="true" />
            </button>
          </div>
        </>
      ) : null}

      {/* --------------------------- Valor recibido --------------------------- */}
      {screen === 'received' ? (
        <>
          <SellHead
            title={`Pagos: ${currentMethod.label}`}
            onBack={() => setScreen('payments')}
          />

          <div className="m2-received">
            <p className="m2-received__label">VALOR RECIBIDO</p>
            <p className="m2-received__amount">
              {formatMoney(receivedValue, receivedCurrency)}
            </p>
            <p className="m2-received__total">
              Total a pagar: {formatMoney(roundMoney(remainingUsd * safeRate), 'VES')} ·{' '}
              {formatUsd(remainingUsd)}
            </p>

            <div className="m2-received__currency">
              <button
                type="button"
                className="m2-linkbtn"
                onClick={() =>
                  setReceivedText(
                    formatInputAmount(
                      receivedCurrency === 'VES' ? remainingUsd * safeRate : remainingUsd
                    )
                  )
                }
              >
                Usar total
              </button>
            </div>

            <div className="m2-received__accounts">
              <span className="m2-field__label">Entra en</span>
              <p className="m2-received__account">
                {receivedAccount
                  ? `${receivedAccount.name} · ${receivedAccount.currency}`
                  : 'Cuenta no registrada'}
              </p>
            </div>

            <p className={`m2-received__change${receivedEnough ? '' : ' is-short'}`}>
              {receivedEnough
                ? `Vuelto: ${formatMoney(receivedChange, receivedCurrency)}`
                : `Falta: ${formatMoney(receivedMissing, receivedCurrency)}`}
            </p>
          </div>

          <div className="m2-keypad" role="group" aria-label="Teclado numérico">
            {KEYPAD.map((digit) => (
              <button key={digit} type="button" className="m2-key" onClick={() => pressKey(digit)}>
                {digit}
              </button>
            ))}
            <button type="button" className="m2-key" onClick={() => pressKey(',')} aria-label="Separador decimal">
              ,
            </button>
            <button type="button" className="m2-key" onClick={() => pressKey('0')}>
              0
            </button>
            <button type="button" className="m2-key" onClick={() => pressKey('back')} aria-label="Borrar último dígito">
              <Delete size={22} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            className="m2-btn m2-btn--green m2-btn--block m2-btn--cta"
            onClick={addPaymentAndContinue}
            disabled={isSubmitting}
          >
            {isSubmitting
              ? 'Guardando…'
              : receivedEnough
                ? `Finalizar ${formatMoney(receivedValue, receivedCurrency)}`
                : `Agregar pago ${formatMoney(receivedValue, receivedCurrency)}`}
          </button>
        </>
      ) : null}

      {/* -------------------------------- Hecho ------------------------------- */}
      {screen === 'done' && done ? (
        <>
          <SellHead title="Hecho" />
          <div className="m2-done">
            <div className="m2-done__check" aria-hidden="true">
              <Check size={64} strokeWidth={3.2} />
            </div>
            <p className="m2-done__title">Hecho</p>
            <p className="m2-done__amount">{formatBs(roundMoney(done.totalUsd * done.rate))}</p>
            <p className="m2-done__alt">{formatUsd(done.totalUsd)}</p>
            {done.customerName ? (
              <p className="m2-done__customer">{done.customerName}</p>
            ) : null}
            {done.changeUsd > 0 ? (
              <p className="m2-done__customer">
                Vuelto: {formatBs(roundMoney(done.changeUsd * done.rate))} ·{' '}
                {formatUsd(done.changeUsd)}
              </p>
            ) : null}
            {done.docNumber ? (
              <p className="m2-meta">
                {done.docType === 'NOTA' ? 'Nota de entrega' : 'Factura'} N.º {done.docNumber}
              </p>
            ) : null}
            {done.warning ? <M2Error message={done.warning} /> : null}
          </div>

          {done.customerId || done.customerPhone ? (
            <button
              type="button"
              className="m2-done__wa"
              onClick={() => void shareDoneReceipt()}
              disabled={isPreparingDone || isSharingDone}
            >
              <span aria-hidden="true">💬</span>
              {isPreparingDone
                ? 'Preparando PDF…'
                : isSharingDone
                  ? 'Enviando…'
                  : 'Hablar con el cliente'}
            </button>
          ) : null}

          <button type="button" className="m2-btn m2-btn--yellow m2-btn--block" onClick={openReceipt}>
            <Receipt size={20} strokeWidth={2.2} aria-hidden="true" />
            Recibo
          </button>
          <button
            type="button"
            className="m2-btn m2-btn--green m2-btn--block"
            onClick={resetSale}
          >
            Realizar nueva venta
          </button>
          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block"
            onClick={() => navigate('/movil2')}
          >
            Ir al menú principal
          </button>
        </>
      ) : null}

      {/* ------------------------------- Hojas -------------------------------- */}

      {isCustomerSheetOpen ? (
        <M2Sheet
          title="Incluir un cliente"
          onClose={() => {
            setIsCustomerSheetOpen(false);
            setIsNewCustomerOpen(false);
          }}
        >
          <div className="m2-search">
            <span className="m2-search__icon" aria-hidden="true">
              <Search size={20} />
            </span>
            <input
              className="m2-input"
              type="search"
              value={customerSearch}
              onChange={(event) => setCustomerSearch(event.target.value)}
              placeholder="Buscar por nombre, cédula o teléfono"
              aria-label="Buscar cliente"
            />
          </div>

          <div className="m2-sheet-list">
            {customerSheetOptions}
            {!isNewCustomerOpen && filteredCustomers.length === 0 ? (
              <M2Empty title="Sin clientes" hint="Crea uno rápido aquí mismo." />
            ) : null}
          </div>

          {isNewCustomerOpen ? (
            <CustomerForm
              onCancel={() => setIsNewCustomerOpen(false)}
              onSaved={(created) => {
                setCustomers((prev) => [created, ...prev]);
                setCustomer(created);
                setIsNewCustomerOpen(false);
                setIsCustomerSheetOpen(false);
                show(`Cliente "${created.name}" guardado.`);
              }}
            />
          ) : (
            <button
              type="button"
              className="m2-btn m2-btn--block m2-btn--primary"
              onClick={() => setIsNewCustomerOpen(true)}
            >
              <UserPlus size={18} strokeWidth={2.4} aria-hidden="true" />
              Nuevo cliente
            </button>
          )}
        </M2Sheet>
      ) : null}

      {isNewProductOpen ? (
        <M2Sheet title="Nuevo producto" onClose={() => setIsNewProductOpen(false)}>
          <label className="m2-field">
            <span className="m2-field__label">Nombre</span>
            <input
              className="m2-input"
              value={productName}
              onChange={(event) => setProductName(event.target.value)}
              placeholder="Ej. Harina de maíz 1 kg"
            />
          </label>
          <div className="m2-actions-pair">
            <label className="m2-field">
              <span className="m2-field__label">Precio en dólares</span>
              <input
                className="m2-input"
                inputMode="decimal"
                value={productPrice}
                onChange={(event) => setProductPrice(applyAtmInput(event.target.value, 2).display)}
                placeholder="0,00"
              />
            </label>
            <label className="m2-field">
              <span className="m2-field__label">Stock inicial</span>
              <input
                className="m2-input"
                inputMode="numeric"
                value={productStock}
                onChange={(event) => setProductStock(applyAtmInput(event.target.value, 0).display)}
                placeholder="0"
              />
            </label>
          </div>
          <div className="m2-actions-pair">
            <label className="m2-field">
              <span className="m2-field__label">Categoría</span>
              <input
                className="m2-input"
                value={productCategory}
                onChange={(event) => setProductCategory(event.target.value)}
                placeholder="General"
                list="m2-categories"
              />
              <datalist id="m2-categories">
                {categories.map((category) => (
                  <option key={category} value={category} />
                ))}
              </datalist>
            </label>
            <label className="m2-field">
              <span className="m2-field__label">Unidad de venta</span>
              <select
                className="m2-select"
                value={productUnit}
                onChange={(event) => setProductUnit(event.target.value)}
              >
                <option value="Unidad">Unidad</option>
                <option value="kg">Kilogramo (kg)</option>
                <option value="L">Litro (L)</option>
                <option value="m">Metro (m)</option>
              </select>
            </label>
          </div>
          <button
            type="button"
            className="m2-btn m2-btn--green m2-btn--block"
            onClick={saveNewProduct}
            disabled={isSavingProduct}
          >
            {isSavingProduct ? 'Guardando…' : 'Guardar producto'}
          </button>
        </M2Sheet>
      ) : null}

      {isDiscountOpen ? (
        <M2Sheet title="Dar descuento" onClose={() => setIsDiscountOpen(false)}>
          <label className="m2-field">
            <span className="m2-field__label">¿A qué se aplica?</span>
            <select
              className="m2-select"
              value={discountTarget}
              onChange={(event) => setDiscountTarget(event.target.value)}
            >
              <option value="cart">Todo el carrito</option>
              {cart.map((line) => (
                <option key={line.sku} value={line.sku}>
                  {line.name}
                </option>
              ))}
            </select>
          </label>

          <div className="m2-tabs m2-tabs--2" role="tablist" aria-label="Tipo de descuento">
            <button
              type="button"
              role="tab"
              aria-selected={discountKind === 'percent'}
              className={`m2-tab${discountKind === 'percent' ? ' is-active' : ''}`}
              onClick={() => setDiscountKind('percent')}
            >
              Porcentaje
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={discountKind === 'amount'}
              className={`m2-tab${discountKind === 'amount' ? ' is-active' : ''}`}
              onClick={() => setDiscountKind('amount')}
            >
              Monto fijo
            </button>
          </div>

          <label className="m2-field">
            <span className="m2-field__label">
              {discountKind === 'percent' ? 'Porcentaje a descontar' : 'Monto en dólares'}
            </span>
            <div className="m2-amountfield">
              <span className="m2-amountfield__tag">{discountKind === 'percent' ? '%' : '$'}</span>
              <input
                type="text"
                inputMode="decimal"
                value={discountValue}
                onChange={(event) => setDiscountValue(applyAtmInput(event.target.value, discountKind === 'percent' ? 2 : 2).display)}
                placeholder="0,00"
              />
            </div>
          </label>

          <div className="m2-actions-pair">
            <button type="button" className="m2-btn m2-btn--quiet" onClick={clearDiscount}>
              Quitar
            </button>
            <button type="button" className="m2-btn m2-btn--green" onClick={applyDiscount}>
              Aplicar descuento
            </button>
          </div>
        </M2Sheet>
      ) : null}

      {isAdvanceOpen ? (
        <M2Sheet title="Saldo del cliente" onClose={() => setIsAdvanceOpen(false)}>
          {!customer ? (
            <>
              <M2Empty
                title="Sin cliente"
                hint="Incluye el cliente que se está facturando para usar su saldo a favor."
              />
              <button
                type="button"
                className="m2-btn m2-btn--block"
                onClick={() => {
                  setIsAdvanceOpen(false);
                  setIsCustomerSheetOpen(true);
                }}
              >
                Incluir un cliente
              </button>
            </>
          ) : customerAdvances.length === 0 ? (
            <M2Empty
              title="Sin saldo a favor"
              hint={`${customer.name} no tiene anticipos disponibles.`}
            />
          ) : (
            <div className="m2-sheet-list">
              {customerAdvances.map((advance) => (
                <button
                  key={advance.id}
                  type="button"
                  className="m2-product"
                  onClick={() => addAdvancePayment(advance)}
                >
                  <div className="m2-product__main">
                    <div className="m2-product__name">{advance.customerName}</div>
                    <div className="m2-product__meta">
                      Saldo disponible: {formatUsd(advance.balanceUsd)}
                    </div>
                  </div>
                  <span className="m2-badge m2-badge--ok">Usar</span>
                </button>
              ))}
            </div>
          )}
        </M2Sheet>
      ) : null}

      {isParkOpen ? (
        <M2Sheet title="Guardar pedido" onClose={() => setIsParkOpen(false)}>
          <p className="m2-meta">
            El pedido queda en espera: no descuenta stock ni cierra caja. El carrito se libera.
          </p>
          <label className="m2-field">
            <span className="m2-field__label">Nombre de la persona</span>
            <input
              className="m2-input"
              value={parkName}
              onChange={(event) => setParkName(event.target.value)}
              placeholder="Cliente sin registrar"
            />
          </label>
          <label className="m2-field">
            <span className="m2-field__label">Cédula o RIF</span>
            <input
              className="m2-input"
              value={parkDoc}
              onChange={(event) => setParkDoc(event.target.value)}
              placeholder="Opcional"
            />
          </label>
          <label className="m2-field">
            <span className="m2-field__label">Teléfono</span>
            <input
              className="m2-input"
              type="tel"
              value={parkPhone}
              onChange={(event) => setParkPhone(event.target.value)}
              placeholder="Opcional"
            />
          </label>
          <button
            type="button"
            className="m2-btn m2-btn--green m2-btn--block"
            onClick={saveParked}
            disabled={isSavingPark}
          >
            {isSavingPark ? 'Guardando…' : 'Guardar pedido'}
          </button>
        </M2Sheet>
      ) : null}

      {isParkedOpen ? (
        <M2Sheet title="Pedidos guardados" onClose={() => setIsParkedOpen(false)}>
          {isLoadingParked ? (
            <M2Loading label="Cargando pedidos…" />
          ) : parkedOrders.length === 0 ? (
            <M2Empty title="Sin pedidos guardados" hint="Cuando guardes un pedido podrás retomarlo aquí." />
          ) : (
            <div className="m2-list">
              {parkedOrders.map((order) => (
                <button
                  key={order.controlNumber}
                  type="button"
                  className="m2-row m2-row--action"
                  onClick={() => void resumeParked(order)}
                >
                  <div className="m2-row__main">
                    <div className="m2-row__title">{order.customerName}</div>
                    <div className="m2-row__sub">
                      {order.createdAt
                        ? new Date(order.createdAt).toLocaleString('es-VE', {
                            dateStyle: 'short',
                            timeStyle: 'short'
                          })
                        : order.controlNumber}{' '}
                      · {order.items.length} {order.items.length === 1 ? 'ítem' : 'ítems'}
                    </div>
                  </div>
                  <div className="m2-row__value">{formatUsd(order.totalUsd)}</div>
                  <ChevronRight size={16} strokeWidth={2.4} className="m2-row__chevron" aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
        </M2Sheet>
      ) : null}

      <BarcodeScanner
        open={isScannerOpen}
        onClose={() => setIsScannerOpen(false)}
        onDetected={handleScannedCode}
        title="Escanear producto"
        variant="m2"
        hint="Apunta al código de barras del producto."
      />

      <M2Toast message={message} />
    </div>
  );
}
