import { useEffect, useMemo, useState } from 'react';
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

const isDecimalUnit = (unit: string) => /kilo|kg|metro|litro|gramo|lb/i.test(unit || '');

const formatQty = (value: number) =>
  Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, '');

export function Mobile2Sell() {
  const { message, show } = useToast();
  const rate = getActiveExchangeRate();

  const [products, setProducts] = useState<M2Product[]>([]);
  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [customers, setCustomers] = useState<M2Customer[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);

  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [mode, setMode] = useState<'CONTADO' | 'CREDITO'>('CONTADO');
  const [accountId, setAccountId] = useState<string>('');
  const [receivedText, setReceivedText] = useState('');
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
        if (list.length > 0) setAccountId(list[0].id);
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
  const unitsCount = useMemo(
    () => cart.reduce((sum, line) => sum + line.quantity, 0),
    [cart]
  );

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

  const openCheckout = () => {
    if (cart.length === 0) {
      show('Agrega productos antes de cobrar.');
      return;
    }
    setMode('CONTADO');
    setReceivedText('');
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

  const receivedUsd = useMemo(() => {
    if (!receivedText.trim()) return totalUsd;
    const parsed = parseFloat(receivedText.replace(',', '.'));
    return Number.isFinite(parsed) ? roundMoney(parsed) : totalUsd;
  }, [receivedText, totalUsd]);

  const changeUsd = roundMoney(receivedUsd - totalUsd);
  const selectedAccount = accounts.find((account) => account.id === accountId) || null;
  const selectedCustomer = customers.find((customer) => customer.id === customerId) || null;

  const confirmSale = async () => {
    if (mode === 'CONTADO' && receivedText.trim() && receivedUsd + 0.01 < totalUsd) {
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
      rate,
      paymentType: mode,
      customerId: mode === 'CREDITO' ? customerId : null,
      payment:
        mode === 'CONTADO'
          ? {
              method: selectedAccount
                ? `${selectedAccount.name} (${selectedAccount.currency})`
                : 'Efectivo',
              amountUsd: totalUsd,
              bankAccountId: selectedAccount?.id || null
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
    setCart([]);
    setIsCheckoutOpen(false);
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
    <div className="m2-screen">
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
                <div className="m2-chips">
                  {accounts.length === 0 ? (
                    <span className="m2-chip is-active">Efectivo</span>
                  ) : (
                    accounts.map((account) => (
                      <button
                        key={account.id}
                        type="button"
                        className={`m2-chip${accountId === account.id ? ' is-active' : ''}`}
                        onClick={() => setAccountId(account.id)}
                      >
                        {account.name}
                      </button>
                    ))
                  )}
                </div>
              </div>

              <label className="m2-field">
                <span className="m2-field__label">Recibido (opcional)</span>
                <input
                  className="m2-input"
                  type="text"
                  inputMode="decimal"
                  value={receivedText}
                  onChange={(event) => setReceivedText(event.target.value)}
                  placeholder={totalUsd.toFixed(2)}
                />
              </label>

              <div className="m2-card">
                <div className="m2-inline">
                  <span className="m2-meta">Total</span>
                  <span className="m2-amount m2-amount--md">{formatUsd(totalUsd)}</span>
                </div>
                <div className="m2-inline" style={{ marginTop: 6 }}>
                  <span className="m2-meta">En bolívares</span>
                  <span className="m2-amount m2-amount--sm">{formatBs(totalUsd * rate)}</span>
                </div>
                {receivedText.trim() ? (
                  <div className="m2-inline" style={{ marginTop: 6 }}>
                    <span className="m2-meta">Vuelto</span>
                    <span className={`m2-amount m2-amount--md ${changeUsd < 0 ? 'm2-tone-down' : ''}`}>
                      {formatUsd(changeUsd)}
                    </span>
                  </div>
                ) : null}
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
