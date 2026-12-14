import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, Search, Trash } from 'lucide-react';
import { getActiveExchangeRate } from '../../../lib/currency';
import {
  createQuickSale,
  loadBankAccounts,
  loadCustomers,
  loadProducts,
  roundMoney,
  type M2Account,
  type M2Customer,
  type M2Product
} from '../data';
import {
  M2Empty,
  M2Error,
  M2Loading,
  M2Sheet,
  M2Toast,
  formatBs,
  formatUsd,
  useToast
} from '../ui';

interface CartLine {
  sku: string;
  name: string;
  unitPriceUsd: number;
  quantity: number;
  stock: number;
  unit: string;
}

type PayKey = 'cash-ves' | 'cash-usd' | 'account';

interface PayOption {
  key: PayKey;
  method: string;
  currency: 'USD' | 'VES';
  bankAccountId: string | null;
}

const isDecimalUnit = (unit: string) => /kilo|kg|metro|litro|gramo|lb/i.test(unit || '');

const formatQty = (value: number) =>
  Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, '');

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
    // «1.000» o «1.000.000»: el punto separa miles, no decimales.
    normalized = cleaned.replace(/\./g, '');
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : 0;
};

export function Mobile2Sell() {
  const { message, show } = useToast();
  const rate = getActiveExchangeRate();
  const safeRate = rate > 0 ? rate : 1;

  const screenRef = useRef<HTMLDivElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);

  const [products, setProducts] = useState<M2Product[]>([]);
  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [customers, setCustomers] = useState<M2Customer[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);

  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [mode, setMode] = useState<'CONTADO' | 'CREDITO'>('CONTADO');
  const [payKey, setPayKey] = useState<PayKey>('cash-ves');
  const [bankId, setBankId] = useState('');
  const [amountText, setAmountText] = useState('');
  const [isManualAmount, setIsManualAmount] = useState(false);
  const [customerId, setCustomerId] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      setError(null);
      const [productResult, accountResult, customerResult] = await Promise.all([
        loadProducts(),
        loadBankAccounts(),
        loadCustomers()
      ]);
      if (!active) return;
      if (productResult.ok) {
        setProducts(productResult.data || []);
      } else {
        setError(productResult.error || 'No se pudo cargar la mercancía.');
      }
      if (accountResult.ok) {
        const list = accountResult.data || [];
        setAccounts(list);
        if (list.length > 0) setBankId(list[0].id);
      }
      if (customerResult.ok) setCustomers(customerResult.data || []);
      setIsLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const filteredProducts = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = products.filter((product) => {
      if (!term) return true;
      return (
        product.name.toLowerCase().includes(term) ||
        product.sku.toLowerCase().includes(term) ||
        product.category.toLowerCase().includes(term)
      );
    });
    return list.slice(0, 80);
  }, [products, search]);

  const totalUsd = useMemo(
    () => roundMoney(cart.reduce((sum, line) => sum + line.unitPriceUsd * line.quantity, 0)),
    [cart]
  );
  const totalBs = roundMoney(totalUsd * safeRate);
  const unitsCount = useMemo(
    () => cart.reduce((sum, line) => sum + line.quantity, 0),
    [cart]
  );

  const bankAccount = accounts.find((account) => account.id === bankId) || accounts[0] || null;
  const activeOption = useMemo<PayOption>(() => {
    if (payKey === 'account' && bankAccount) {
      return {
        key: 'account',
        method: `${bankAccount.name} (${bankAccount.currency})`,
        currency: bankAccount.currency,
        bankAccountId: bankAccount.id
      };
    }
    if (payKey === 'cash-usd') {
      return { key: 'cash-usd', method: 'Efectivo $', currency: 'USD', bankAccountId: null };
    }
    return { key: 'cash-ves', method: 'Efectivo Bs', currency: 'VES', bankAccountId: null };
  }, [payKey, bankAccount]);

  // Monto que se completa solo, en la moneda del pago elegido.
  const autoAmount = activeOption.currency === 'VES' ? totalBs : totalUsd;
  const receivedAmount = isManualAmount ? parseAmount(amountText) : autoAmount;
  const receivedUsd =
    activeOption.currency === 'VES'
      ? roundMoney(receivedAmount / safeRate)
      : roundMoney(receivedAmount);
  const changeAmount = roundMoney(receivedAmount - autoAmount);
  const isShort = changeAmount < -0.005;
  const amountDisplay = isManualAmount ? amountText : autoAmount.toFixed(2);
  const currencyTag = activeOption.currency === 'VES' ? 'Bs.' : '$';

  const addToCart = (product: M2Product) => {
    if (product.stock <= 0) {
      show(`"${product.name}" está agotado.`);
      return;
    }
    setCart((prev) => {
      const existing = prev.find((line) => line.sku === product.sku);
      const step = isDecimalUnit(product.unit) ? 0.5 : 1;
      if (existing) {
        const nextQty = roundMoney(existing.quantity + step);
        if (nextQty > existing.stock + 0.0001) {
          show(`Solo hay ${formatQty(existing.stock)} ${product.unit.toLowerCase()} de "${product.name}".`);
          return prev;
        }
        return prev.map((line) =>
          line.sku === product.sku ? { ...line, quantity: nextQty } : line
        );
      }
      return [
        ...prev,
        {
          sku: product.sku,
          name: product.name,
          unitPriceUsd: product.priceUsd,
          quantity: step,
          stock: product.stock,
          unit: product.unit
        }
      ];
    });
  };

  const changeQuantity = (sku: string, direction: 1 | -1) => {
    setCart((prev) =>
      prev
        .map((line) => {
          if (line.sku !== sku) return line;
          const step = isDecimalUnit(line.unit) ? 0.5 : 1;
          const nextQty = roundMoney(line.quantity + step * direction);
          if (nextQty > line.stock + 0.0001) {
            show(`Solo hay ${formatQty(line.stock)} disponibles de "${line.name}".`);
            return line;
          }
          return { ...line, quantity: nextQty };
        })
        .filter((line) => line.quantity > 0)
    );
  };

  const removeLine = (sku: string) => {
    setCart((prev) => prev.filter((line) => line.sku !== sku));
  };

  const choosePay = (key: PayKey) => {
    setPayKey(key);
    setIsManualAmount(false);
    setAmountText('');
  };

  const chooseManual = () => {
    setIsManualAmount(true);
    setAmountText('');
    window.setTimeout(() => amountRef.current?.focus(), 0);
  };

  const openCheckout = () => {
    if (cart.length === 0) {
      show('Agrega productos antes de cobrar.');
      return;
    }
    setMode('CONTADO');
    setPayKey('cash-ves');
    setIsManualAmount(false);
    setAmountText('');
    setCustomerId('');
    setCustomerSearch('');
    setIsCheckoutOpen(true);
  };

  const filteredCustomers = useMemo(() => {
    const term = customerSearch.trim().toLowerCase();
    const list = customers.filter(
      (customer) =>
        !term ||
        customer.name.toLowerCase().includes(term) ||
        customer.docNumber.toLowerCase().includes(term) ||
        customer.phone.includes(term)
    );
    return list.slice(0, 40);
  }, [customers, customerSearch]);

  const selectedCustomer = customers.find((customer) => customer.id === customerId) || null;

  const resetSaleForm = () => {
    setCart([]);
    setSearch('');
    setIsCheckoutOpen(false);
    setMode('CONTADO');
    setPayKey('cash-ves');
    setIsManualAmount(false);
    setAmountText('');
    setCustomerId('');
    setCustomerSearch('');
  };

  const scrollToTop = () => {
    const scroller = screenRef.current?.parentElement;
    if (scroller) scroller.scrollTop = 0;
  };

  const confirmSale = async () => {
    if (mode === 'CONTADO' && receivedUsd + 0.02 < totalUsd) {
      show('Lo recibido es menor que el total a cobrar.');
      return;
    }
    if (mode === 'CREDITO' && !customerId) {
      show('Elige el cliente para anotar el fiado.');
      return;
    }

    setIsSubmitting(true);
    const result = await createQuickSale({
      lines: cart.map((line) => ({
        sku: line.sku,
        name: line.name,
        quantity: line.quantity,
        unitPriceUsd: line.unitPriceUsd
      })),
      rate: safeRate,
      paymentType: mode,
      customerId: mode === 'CREDITO' ? customerId : null,
      payment:
        mode === 'CONTADO'
          ? {
              method: activeOption.method,
              amountUsd: totalUsd,
              currency: activeOption.currency,
              bankAccountId: activeOption.bankAccountId
            }
          : null
    });
    setIsSubmitting(false);

    if (!result.success) {
      show(result.error || 'No se pudo registrar la venta.');
      return;
    }

    setProducts((prev) =>
      prev.map((product) => {
        const sold = cart.find((line) => line.sku === product.sku);
        return sold
          ? { ...product, stock: Math.max(0, roundMoney(product.stock - sold.quantity)) }
          : product;
      })
    );
    resetSaleForm();
    scrollToTop();
    show(
      mode === 'CREDITO'
        ? `Fiado anotado (${result.docNumber}).`
        : `Venta ${result.docNumber} cobrada.`
    );
    if (result.warning) {
      window.setTimeout(() => show(result.warning as string), 3000);
    }
  };

  return (
    <div className="m2-screen" ref={screenRef}>
      <h1 className="m2-page-title">Venta rápida</h1>

      <div className="m2-search">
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
      </div>

      {error ? <M2Error message={error} /> : null}
      {isLoading ? <M2Loading label="Cargando mercancía…" /> : null}

      {!isLoading && filteredProducts.length === 0 ? (
        <M2Empty
          title="No hay productos"
          hint={search.trim() ? 'Prueba con otro nombre o código.' : 'Registra mercancía para poder vender.'}
        />
      ) : null}

      <div className="m2-stack">
        {filteredProducts.map((product) => (
          <button
            key={product.sku}
            type="button"
            className="m2-product"
            onClick={() => addToCart(product)}
            disabled={product.stock <= 0}
          >
            <div className="m2-product__main">
              <div className="m2-product__name">{product.name}</div>
              <div className="m2-product__meta">
                {product.stock > 0
                  ? `${formatQty(product.stock)} ${product.unit.toLowerCase()} disponibles`
                  : 'Agotado'}
              </div>
            </div>
            <div className="m2-product__price">{formatUsd(product.priceUsd)}</div>
          </button>
        ))}
      </div>

      {cart.length > 0 ? (
        <div className="m2-totalbar">
          <div className="m2-totalbar__row">
            <span className="m2-meta">
              {formatQty(unitsCount)} {unitsCount === 1 ? 'artículo' : 'artículos'}
            </span>
            <span className="m2-amount m2-amount--lg">{formatUsd(totalUsd)}</span>
          </div>
          <button type="button" className="m2-btn m2-btn--green m2-btn--block m2-btn--cta" onClick={openCheckout}>
            Cobrar {formatUsd(totalUsd)}
          </button>
        </div>
      ) : null}

      {isCheckoutOpen ? (
        <M2Sheet title="Cobrar" onClose={() => (isSubmitting ? null : setIsCheckoutOpen(false))}>
          <div className="m2-list">
            {cart.map((line) => (
              <div key={line.sku} className="m2-row">
                <div className="m2-row__main">
                  <div className="m2-row__title">{line.name}</div>
                  <div className="m2-row__sub">
                    {formatUsd(line.unitPriceUsd)} × {formatQty(line.quantity)}
                  </div>
                </div>
                <div className="m2-stepper">
                  <button
                    type="button"
                    className="m2-stepper__btn"
                    onClick={() => changeQuantity(line.sku, -1)}
                    aria-label={`Quitar uno de ${line.name}`}
                  >
                    <Minus size={16} strokeWidth={2.5} />
                  </button>
                  <span className="m2-stepper__value">{formatQty(line.quantity)}</span>
                  <button
                    type="button"
                    className="m2-stepper__btn"
                    onClick={() => changeQuantity(line.sku, 1)}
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
            ))}
          </div>

          <div className="m2-tabs m2-tabs--2" role="tablist" aria-label="Forma de cobro">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'CONTADO'}
              className={`m2-tab${mode === 'CONTADO' ? ' is-active' : ''}`}
              onClick={() => setMode('CONTADO')}
            >
              Contado
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'CREDITO'}
              className={`m2-tab${mode === 'CREDITO' ? ' is-active' : ''}`}
              onClick={() => setMode('CREDITO')}
            >
              Fiado
            </button>
          </div>

          {mode === 'CONTADO' ? (
            <>
              <div className="m2-field">
                <span className="m2-field__label">¿Cómo paga?</span>
                <div className="m2-paygrid">
                  <button
                    type="button"
                    className={`m2-pay${payKey === 'cash-ves' ? ' is-active' : ''}`}
                    onClick={() => choosePay('cash-ves')}
                    aria-pressed={payKey === 'cash-ves'}
                  >
                    <span className="m2-pay__label">Efectivo Bs</span>
                    <span className="m2-pay__amount">{formatBs(totalBs)}</span>
                  </button>
                  <button
                    type="button"
                    className={`m2-pay${payKey === 'cash-usd' ? ' is-active' : ''}`}
                    onClick={() => choosePay('cash-usd')}
                    aria-pressed={payKey === 'cash-usd'}
                  >
                    <span className="m2-pay__label">Efectivo $</span>
                    <span className="m2-pay__amount">{formatUsd(totalUsd)}</span>
                  </button>
                  {bankAccount ? (
                    <button
                      type="button"
                      className={`m2-pay${payKey === 'account' ? ' is-active' : ''}`}
                      onClick={() => choosePay('account')}
                      aria-pressed={payKey === 'account'}
                    >
                      <span className="m2-pay__label">{bankAccount.name}</span>
                      <span className="m2-pay__amount">
                        {bankAccount.currency === 'VES' ? formatBs(totalBs) : formatUsd(totalUsd)}
                      </span>
                    </button>
                  ) : null}
                </div>
              </div>

              {accounts.length > 1 ? (
                <label className="m2-field">
                  <span className="m2-field__label">Cuenta del pago</span>
                  <select
                    className="m2-select"
                    value={bankAccount?.id || ''}
                    onChange={(event) => {
                      setBankId(event.target.value);
                      choosePay('account');
                    }}
                  >
                    {accounts.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.name} ({account.currency})
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <label className="m2-field">
                <span className="m2-field__label">
                  Monto recibido en {activeOption.currency === 'VES' ? 'bolívares' : 'dólares'}
                </span>
                <div className="m2-amountfield">
                  <span className="m2-amountfield__tag">{currencyTag}</span>
                  <input
                    ref={amountRef}
                    type="text"
                    inputMode="decimal"
                    value={amountDisplay}
                    onChange={(event) => {
                      setIsManualAmount(true);
                      setAmountText(event.target.value);
                    }}
                    onFocus={(event) => event.currentTarget.select()}
                    placeholder="0,00"
                    aria-label={`Monto recibido en ${activeOption.currency === 'VES' ? 'bolívares' : 'dólares'}`}
                  />
                </div>
                {isManualAmount ? (
                  <button
                    type="button"
                    className="m2-linkbtn"
                    onClick={() => {
                      setIsManualAmount(false);
                      setAmountText('');
                    }}
                  >
                    Usar el total exacto
                  </button>
                ) : (
                  <>
                    <span className="m2-meta">
                      Se completa solo con el total según la forma de pago.
                    </span>
                    <button type="button" className="m2-linkbtn" onClick={chooseManual}>
                      Escribir otro monto
                    </button>
                  </>
                )}
              </label>

              <div className="m2-card">
                <div className="m2-inline">
                  <span className="m2-meta">Total</span>
                  <span className="m2-amount m2-amount--md">{formatUsd(totalUsd)}</span>
                </div>
                <div className="m2-inline" style={{ marginTop: 6 }}>
                  <span className="m2-meta">En bolívares</span>
                  <span className="m2-amount m2-amount--sm">{formatBs(totalBs)}</span>
                </div>
                <div className="m2-inline" style={{ marginTop: 6 }}>
                  <span className="m2-meta">{isShort ? 'Falta' : 'Vuelto'}</span>
                  <span className={`m2-amount m2-amount--md${isShort ? ' m2-tone-down' : ''}`}>
                    {activeOption.currency === 'VES'
                      ? formatBs(Math.abs(changeAmount))
                      : formatUsd(Math.abs(changeAmount))}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <>
              <label className="m2-field">
                <span className="m2-field__label">Cliente del fiado</span>
                <input
                  className="m2-input"
                  type="search"
                  value={customerSearch}
                  onChange={(event) => setCustomerSearch(event.target.value)}
                  placeholder="Buscar por nombre o cédula"
                />
              </label>

              <div className="m2-list" style={{ maxHeight: 260, overflowY: 'auto' }}>
                {filteredCustomers.length === 0 ? (
                  <M2Empty title="Sin clientes" hint="Registra clientes desde el panel para anotar fiados." />
                ) : (
                  filteredCustomers.map((customer) => (
                    <button
                      key={customer.id}
                      type="button"
                      className={`m2-product${customerId === customer.id ? ' is-selected' : ''}`}
                      style={{
                        marginBottom: 8,
                        borderColor: customerId === customer.id ? 'var(--m2-line)' : undefined
                      }}
                      onClick={() => setCustomerId(customer.id)}
                    >
                      <div className="m2-product__main">
                        <div className="m2-product__name">{customer.name}</div>
                        <div className="m2-product__meta">{customer.docNumber || customer.phone || 'Sin documento'}</div>
                      </div>
                      {customerId === customer.id ? <span className="m2-badge m2-badge--ok">Elegido</span> : null}
                    </button>
                  ))
                )}
              </div>

              <p className="m2-meta">
                Se anotará un fiado de {formatUsd(totalUsd)} a nombre de{' '}
                <strong>{selectedCustomer ? selectedCustomer.name : '—'}</strong>.
              </p>
            </>
          )}

          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
            onClick={confirmSale}
            disabled={isSubmitting}
          >
            {isSubmitting
              ? 'Guardando…'
              : mode === 'CREDITO'
                ? `Anotar fiado ${formatUsd(totalUsd)}`
                : `Cobrar ${formatUsd(totalUsd)}`}
          </button>
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </div>
  );
}
