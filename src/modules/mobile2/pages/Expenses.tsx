import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getActiveExchangeRate } from '../../../lib/currency';
import { FIXED_EXPENSE_CATEGORIES, VARIABLE_EXPENSE_CATEGORIES } from '../../../lib/expenses/categories';
import { createExpense, isInPeriod, loadExpenses, roundMoney, type M2Expense } from '../data';
import { Mobile2ExpenseDetail } from './ExpenseDetail';
import {
  M2Empty,
  M2Error,
  M2Loading,
  M2PageHead,
  M2Sheet,
  M2Toast,
  formatBs,
  formatUsd,
  useToast
} from '../ui';
import { applyAtmInput, formatAtmNumber, parseDecimalInput } from '../../../lib/input/atmInput';

type ExpenseFilter = 'FIJO' | 'VARIABLE' | 'TODOS';

const todayIso = () => new Date().toISOString().slice(0, 10);

const expenseUsd = (expense: M2Expense): number => {
  const rate = expense.exchangeRate > 0 ? expense.exchangeRate : 1;
  return expense.currency === 'VES' ? roundMoney(expense.amount / rate) : expense.amount;
};

const isPaid = (expense: M2Expense) => expense.status.toUpperCase() === 'PAGADO';

export function Mobile2Expenses() {
  const navigate = useNavigate();
  const { message, show } = useToast();
  const rate = getActiveExchangeRate();

  const [expenses, setExpenses] = useState<M2Expense[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<ExpenseFilter>('TODOS');
  const [selectedExpense, setSelectedExpense] = useState<M2Expense | null>(null);

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [amountText, setAmountText] = useState('');
  const [currency, setCurrency] = useState<'USD' | 'VES'>('USD');
  const [type, setType] = useState<'FIJO' | 'VARIABLE'>('VARIABLE');
  const [category, setCategory] = useState<string>(VARIABLE_EXPENSE_CATEGORIES[0]);
  const [dueDate, setDueDate] = useState(todayIso());
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const reload = async () => {
    const result = await loadExpenses();
    if (result.ok) {
      setExpenses(result.data || []);
      setError(null);
    } else {
      setError(result.error || 'No se pudieron cargar los gastos.');
    }
  };

  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      await reload();
      if (active) setIsLoading(false);
    };
    void load();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const categories = type === 'FIJO' ? FIXED_EXPENSE_CATEGORIES : VARIABLE_EXPENSE_CATEGORIES;

  const totals = useMemo(() => {
    let month = 0;
    let pending = 0;
    for (const expense of expenses) {
      const amount = expenseUsd(expense);
      const reference = expense.createdAt || expense.dueDate;
      if (isInPeriod(reference, 'month')) month += amount;
      if (!isPaid(expense)) pending += amount;
    }
    return { month: roundMoney(month), pending: roundMoney(pending) };
  }, [expenses]);

  const visible = useMemo(() => {
    return expenses
      .filter((expense) => (filter === 'TODOS' ? true : expense.type === filter))
      .sort((a, b) => (b.createdAt || b.dueDate).localeCompare(a.createdAt || a.dueDate));
  }, [expenses, filter]);

  const openForm = () => {
    setName('');
    setAmountText('');
    setCurrency('USD');
    setType('VARIABLE');
    setCategory(VARIABLE_EXPENSE_CATEGORIES[0]);
    setDueDate(todayIso());
    setFormError(null);
    setIsFormOpen(true);
  };

  const selectType = (next: 'FIJO' | 'VARIABLE') => {
    setType(next);
    setCategory(next === 'FIJO' ? FIXED_EXPENSE_CATEGORIES[0] : VARIABLE_EXPENSE_CATEGORIES[0]);
  };

  const save = async () => {
    const parsed = parseDecimalInput(amountText);
    if (!name.trim()) {
      setFormError('Escribe el nombre del gasto.');
      return;
    }
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setFormError('Escribe un monto mayor que cero.');
      return;
    }
    setIsSaving(true);
    setFormError(null);
    const result = await createExpense({
      name: name.trim(),
      description: name.trim(),
      category,
      type,
      amount: parsed,
      currency,
      exchangeRate: rate,
      dueDate
    });
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo guardar el gasto.');
      return;
    }
    setIsFormOpen(false);
    show(`Gasto "${name.trim()}" anotado.`);
    setIsLoading(true);
    await reload();
    setIsLoading(false);
  };

  return (
    <div className="m2-screen">
      <M2PageHead
        title="Gastos"
        onBack={() => navigate('/movil2')}
        actions={
          <button type="button" className="m2-btn m2-btn--primary" onClick={openForm}>
            Anotar gasto
          </button>
        }
      />

      <div className="m2-grid-2">
        <div className="m2-stat">
          <span className="m2-stat__label">Gastos del mes</span>
          <span className="m2-stat__value">{formatUsd(totals.month)}</span>
          <span className="m2-stat__hint">{formatBs(totals.month * rate)}</span>
        </div>
        <div className="m2-stat">
          <span className="m2-stat__label">Por pagar</span>
          <span className="m2-stat__value m2-tone-down">{formatUsd(totals.pending)}</span>
          <span className="m2-stat__hint">{formatBs(totals.pending * rate)}</span>
        </div>
      </div>

      <div className="m2-tabs">
        {(
          [
            { id: 'FIJO', label: 'Fijos' },
            { id: 'VARIABLE', label: 'Comunes' },
            { id: 'TODOS', label: 'Todos' }
          ] as Array<{ id: ExpenseFilter; label: string }>
        ).map((option) => (
          <button
            key={option.id}
            type="button"
            className={`m2-tab${filter === option.id ? ' is-active' : ''}`}
            onClick={() => setFilter(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>

      {error ? <M2Error message={error} /> : null}
      {isLoading ? <M2Loading label="Cargando gastos…" /> : null}

      {!isLoading && visible.length === 0 ? (
        <M2Empty title="Sin gastos" hint="Anota tus gastos fijos y comunes para saber la ganancia real." />
      ) : null}

      <div className="m2-stack">
        {visible.map((expense) => (
          <div
            key={expense.id}
            className="m2-card m2-expense-card"
            role="button"
            tabIndex={0}
            onClick={() => setSelectedExpense(expense)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                setSelectedExpense(expense);
              }
            }}
          >
            <div className="m2-inline">
              <div className="m2-row__main">
                <div className="m2-row__title">{expense.name}</div>
                <div className="m2-row__sub">
                  {expense.category} · {expense.type === 'FIJO' ? 'Fijo' : 'Común'}
                </div>
              </div>
              <div className="m2-row__value">
                {expense.currency === 'VES' ? formatBs(expense.amount) : formatUsd(expense.amount)}
              </div>
            </div>
            <div className="m2-inline" style={{ marginTop: 8 }}>
              <span className={`m2-badge ${isPaid(expense) ? 'm2-badge--ok' : 'm2-badge--warn'}`}>
                {isPaid(expense) ? 'Pagado' : 'Pendiente'}
              </span>
              <span className="m2-meta">
                {expense.dueDate ? `Vence ${expense.dueDate.slice(0, 10)}` : 'Sin fecha'}
              </span>
            </div>
          </div>
        ))}
      </div>

      {isFormOpen ? (
        <M2Sheet title="Anotar gasto" onClose={() => (isSaving ? null : setIsFormOpen(false))}>
          <label className="m2-field">
            <span className="m2-field__label">¿Qué se pagó?</span>
            <input
              className="m2-input"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Ej. Luz del local"
            />
          </label>

          <div className="m2-grid-2">
            <label className="m2-field">
              <span className="m2-field__label">Monto</span>
              <input
                className="m2-input"
                type="text"
                inputMode="decimal"
                value={amountText}
                onChange={(event) => setAmountText(event.target.value)}
                placeholder="0,00"
              />
            </label>
            <label className="m2-field">
              <span className="m2-field__label">Moneda</span>
              <select
                className="m2-select"
                value={currency}
                onChange={(event) => setCurrency(event.target.value === 'VES' ? 'VES' : 'USD')}
              >
                <option value="USD">Dólares</option>
                <option value="VES">Bolívares</option>
              </select>
            </label>
          </div>

          <div className="m2-field">
            <span className="m2-field__label">Tipo de gasto</span>
            <div className="m2-chips">
              <button
                type="button"
                className={`m2-chip${type === 'VARIABLE' ? ' is-active' : ''}`}
                onClick={() => selectType('VARIABLE')}
              >
                Común
              </button>
              <button
                type="button"
                className={`m2-chip${type === 'FIJO' ? ' is-active' : ''}`}
                onClick={() => selectType('FIJO')}
              >
                Fijo
              </button>
            </div>
          </div>

          <label className="m2-field">
            <span className="m2-field__label">Rubro</span>
            <select
              className="m2-select"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              {categories.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>

          <label className="m2-field">
            <span className="m2-field__label">Fecha de pago</span>
            <input
              className="m2-input"
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
            />
          </label>

          {formError ? <M2Error message={formError} /> : null}

          <button
            type="button"
            className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
            onClick={save}
            disabled={isSaving}
          >
            {isSaving ? 'Guardando…' : 'Guardar gasto'}
          </button>
        </M2Sheet>
      ) : null}

      {selectedExpense ? (
        <Mobile2ExpenseDetail
          expense={selectedExpense}
          onClose={() => setSelectedExpense(null)}
          onChanged={reload}
        />
      ) : null}

      <M2Toast message={message} />
    </div>
  );
}
