import { useState, useEffect, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Plus,
  Search,
  Download,
  Calendar,
  CheckCircle,
  CheckCircle2,
  Building,
  CreditCard,
  X,
  FileText,
  Clock,
  AlertTriangle,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  User,
  DollarSign,
  Layers,
  Receipt,
  ArrowRight,
  Filter,
  RefreshCw,
  Banknote,
  Printer
} from 'lucide-react';
import { Card } from '../../../components/ui/Card';
import { MobileSearchBar } from '../../../components/mobile/MobileSearchBar';
import { MobileFilterSheet, MobileFilterTrigger } from '../../../components/mobile/MobileFilterSheet';
import { MobileEmptyState } from '../../../components/mobile/MobileEmptyState';
import { Button } from '../../../components/ui/Button';
import { CedulaLookupButton } from '../../../components/ui/CedulaLookupButton';
import { isConsultaDocType, useCedulaAutofill } from '../../../lib/cedulaLookup';
import { Badge } from '../../../components/ui/Badge';
import { OperationReceiptModal } from '../../../components/receipts/OperationReceiptModal';
import type { OperationReceiptRow } from '../../../lib/operationReceiptPrint';
import { formatUSD, formatVES, getActiveExchangeRate } from '../../../lib/currency';
import { authenticatedFetch } from '../../../lib/supabase/api';
import { createCustomerInSupabase } from '../../../lib/supabase/db';
import { CustomerAdvancesPanel } from '../components/CustomerAdvancesPanel';
import { getReportHeaderHtml, getReportFooterHtml } from '../../../lib/reportUtils';
import { getBusinessProfile } from '../../../lib/businessProfile';
import {
  buildPaymentReminderUrl,
  formatReminderTimestamp,
  formatWhatsAppPhone,
  recordPaymentReminder
} from '../../../lib/paymentReminder';
import { WhatsAppIcon } from '../../../components/ui/WhatsAppIcon';

interface ReceivableRecord {
  id: string;
  customer_id?: string;
  customer_name: string;
  customer_doc?: string;
  customer_phone?: string;
  doc_number: string;
  concept: string;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  issue_date: string;
  due_date: string;
  status: 'Pendiente' | 'Parcial' | 'Pagada' | 'Vencida';
  type?: 'CxC' | 'CxP';
  description?: string;
  ultimo_recordatorio_at?: string;
  payments_history?: { date: string; amount: number; bank_name: string; ref: string }[];
  items?: {
    id?: string;
    sku: string;
    name: string;
    quantity: number;
    unit_price_usd: number;
    total_usd: number;
    total_ves?: number;
  }[];
}

interface BankAccount {
  id: string;
  bank_name: string;
  account_number: string;
  currency: string;
  balance: number;
  status: string;
}

interface ClientGroup {
  clientName: string;
  customerDoc: string;
  orders: ReceivableRecord[];
  totalInvoiced: number;
  totalPaid: number;
  totalPending: number;
  pendingCount: number;
  paidCount: number;
  hasOverdue: boolean;
  status: 'Pagada' | 'Parcial' | 'Pendiente' | 'Vencida';
  advanceAvailable: number;
}

/**
 * Filtro principal de cartera: una sola lista decide qué cuentas se muestran.
 * «Resumen de Clientes» agrupa por cliente; el resto lista las órdenes.
 */
const ACCOUNT_FILTER_OPTIONS = [
  { value: 'resumen', label: 'Resumen de Clientes' },
  { value: 'todas', label: 'Todas' },
  { value: 'pendientes', label: 'Pendientes' },
  { value: 'pagadas', label: 'Pagadas' },
  { value: 'vencidas', label: 'Vencidas' }
] as const;

type AccountFilterValue = (typeof ACCOUNT_FILTER_OPTIONS)[number]['value'];

/** Traduce la opción elegida al estado interno de vista y de estado de cuenta. */
function resolveAccountFilter(value: AccountFilterValue): { viewMode: 'grouped' | 'flat'; status: string } {
  if (value === 'resumen') return { viewMode: 'grouped', status: 'Todos' };
  if (value === 'todas') return { viewMode: 'flat', status: 'Todos' };
  if (value === 'pendientes') return { viewMode: 'flat', status: 'Pendientes' };
  if (value === 'pagadas') return { viewMode: 'flat', status: 'Pagadas' };
  return { viewMode: 'flat', status: 'Vencida' };
}

interface AdvanceBalances {
  byId: Record<string, number>;
  byName: Record<string, number>;
  total: number;
}

/** Anticipo disponible de un cliente, para cobrar una CxC sin nuevo ingreso bancario. */
interface CustomerAdvanceOption {
  id: string;
  advance_number: string;
  customer_id: string;
  customer_name: string;
  balance_usd: number;
  exchange_rate: number;
  status: string;
  currency: string;
}

const normalizeCustomerName = (value: string) =>
  (value || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Escapa texto del usuario antes de inyectarlo en documentos de impresión. */
const escapePrintHtml = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function Accounts() {
  const [accounts, setAccounts] = useState<ReceivableRecord[]>([]);
  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [selectedClientFilter, setSelectedClientFilter] = useState('Todos');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState('Todos');
  const [selectedAccount, setSelectedAccount] = useState<ReceivableRecord | null>(null);
  const [receiptVoucher, setReceiptVoucher] = useState<OperationReceiptRow | null>(null);
  const [receiptWarning, setReceiptWarning] = useState<string | null>(null);
  // Sección activa: cartera por cobrar o anticipos de clientes.
  const location = useLocation();
  const [activeSection, setActiveSection] = useState<'cobrar' | 'anticipos'>(() =>
    location.pathname.includes('anticipos') ? 'anticipos' : 'cobrar'
  );
  useEffect(() => {
    setActiveSection(location.pathname.includes('anticipos') ? 'anticipos' : 'cobrar');
  }, [location.pathname]);
  const [advanceBalances, setAdvanceBalances] = useState<AdvanceBalances>({ byId: {}, byName: {}, total: 0 });
  const [customerAdvanceOptions, setCustomerAdvanceOptions] = useState<CustomerAdvanceOption[]>([]);

  // Grouped vs Flat view toggle
  const [viewMode, setViewMode] = useState<'grouped' | 'flat'>('grouped');
  const [expandedClients, setExpandedClients] = useState<Set<string>>(new Set());

  // Opción activa del filtro principal (derivada de la vista y del estado elegido).
  const activeAccountFilter: AccountFilterValue =
    selectedStatusFilter === 'Pendientes'
      ? 'pendientes'
      : selectedStatusFilter === 'Pagadas'
        ? 'pagadas'
        : selectedStatusFilter === 'Vencida'
          ? 'vencidas'
          : viewMode === 'grouped'
            ? 'resumen'
            : 'todas';

  const applyAccountFilter = (value: AccountFilterValue) => {
    const next = resolveAccountFilter(value);
    setViewMode(next.viewMode);
    setSelectedStatusFilter(next.status);
  };

  // Toast
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'info' } | null>(null);
  const showToast = (message: string, type: 'success' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  // Consulta de cédula: coloca nombres, RIF y ubicación en los campos (editables).
  const applyNewCustomerCedula = useCedulaAutofill((m) => showToast(m, 'info'));

  const activeRate = getActiveExchangeRate();

  // Modals
  const [isManualModalOpen, setIsManualModalOpen] = useState(false);
  const [isPayModalOpen, setIsPayModalOpen] = useState(false);
  const [isExportDropdownOpen, setIsExportDropdownOpen] = useState(false);

  // Manual Account Form State
  const [manualEntity, setManualEntity] = useState('');
  const [manualCustomerId, setManualCustomerId] = useState<string | null>(null);
  const [manualDocNumber, setManualDocNumber] = useState('');
  const [manualTotal, setManualTotal] = useState('');
  const [manualDueDate, setManualDueDate] = useState('');

  // Catálogo de clientes y buscador predictivo del modal manual
  interface ManualCustomerOption { id?: string; name: string; doc_number?: string; phone?: string; email?: string; address?: string }
  const [manualCustomers, setManualCustomers] = useState<ManualCustomerOption[]>([]);
  const [isManualCustomerDropdownOpen, setIsManualCustomerDropdownOpen] = useState(false);

  // Modal de nuevo cliente desde el flujo de CxC
  const [isNewCustomerModalOpen, setIsNewCustomerModalOpen] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerDocType, setNewCustomerDocType] = useState('Natural (V / E)');
  const [newCustomerDocNumber, setNewCustomerDocNumber] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCustomerEmail, setNewCustomerEmail] = useState('');
  const [newCustomerCreditLimit, setNewCustomerCreditLimit] = useState('0');
  const [newCustomerAddress, setNewCustomerAddress] = useState('');
  const [isSavingCustomer, setIsSavingCustomer] = useState(false);

  // Payment Modal State
  const [payAmount, setPayAmount] = useState('');
  const [payBankId, setPayBankId] = useState('');
  const [payReference, setPayReference] = useState('');
  const [paySource, setPaySource] = useState<'bank' | 'advance'>('bank');
  const [payAdvanceId, setPayAdvanceId] = useState('');
  const [isSubmittingPayment, setIsSubmittingPayment] = useState(false);

  // Helper to extract clean order identifier
  const getOrderBadgeText = (doc: string, concept: string) => {
    const raw = `${doc} ${concept}`;
    const match = raw.match(/orden\s*#?\s*(\d+)/i) || doc.match(/(\d+)/);
    if (match && match[1]) {
      return `Orden #${parseInt(match[1], 10)}`;
    }
    if (doc.startsWith('ORD-')) {
      const num = doc.replace('ORD-', '').replace(/^0+/, '');
      return `Orden #${num || '1'}`;
    }
    return doc || 'Doc';
  };

  // Load Data
  const loadData = async () => {
    setIsLoading(true);
    try {
      // 1. Fetch bank accounts
      const bankRes = await authenticatedFetch('/api/bank-accounts');
      if (bankRes.ok) {
        const json = await bankRes.json();
        if (json.success) setBankAccounts(json.data || []);
      }

      // 1.1 Clientes registrados (catálogo para el modal de cuenta pendiente)
      try {
        const custRes = await authenticatedFetch('/api/customers');
        if (custRes.ok) {
          const custJson = await custRes.json();
          if (custJson.success && Array.isArray(custJson.data)) {
            setManualCustomers(custJson.data.map((c: any) => ({
              id: c.id,
              name: c.name || c.customer_name || '',
              doc_number: c.doc_number || c.rif || '',
              phone: c.phone || '',
              email: c.email || '',
              address: c.address || ''
            })).filter((c: ManualCustomerOption) => c.name));
          }
        }
      } catch {
        // Catálogo opcional: el modal sigue funcionando con escritura manual
      }

      // 2. Fetch accounts receivable via proxy
      const res = await authenticatedFetch('/api/accounts-receivable');
      let data: any[] = [];
      if (res.ok) {
        const json = await res.json();
        if (json.success) data = json.data || [];
      }

      const mapped: ReceivableRecord[] = (data || []).map((item: any) => {
        const total = Number(item.total_usd ?? item.total_amount ?? 0);
        const history = (item.receivable_payments || []).map((p: any) => ({
          date: p.payment_date ? p.payment_date.slice(0, 10) : '',
          amount: Number(p.amount_usd) || 0,
          bank_name: p.payment_method || '',
          ref: p.reference || ''
        }));
        const paidFromHistory = history.reduce((sum: number, h: any) => sum + h.amount, 0);
        const balance = item.balance_usd != null && Number.isFinite(Number(item.balance_usd))
          ? Number(item.balance_usd)
          : Math.max(0, total - paidFromHistory);
        const paid = Math.max(0, Math.round((total - balance) * 100) / 100);

        if (history.length === 0 && paid > 0.01) {
          history.push({
            date: item.updated_at ? item.updated_at.slice(0, 10) : (item.created_at ? item.created_at.slice(0, 10) : ''),
            amount: paid,
            bank_name: 'Abono registrado',
            ref: 'ABONO'
          });
        }

        const isOverdue = item.due_date && new Date(item.due_date) < new Date();
        const st = balance <= 0 || item.status === 'PAGADO' || item.status === 'Pagada'
          ? 'Pagada'
          : isOverdue
          ? 'Vencida'
          : balance < total && balance > 0
          ? 'Parcial'
          : 'Pendiente';

        const rawCustName = item.customers?.name || item.customer_name || 'Cliente sin nombre';
        const formattedName = rawCustName
          .split(' ')
          .filter(Boolean)
          .map((w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
          .join(' ');

        // Mapear los artículos reales de la orden provenientes de sale_items en Supabase
        const saleItems = (item.sales?.sale_items || []).map((si: any) => ({
          id: si.id,
          sku: si.sku || 'PROD',
          name: si.name || 'Artículo',
          quantity: Number(si.quantity) || 1,
          unit_price_usd: Number(si.unit_price_usd) || 0,
          total_usd: Number(si.total_usd) || 0,
          total_ves: Number(si.total_ves) || 0
        }));

        return {
          id: item.id,
          customer_id: item.customer_id || item.customers?.id || undefined,
          customer_name: formattedName,
          customer_doc: item.customer_doc || item.customers?.doc_number || item.customers?.document_number || '',
          customer_phone: item.customer_phone || item.customers?.phone || '',
          doc_number: item.doc_number || '',
          concept: item.concept || 'Cuenta por cobrar',
          total_amount: total,
          paid_amount: paid,
          remaining_amount: balance,
          issue_date: item.created_at ? item.created_at.slice(0, 10) : '',
          due_date: item.due_date || '',
          status: st,
          type: 'CxC',
          description: item.description || '',
          ultimo_recordatorio_at: item.ultimo_recordatorio_at || '',
          payments_history: history,
          items: saleItems
        };
      });

      // 3. Anticipos disponibles por cliente (saldo a favor, fuera de la cartera)
      try {
        const advRes = await authenticatedFetch('/api/customer-advances');
        if (advRes.ok) {
          const advJson = await advRes.json();
          if (advJson.success && Array.isArray(advJson.data)) {
            const byId: Record<string, number> = {};
            const byName: Record<string, number> = {};
            let total = 0;
            const options: CustomerAdvanceOption[] = [];
            for (const row of advJson.data) {
              const balance = Number(row.balance_usd) || 0;
              if (row.status === 'ANULADO' || balance <= 0.005) continue;
              if (row.id) {
                options.push({
                  id: row.id,
                  advance_number: row.advance_number || 'Anticipo',
                  customer_id: row.customer_id || '',
                  customer_name: row.customers?.name || row.customer_name || 'Cliente',
                  balance_usd: Math.round(balance * 100) / 100,
                  exchange_rate: Number(row.exchange_rate) || 0,
                  status: row.status || 'DISPONIBLE',
                  currency: row.currency || 'USD'
                });
              }
              if (row.customer_id) {
                byId[row.customer_id] = Math.round(((byId[row.customer_id] || 0) + balance) * 100) / 100;
              }
              const nameKey = normalizeCustomerName(row.customer_name || row.customers?.name || '');
              if (nameKey) {
                byName[nameKey] = Math.round(((byName[nameKey] || 0) + balance) * 100) / 100;
              }
              total = Math.round((total + balance) * 100) / 100;
            }
            setAdvanceBalances({ byId, byName, total });
            setCustomerAdvanceOptions(options);
          }
        }
      } catch {
        // El módulo de anticipos es opcional mientras no se aplique la migración 0033.
      }

      setAccounts(mapped);

      // Los clientes inician contraídos por defecto; solo se despliegan al hacer clic en la flecha
      setExpandedClients(new Set());

      setSelectedAccount(prev => {
        if (!prev) {
          return mapped[0] || null;
        }
        const found = mapped.find(m => m.id === prev.id || (m.doc_number && m.doc_number === prev.doc_number));
        return found || mapped[0] || null;
      });
    } catch {
      showToast('Error cargando cuentas por cobrar.', 'info');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  // KPIs Calculations
  const totalCartera = accounts.reduce((acc, r) => acc + r.total_amount, 0);
  const totalPendiente = accounts.reduce((acc, r) => acc + r.remaining_amount, 0);
  const now = new Date();
  const totalVencido = accounts
    .filter(r => r.status !== 'Pagada' && r.due_date && new Date(r.due_date) < now)
    .reduce((acc, r) => acc + r.remaining_amount, 0);
  const uniqueClients = new Set(accounts.filter(r => r.remaining_amount > 0).map(r => r.customer_name)).size;

  // Filtered Accounts
  const filteredAccounts = useMemo(() => {
    return accounts.filter(acc => {
      const q = searchTerm.toLowerCase();
      const matchesSearch =
        acc.customer_name.toLowerCase().includes(q) ||
        acc.doc_number.toLowerCase().includes(q) ||
        acc.concept.toLowerCase().includes(q);

      const matchesClient = selectedClientFilter === 'Todos' || acc.customer_name === selectedClientFilter;
      // Filtro simplificado: Pendientes (incluye abonos parciales), Pagadas y Vencido.
      const matchesStatus =
        selectedStatusFilter === 'Todos' ||
        (selectedStatusFilter === 'Pendientes' && (acc.status === 'Pendiente' || acc.status === 'Parcial')) ||
        (selectedStatusFilter === 'Pagadas' && acc.status === 'Pagada') ||
        (selectedStatusFilter === 'Vencido' && acc.status === 'Vencida');

      return matchesSearch && matchesClient && matchesStatus;
    });
  }, [accounts, searchTerm, selectedClientFilter, selectedStatusFilter]);

  // Grouped by Client
  const groupedClients = useMemo(() => {
    const map = new Map<string, ReceivableRecord[]>();

    for (const acc of filteredAccounts) {
      const name = acc.customer_name?.trim() || 'Cliente sin nombre';
      if (!map.has(name)) {
        map.set(name, []);
      }
      map.get(name)!.push(acc);
    }

    const result: ClientGroup[] = [];
    const nowDate = new Date();

    map.forEach((orders, clientName) => {
      const totalInvoiced = orders.reduce((sum, o) => sum + o.total_amount, 0);
      const totalPaid = orders.reduce((sum, o) => sum + o.paid_amount, 0);
      const totalPending = orders.reduce((sum, o) => sum + o.remaining_amount, 0);
      const pendingCount = orders.filter(o => o.remaining_amount > 0.01).length;
      const paidCount = orders.filter(o => o.remaining_amount <= 0.01).length;
      const hasOverdue = orders.some(o => o.status !== 'Pagada' && o.due_date && new Date(o.due_date) < nowDate);
      const customerDoc = orders[0]?.customer_doc || '';
      const advanceAvailable =
        (orders[0]?.customer_id ? advanceBalances.byId[orders[0].customer_id] : 0) ||
        advanceBalances.byName[normalizeCustomerName(clientName)] ||
        0;

      let status: 'Pagada' | 'Parcial' | 'Pendiente' | 'Vencida' = 'Pendiente';
      if (totalPending <= 0.01) {
        status = 'Pagada';
      } else if (hasOverdue) {
        status = 'Vencida';
      } else if (totalPaid > 0.01) {
        status = 'Parcial';
      } else {
        status = 'Pendiente';
      }

      result.push({
        clientName,
        customerDoc,
        orders,
        totalInvoiced: Math.round(totalInvoiced * 100) / 100,
        totalPaid: Math.round(totalPaid * 100) / 100,
        totalPending: Math.round(totalPending * 100) / 100,
        pendingCount,
        paidCount,
        hasOverdue,
        status,
        advanceAvailable
      });
    });

    // Ordenar: Clientes con saldo pendiente primero, luego por nombre
    return result.sort((a, b) => {
      if (a.totalPending > 0.01 && b.totalPending <= 0.01) return -1;
      if (a.totalPending <= 0.01 && b.totalPending > 0.01) return 1;
      return a.clientName.localeCompare(b.clientName);
    });
  }, [filteredAccounts, advanceBalances]);

  // Toggle client accordion
  const toggleClientAccordion = (clientName: string) => {
    setExpandedClients(prev => {
      const next = new Set(prev);
      if (next.has(clientName)) {
        next.delete(clientName);
      } else {
        next.add(clientName);
      }
      return next;
    });
  };

  const expandAll = () => {
    setExpandedClients(new Set(groupedClients.map(g => g.clientName)));
  };

  const collapseAll = () => {
    setExpandedClients(new Set());
  };

  // Abrir el formulario de nuevo cliente desde el modal de cuenta pendiente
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

  // Registrar nuevo cliente e incorporarlo al buscador de "Cliente registrado"
  const handleSaveNewCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCustomerName.trim() || !newCustomerDocNumber.trim()) {
      showToast('Por favor ingresa el nombre y la cédula o RIF del cliente.', 'info');
      return;
    }

    setIsSavingCustomer(true);
    try {
      const nextNum = manualCustomers.length + 1;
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
        const option: ManualCustomerOption = {
          id: created.id,
          name: created.name,
          doc_number: created.doc_number,
          phone: created.phone,
          email: created.email,
          address: created.address
        };
        setManualCustomers((prev) => [option, ...prev.filter(c => c.id !== option.id)]);
        setManualEntity(option.name);
        setManualCustomerId(option.id || null);
        showToast(`Cliente ${option.name} registrado e incorporado a la cuenta.`);
        setIsNewCustomerModalOpen(false);
      } else {
        showToast('No se pudo registrar el cliente. Intenta nuevamente.', 'info');
      }
    } catch (err: any) {
      showToast(err?.message || 'Error de conexión al registrar el cliente.', 'info');
    } finally {
      setIsSavingCustomer(false);
    }
  };

  // Handle Save Manual Account
  const handleSaveManualAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    const total = Number(manualTotal);
    if (!manualEntity.trim() || !manualDocNumber.trim() || !Number.isFinite(total) || total <= 0) {
      showToast('Selecciona un cliente registrado, indica el documento y un monto mayor a cero.', 'info');
      return;
    }

    try {
      const dueDate = manualDueDate || new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10);
      const res = await authenticatedFetch('/api/accounts-receivable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: manualCustomerId || undefined,
          customer_name: manualEntity.trim(),
          doc_number: manualDocNumber.trim(),
          total_usd: total,
          balance_usd: total,
          status: 'PENDIENTE',
          due_date: dueDate,
          concept: 'Cuenta manual / Orden a crédito'
        })
      });

      if (!res.ok) throw new Error('Error al guardar la cuenta en servidor.');
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Error al guardar la cuenta.');

      showToast('Cuenta por cobrar registrada exitosamente.');
      setIsManualModalOpen(false);
      setManualEntity('');
      setManualCustomerId(null);
      setManualDocNumber('');
      setManualTotal('');
      setManualDueDate('');
      await loadData();
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : 'Error al guardar la cuenta.',
        'info'
      );
    }
  };

  // Handle Register Payment (Linked to Bank Accounts)
  /** Anticipos disponibles del mismo cliente que la orden (por id o por nombre). */
  const advancesForAccount = (account: ReceivableRecord | null): CustomerAdvanceOption[] => {
    if (!account) return [];
    const nameKey = normalizeCustomerName(account.customer_name);
    return customerAdvanceOptions.filter((adv) => {
      if (account.customer_id && adv.customer_id) return adv.customer_id === account.customer_id;
      return normalizeCustomerName(adv.customer_name) === nameKey;
    });
  };

  const selectedAccountAdvances = advancesForAccount(selectedAccount);

  const openPayModal = (account: ReceivableRecord, amount?: number) => {
    setSelectedAccount(account);
    setPayAmount(amount != null ? String(amount) : '');
    setPayBankId('');
    setPayReference('');
    setPaySource('bank');
    setPayAdvanceId('');
    setIsPayModalOpen(true);
  };

  const handleSendReminder = async (account: ReceivableRecord) => {
    if (!account) return;
    const phone = formatWhatsAppPhone(account.customer_phone || '');
    if (!phone) {
      window.alert(
        'Este cliente no tiene un teléfono registrado. Agrega un teléfono a su ficha antes de enviar el recordatorio.'
      );
      return;
    }
    const business = getBusinessProfile();
    const url = buildPaymentReminderUrl({
      phone,
      customerName: account.customer_name,
      businessName: business.businessName,
      docNumber: account.doc_number,
      amountUsd: account.remaining_amount,
      rate: activeRate,
      now: new Date()
    });
    if (!url) return;
    window.open(url, '_blank', 'noopener,noreferrer');

    const result = await recordPaymentReminder(account.id);
    if (result.saved) {
      const savedAt = result.timestamp;
      const applySaved = (item: ReceivableRecord): ReceivableRecord =>
        item.id === account.id ? { ...item, ultimo_recordatorio_at: savedAt } : item;
      setAccounts((prev) => prev.map(applySaved));
      setSelectedAccount((prev) => (prev ? applySaved(prev) : prev));
      showToast('Recordatorio enviado por WhatsApp.');
    } else {
      showToast('Recordatorio abierto en WhatsApp.');
    }
  };

  const handleProcessPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAccount) return;
    const amt = parseFloat(payAmount);
    if (isNaN(amt) || amt <= 0) {
      showToast('Ingrese un monto de pago válido.', 'info');
      return;
    }
    if (amt > selectedAccount.remaining_amount + 0.01) {
      showToast('El monto no puede superar el saldo pendiente.', 'info');
      return;
    }

    // Fuente del cobro: banco (ingreso nuevo) o anticipo del mismo cliente.
    const usingAdvance = paySource === 'advance' && selectedAccountAdvances.length > 0;
    const chosenAdvance = usingAdvance
      ? selectedAccountAdvances.find((a) => a.id === payAdvanceId)
      : undefined;
    if (usingAdvance) {
      if (!chosenAdvance) {
        showToast('Seleccione el anticipo a aplicar.', 'info');
        return;
      }
      if (amt > chosenAdvance.balance_usd + 0.01) {
        showToast('El monto supera el saldo disponible del anticipo.', 'info');
        return;
      }
    } else if (!payBankId) {
      showToast('Seleccione una cuenta bancaria receptora.', 'info');
      return;
    }

    setIsSubmittingPayment(true);
    try {
      // Cobro con anticipo: cruza el saldo a favor contra la CxC, sin banco.
      if (usingAdvance && chosenAdvance) {
        const applyRes = await authenticatedFetch(`/api/customer-advances/${chosenAdvance.id}/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            receivable_id: selectedAccount.id,
            amount_usd: amt,
            reference: payReference.trim() || undefined,
            notes: 'Cobro de CxC desde registro de cobro'
          })
        });
        const applyJson = await applyRes.json().catch(() => null);
        if (!applyRes.ok || !applyJson?.success) {
          showToast(applyJson?.error || 'No se pudo aplicar el anticipo.', 'info');
          return;
        }
        if (applyJson?.receipt) {
          setReceiptVoucher(applyJson.receipt as OperationReceiptRow);
          setReceiptWarning(null);
        } else if (applyJson?.receiptWarning) {
          setReceiptWarning(String(applyJson.receiptWarning));
        }

        const newPaid = Math.round((selectedAccount.paid_amount + amt) * 100) / 100;
        const newRemaining = Math.max(0, Math.round((selectedAccount.total_amount - newPaid) * 100) / 100);
        setSelectedAccount({
          ...selectedAccount,
          paid_amount: newPaid,
          remaining_amount: newRemaining,
          status: newRemaining <= 0.01 ? 'Pagada' : 'Parcial',
          payments_history: [
            {
              date: new Date().toISOString().slice(0, 10),
              amount: amt,
              bank_name: `Anticipo ${chosenAdvance.advance_number}`,
              ref: payReference.trim() || chosenAdvance.advance_number
            },
            ...(selectedAccount.payments_history || [])
          ]
        });

        showToast(`Cobro de $${amt.toFixed(2)} aplicado al anticipo ${chosenAdvance.advance_number}.`);
        setIsPayModalOpen(false);
        setPayAmount('');
        setPayReference('');
        setPayAdvanceId('');
        setPaySource('bank');
        await loadData();
        return;
      }

      const targetBank = bankAccounts.find(b => b.id === payBankId);
      const bankName = targetBank ? `${targetBank.bank_name} (${targetBank.currency})` : 'Banco del Sistema';

      // 1. Post bank movement deposit to update bank account balance in real time
      const movementPayload = {
        bank_account_id: payBankId,
        type: 'ENTRADA',
        concept: `Cobro de CxC - ${selectedAccount.customer_name} (${selectedAccount.doc_number})`,
        reference: payReference.trim() || 'COBRO-CXT',
        user_name: 'Gerente / Cobranzas',
        rate: activeRate,
        commission: 0,
        amount: targetBank?.currency === 'VES' ? amt * activeRate : amt
      };

      try {
        const movRes = await authenticatedFetch('/api/bank-movements', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(movementPayload)
        });
        const movJson = await movRes.json().catch(() => null);
        if (movRes.ok && movJson?.success) {
          if (typeof movJson.new_balance === 'number') {
            setBankAccounts(prev => prev.map(b => b.id === payBankId ? { ...b, balance: movJson.new_balance } : b));
          }
        } else {
          console.warn('Aviso: el movimiento bancario del cobro no fue registrado.', movJson?.error);
        }
        // Nada en localStorage: los movimientos se leen de Supabase.
        window.dispatchEvent(new CustomEvent('frenyer:bank-updated'));
      } catch (movErr) {
        console.warn('Aviso registrando movimiento bancario:', movErr);
      }

      // 2. Post payment via backend proxy endpoint
      const payPayload = {
        amount_usd: amt,
        amount_ves: targetBank?.currency === 'VES' ? amt * activeRate : amt,
        exchange_rate: activeRate,
        bank_account_id: payBankId,
        payment_method: bankName,
        reference: payReference.trim() || 'COBRO-CXT'
      };

      let paymentSaved = false;
      try {
        const payRes = await authenticatedFetch(`/api/accounts-receivable/${selectedAccount.id}/payments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payPayload)
        });
        const payJson = await payRes.json().catch(() => null);
        paymentSaved = Boolean(payRes.ok && payJson?.success);
        if (!paymentSaved) {
          showToast(payJson?.error || 'No se pudo registrar el pago en el sistema.', 'info');
          return;
        }
        if (payJson?.receipt) {
          setReceiptVoucher(payJson.receipt as OperationReceiptRow);
          setReceiptWarning(null);
        } else if (payJson?.receiptWarning) {
          setReceiptWarning(String(payJson.receiptWarning));
        }
      } catch (payApiErr) {
        console.warn('Aviso registrando pago en proxy de servidor:', payApiErr);
        showToast('No se pudo registrar el pago. Verifica tu conexión.', 'info');
        return;
      }

      // 3. Update local selectedAccount state immediately
      const newPaid = Math.round((selectedAccount.paid_amount + amt) * 100) / 100;
      const newRemaining = Math.max(0, Math.round((selectedAccount.total_amount - newPaid) * 100) / 100);
      const newStatus = newRemaining <= 0.01 ? 'Pagada' : 'Parcial';
      const newPaymentItem = {
        date: new Date().toISOString().slice(0, 10),
        amount: amt,
        bank_name: bankName,
        ref: payReference.trim() || 'COBRO-CXT'
      };

      const updatedHistory = [newPaymentItem, ...(selectedAccount.payments_history || [])];
      setSelectedAccount({
        ...selectedAccount,
        paid_amount: newPaid,
        remaining_amount: newRemaining,
        status: newStatus,
        payments_history: updatedHistory
      });

      showToast(`Pago de $${amt.toFixed(2)} registrado e ingresado a ${bankName}.`);
      setIsPayModalOpen(false);
      setPayAmount('');
      setPayReference('');
      setPayBankId('');
      await loadData();
    } catch (err) {
      console.error(err);
      showToast('Error procesando el pago.', 'info');
    } finally {
      setIsSubmittingPayment(false);
    }
  };

  const handleExportXLS = () => {
    setIsExportDropdownOpen(false);
    if (filteredAccounts.length === 0) {
      showToast('No hay cuentas para exportar.', 'info');
      return;
    }
    const business = getBusinessProfile();
    const htmlTable = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="UTF-8">
        <style>
          body { font-family: Arial, sans-serif; }
          .header-banner { background-color: #4b5563; color: #ffffff; padding: 14px; margin-bottom: 15px; }
          table { border-collapse: collapse; width: 100%; font-family: Arial, sans-serif; }
          th { background-color: #4b5563; color: #ffffff; font-weight: bold; border: 1px solid #d1d5db; padding: 10px; text-align: left; }
          td { color: #000000; border: 1px solid #d1d5db; padding: 8px 10px; text-align: left; }
        </style>
      </head>
      <body>
        ${getReportHeaderHtml('Reporte de Cuentas por Cobrar')}
        <table>
          <thead>
            <tr>
              <th>Cliente</th>
              <th>Orden / Doc</th>
              <th>Concepto</th>
              <th>Total ($)</th>
              <th>Pagado ($)</th>
              <th>Saldo Pendiente ($)</th>
              <th>Fecha Emisión</th>
              <th>Fecha Vencimiento</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            ${filteredAccounts.map(acc => `
              <tr>
                <td>${escapePrintHtml(acc.customer_name)}</td>
                <td>${escapePrintHtml(acc.doc_number)}</td>
                <td>${escapePrintHtml(acc.concept)}</td>
                <td>$${acc.total_amount.toFixed(2)}</td>
                <td>$${acc.paid_amount.toFixed(2)}</td>
                <td>$${acc.remaining_amount.toFixed(2)}</td>
                <td>${escapePrintHtml(acc.issue_date)}</td>
                <td>${escapePrintHtml(acc.due_date)}</td>
                <td>${escapePrintHtml(acc.status)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </body>
      </html>
    `;
    const blob = new Blob([htmlTable], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `cuentas_por_cobrar_${new Date().toISOString().slice(0, 10)}.xls`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast('Archivo Excel (.xls) generado con estilo personalizado.');
  };

  const handleExportPDF = () => {
    setIsExportDropdownOpen(false);
    if (filteredAccounts.length === 0) {
      showToast('No hay cuentas para exportar.', 'info');
      return;
    }

    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      showToast('Permite las ventanas emergentes para generar el PDF.', 'info');
      return;
    }

    const business = getBusinessProfile();
    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Reporte de Cuentas por Cobrar - ${business.businessName}</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1e293b; padding: 25px; margin: 0; background: #ffffff; }
          .header-banner { background-color: #4b5563; color: #ffffff; padding: 16px; border-radius: 6px; margin-bottom: 20px; }
          .header-banner h2 { color: #ffffff; margin: 0 0 4px; font-size: 18px; font-weight: 800; }
          .header-banner p { color: #e5e7eb; font-size: 12px; margin: 0; }
          table { width: 100%; border-collapse: collapse; margin-top: 15px; font-size: 12px; }
          th, td { border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; }
          th { background: #4b5563; color: #ffffff; font-weight: bold; }
          tr:nth-child(even) { background: #f8fafc; }
          .footer { margin-top: 30px; font-size: 11px; color: #94a3b8; text-align: right; }
          @media print {
            body { -webkit-print-color-adjust: exact; print-color-adjust: exact; padding: 0; }
          }
        </style>
      </head>
      <body>
        ${getReportHeaderHtml('Reporte de Cuentas por Cobrar', `Generado el: ${new Date().toLocaleString()} | Total de clientes: ${groupedClients.length} | Órdenes: ${filteredAccounts.length}`)}
        <table>
          <thead>
            <tr>
              <th>Cliente</th>
              <th>Orden / Doc</th>
              <th>Concepto</th>
              <th>Total ($)</th>
              <th>Pagado ($)</th>
              <th>Saldo ($)</th>
              <th>Vencimiento</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            ${filteredAccounts.map(acc => `
              <tr>
                <td><strong>${escapePrintHtml(acc.customer_name)}</strong></td>
                <td>${escapePrintHtml(acc.doc_number)}</td>
                <td>${escapePrintHtml(acc.concept)}</td>
                <td>$${acc.total_amount.toFixed(2)}</td>
                <td>$${acc.paid_amount.toFixed(2)}</td>
                <td>$${acc.remaining_amount.toFixed(2)}</td>
                <td>${escapePrintHtml(acc.due_date || 'N/A')}</td>
                <td>${escapePrintHtml(acc.status)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        ${getReportFooterHtml()}
        <script>
          window.onload = function() {
            window.print();
          }
        </script>
      </body>
      </html>
    `;

    printWindow.document.write(htmlContent);
    printWindow.document.close();
    showToast('Reporte PDF listo para impresión / descarga.');
  };

  const uniqueClientNames = Array.from(new Set(accounts.map(a => a.customer_name)));

  /** Imprime el estado de cuenta de UNA orden: datos, artículos e historial de pagos. */
  const handlePrintOrderHistory = (account: ReceivableRecord) => {
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      showToast('Permite las ventanas emergentes para imprimir el historial.', 'info');
      return;
    }

    const history = account.payments_history || [];
    const items = account.items || [];
    const historyRows = history.length === 0
      ? '<tr><td colspan="5" style="text-align:center; color:#64748b;">No se han registrado pagos para esta orden.</td></tr>'
      : history.map((pay, idx) => `
          <tr>
            <td>${idx + 1}</td>
            <td>${escapePrintHtml(pay.date)}</td>
            <td>${escapePrintHtml(pay.bank_name || 'Caja / Banco receptor')}</td>
            <td>${escapePrintHtml(pay.ref || 'S/R')}</td>
            <td style="text-align:right;">$${(Number(pay.amount) || 0).toFixed(2)}</td>
          </tr>`).join('');
    const itemRows = items.map((it) => `
      <tr>
        <td>${escapePrintHtml(it.sku)}</td>
        <td>${escapePrintHtml(it.name)}</td>
        <td style="text-align:center;">${it.quantity}</td>
        <td style="text-align:right;">$${(Number(it.unit_price_usd) || 0).toFixed(2)}</td>
        <td style="text-align:right;">$${(Number(it.total_usd) || 0).toFixed(2)}</td>
      </tr>`).join('');
    const totalAbonado = history.reduce((sum, pay) => sum + (Number(pay.amount) || 0), 0);

    const htmlContent = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>Historial de la orden ${escapePrintHtml(account.doc_number)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1e293b; padding: 25px; margin: 0; background: #fff; }
    h4 { margin: 18px 0 8px; font-size: 13px; text-transform: uppercase; letter-spacing: .04em; color: #334155; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12px; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 10px; text-align: left; }
    th { background: #4b5563; color: #fff; font-weight: 700; }
    tr:nth-child(even) td { background: #f8fafc; }
    .summary { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 18px; font-size: 12px; margin-top: 10px; }
    .summary div { display: flex; justify-content: space-between; gap: 10px; border-bottom: 1px dashed #e2e8f0; padding: 3px 0; }
    .summary b { color: #0f172a; text-align: right; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; background: #eef2ff; color: #3730a3; font-size: 10.5px; font-weight: 700; }
    @media print { body { padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
  </style>
</head>
<body>
  ${getReportHeaderHtml('Estado de cuenta de la orden', `${getOrderBadgeText(account.doc_number, account.concept)} · Doc ${account.doc_number}`)}
  <div class="summary">
    <div><span>Cliente</span><b>${escapePrintHtml(account.customer_name)}</b></div>
    <div><span>RIF / C.I.</span><b>${escapePrintHtml(account.customer_doc || 'N/A')}</b></div>
    <div><span>Concepto</span><b>${escapePrintHtml(account.concept)}</b></div>
    <div><span>Estado</span><b><span class="badge">${escapePrintHtml(account.status)}</span></b></div>
    <div><span>Emisión</span><b>${escapePrintHtml(account.issue_date || 'N/A')}</b></div>
    <div><span>Vencimiento</span><b>${escapePrintHtml(account.due_date || 'N/A')}</b></div>
    <div><span>Total de la orden</span><b>$${account.total_amount.toFixed(2)}</b></div>
    <div><span>Abonado</span><b>$${account.paid_amount.toFixed(2)}</b></div>
    <div><span>Saldo pendiente</span><b>$${account.remaining_amount.toFixed(2)}</b></div>
    <div><span>Equivalente Bs.</span><b>${formatVES(account.remaining_amount * activeRate)}</b></div>
  </div>
  ${items.length > 0 ? `
    <h4>Artículos facturados (${items.length})</h4>
    <table>
      <thead><tr><th>SKU</th><th>Artículo</th><th style="text-align:center;">Cant.</th><th style="text-align:right;">Precio</th><th style="text-align:right;">Total</th></tr></thead>
      <tbody>${itemRows}</tbody>
    </table>` : ''}
  <h4>Historial de pagos (${history.length})</h4>
  <table>
    <thead><tr><th>#</th><th>Fecha</th><th>Banco / Método</th><th>Referencia</th><th style="text-align:right;">Monto</th></tr></thead>
    <tbody>${historyRows}</tbody>
    <tfoot>
      <tr>
        <td colspan="4" style="text-align:right; font-weight:700;">Total abonado</td>
        <td style="text-align:right; font-weight:700;">$${totalAbonado.toFixed(2)}</td>
      </tr>
    </tfoot>
  </table>
  ${getReportFooterHtml(`Generado el ${new Date().toLocaleString('es-VE')}`)}
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;

    printWindow.document.write(htmlContent);
    printWindow.document.close();
    showToast('Historial de la orden listo para imprimir.');
  };

  return (
    <div className="content m-root fin-cxc-root" style={{ paddingBottom: 50 }}>
      {/* Toast */}
      {toast && (
        <div
          style={{
            position: 'fixed',
            top: 20,
            right: 20,
            background: toast.type === 'success' ? '#2D2E32' : '#0284c7',
            color: '#fff',
            padding: '10px 18px',
            borderRadius: 10,
            boxShadow: '0 10px 25px rgba(0,0,0,0.2)',
            zIndex: 2000,
            fontSize: 13,
            fontWeight: 700
          }}
        >
          {toast.message}
        </div>
      )}

      {/* Page Header */}
      <div
        className="page-head"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 20,
          flexWrap: 'wrap',
          gap: 12
        }}
      >
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: '#0f172a', margin: '0 0 4px' }}>
            {activeSection === 'anticipos' ? 'Anticipos de clientes' : 'Cuentas por cobrar'}
          </h1>

        </div>
        {activeSection === 'cobrar' && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            onClick={() => {
              setManualEntity('');
              setManualCustomerId(null);
              setManualDocNumber('');
              setManualTotal('');
              setManualDueDate('');
              setIsManualModalOpen(true);
            }}
            style={{
              height: 40,
              padding: '0 16px',
              borderRadius: 10,
              background: '#2D2E32',
              color: '#fff',
              border: 'none',
              fontSize: 13,
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
              boxShadow: '0 4px 12px rgba(45, 46, 50,0.3)'
            }}
          >
            <Plus size={16} style={{ color: '#40E0D0' }} /> Cuenta manual
          </button>
          <div style={{ position: 'relative' }}>
            <button
              onClick={() => setIsExportDropdownOpen(!isExportDropdownOpen)}
              style={{
                height: 40,
                padding: '0 16px',
                borderRadius: 10,
                background: '#fff',
                color: '#475569',
                border: '1px solid var(--border)',
                fontSize: 13,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                cursor: 'pointer'
              }}
            >
              <Download size={16} /> Exportar reporte ▾
            </button>
            {isExportDropdownOpen && (
              <div
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 45,
                  background: '#fff',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  boxShadow: '0 10px 25px rgba(0,0,0,0.1)',
                  zIndex: 100,
                  width: 180,
                  overflow: 'hidden'
                }}
              >
                <button
                  onClick={handleExportPDF}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    textAlign: 'left',
                    background: 'none',
                    border: 'none',
                    fontSize: 13,
                    fontWeight: 600,
                    color: '#334155',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    borderBottom: '1px solid #f1f5f9'
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = '#f8fafc')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'none')}
                >
                  <span style={{ color: '#DC2626' }}>📄</span> Exportar PDF
                </button>
                <button
                  onClick={handleExportXLS}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    textAlign: 'left',
                    background: 'none',
                    border: 'none',
                    fontSize: 13,
                    fontWeight: 600,
                    color: '#334155',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = '#f8fafc')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = 'none')}
                >
                  <span style={{ color: '#15803D' }}>📊</span> Exportar XLS
                </button>
              </div>
            )}
          </div>
        </div>
        )}
      </div>

      {/* Contenido: solo la sección correspondiente a la ruta (sin pestañas cruzadas) */}
      {activeSection === 'anticipos' ? (
        <CustomerAdvancesPanel
          bankAccounts={bankAccounts}
          customers={manualCustomers}
          receivables={accounts}
          activeRate={activeRate}
          onChanged={loadData}
        />
      ) : (
        <>
      {/* 4 KPI Cards */}
      <div className="fin-kpi-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginBottom: 20 }}>
        <div className="card" style={{ padding: 20 }}>
          <div className="kpi-label" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>
            CARTERA TOTAL
          </div>
          <div style={{ fontSize: 18, fontWeight: 800, color: '#0f172a', marginTop: 8 }}>
            {formatVES(totalCartera * activeRate)} · {formatUSD(totalCartera, '$ ')}
          </div>
          <span className="muted small" style={{ fontSize: 11, color: '#94a3b8', display: 'block', marginTop: 4 }}>
            Facturado a crédito
          </span>
        </div>

        <div className="card" style={{ padding: 20 }}>
          <div className="kpi-label" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>
            SALDO PENDIENTE
          </div>
          <div style={{ fontSize: 18, fontWeight: 800, color: '#0f172a', marginTop: 8 }}>
            {formatVES(totalPendiente * activeRate)} · {formatUSD(totalPendiente, '$ ')}
          </div>
          <span className="muted small" style={{ fontSize: 11, color: '#94a3b8', display: 'block', marginTop: 4 }}>
            Por cobrar actualmente
          </span>
        </div>

        <div className="card" style={{ padding: 20 }}>
          <div className="kpi-label" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>
            SALDO VENCIDO
          </div>
          <div style={{ fontSize: 18, fontWeight: 800, color: '#b91c1c', marginTop: 8 }}>
            {formatVES(totalVencido * activeRate)} · {formatUSD(totalVencido, '$ ')}
          </div>
          <span className="muted small" style={{ fontSize: 11, color: '#b91c1c', display: 'block', marginTop: 4 }}>
            Requiere seguimiento
          </span>
        </div>

        <div className="card" style={{ padding: 20 }}>
          <div className="kpi-label" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>
            CLIENTES CON SALDO
          </div>
          <div style={{ fontSize: 22, fontWeight: 800, color: '#0f172a', marginTop: 8 }}>
            {uniqueClients}
          </div>
          <span className="muted small" style={{ fontSize: 11, color: '#94a3b8', display: 'block', marginTop: 4 }}>
            Con cuentas abiertas
          </span>
        </div>

        <div className="card" style={{ padding: 20 }}>
          <div className="kpi-label" style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', color: '#64748b', letterSpacing: '0.05em' }}>
            ANTICIPOS A FAVOR
          </div>
          <div style={{ fontSize: 18, fontWeight: 800, color: '#15803D', marginTop: 8 }}>
            {formatVES(advanceBalances.total * activeRate)} · {formatUSD(advanceBalances.total, '$ ')}
          </div>
          <span className="muted small" style={{ fontSize: 11, color: '#15803D', display: 'block', marginTop: 4 }}>
            Saldo de clientes, no suma a la cartera
          </span>
        </div>
      </div>

      {/* Filter and View Mode Bar */}
      <div
        className="card fin-filters"
        style={{
          padding: '16px 20px',
          marginBottom: 20,
          display: 'flex',
          gap: 16,
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap'
        }}
      >
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flex: 1, minWidth: 280, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <MobileSearchBar
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder="Buscar cliente, cédula/RIF, documento u orden..."
            />
          </div>

          <MobileFilterTrigger
            onClick={() => setIsFilterOpen(true)}
            activeCount={selectedClientFilter !== 'Todos' ? 1 : 0}
          />

          <MobileFilterSheet open={isFilterOpen} onClose={() => setIsFilterOpen(false)}>
            <select
              value={selectedClientFilter}
              onChange={(e) => setSelectedClientFilter(e.target.value)}
              className="input"
              style={{ height: 38, fontSize: 12, width: '100%', fontWeight: 600 }}
            >
              <option value="Todos">Todos los clientes</option>
              {uniqueClientNames.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </MobileFilterSheet>
        </div>

        {/* Filtro principal: decide qué cuentas se muestran */}
        <div className="ar-view-controls" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div
            className="ar-view-seg"
            role="group"
            aria-label="Filtrar cuentas por cobrar"
            style={{ display: 'inline-flex', background: '#f1f5f9', padding: 3, borderRadius: 10, border: '1px solid var(--border)', flexWrap: 'wrap' }}
          >
            {ACCOUNT_FILTER_OPTIONS.map((option) => {
              const isActive = activeAccountFilter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => applyAccountFilter(option.value)}
                  aria-pressed={isActive}
                  style={{
                    height: 32,
                    padding: '0 12px',
                    borderRadius: 8,
                    border: 'none',
                    background: isActive ? '#2D2E32' : 'transparent',
                    color: isActive ? '#fff' : '#64748b',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    whiteSpace: 'nowrap',
                    transition: 'all 0.15s ease'
                  }}
                >
                  {option.value === 'resumen' && <Layers size={14} />}
                  {option.value === 'todas' && <FileText size={14} />}
                  {option.label}
                </button>
              );
            })}
          </div>

          <select
            className="ar-view-select input"
            value={activeAccountFilter}
            onChange={(e) => applyAccountFilter(e.target.value as AccountFilterValue)}
            aria-label="Filtrar cuentas por cobrar"
            style={{ height: 36, fontSize: 12, fontWeight: 600, display: 'none' }}
          >
            {ACCOUNT_FILTER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>

          {viewMode === 'grouped' && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                onClick={expandAll}
                style={{
                  height: 34,
                  padding: '0 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: '#fff',
                  color: '#475569',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Expandir
              </button>
              <button
                onClick={collapseAll}
                style={{
                  height: 34,
                  padding: '0 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: '#fff',
                  color: '#475569',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Resumen
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Main Content Grid: Left Drill-down, Right Cancelation History */}
      <div className="ar-main-grid" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.85fr) minmax(320px, 1.15fr)', gap: 20, alignItems: 'start' }}>
        
        {/* Left Side: Summary and Drill-down */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card" style={{ padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 8 }}>
                  {viewMode === 'grouped' ? (
                    <>
                      <User size={18} style={{ color: '#2D2E32' }} />
                      Resumen detallado por cliente ({groupedClients.length} clientes · {filteredAccounts.length} órdenes)
                    </>
                  ) : (
                    <>
                      <Receipt size={18} style={{ color: '#2D2E32' }} />
                      Listado general de órdenes ({filteredAccounts.length})
                    </>
                  )}
                </h3>
                <span style={{ fontSize: 12, color: '#64748b' }}>
                  {viewMode === 'flat' ? 'Listado plano de todas las órdenes por cobrar registradas.' : ''}
                </span>
              </div>
            </div>

            {/* EMPTY STATE */}
            {filteredAccounts.length === 0 ? (
              <MobileEmptyState title="No se encontraron cuentas por cobrar con los filtros seleccionados." />
            ) : viewMode === 'grouped' ? (
              /* VIEW 1: DRILL-DOWN ACCORDION GROUPED BY CLIENT */
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {groupedClients.map((client) => {
                  const isExpanded = expandedClients.has(client.clientName);
                  const isClientSelected = selectedAccount?.customer_name === client.clientName;

                  return (
                    <div
                      key={client.clientName}
                      style={{
                        border: isClientSelected ? '1.5px solid #2D2E32' : '1px solid var(--border)',
                        borderRadius: 14,
                        background: '#fff',
                        boxShadow: isClientSelected ? '0 4px 14px rgba(45, 46, 50,0.08)' : '0 1px 3px rgba(0,0,0,0.02)',
                        overflow: 'hidden',
                        transition: 'all 0.2s ease'
                      }}
                    >
                      {/* Client Header Row */}
                      <div
                        className="fin-sup-row"
                        style={{
                          padding: '14px 18px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          background: isExpanded ? '#FFFDEB' : '#fff',
                          borderBottom: isExpanded ? '1px solid #FFFDEB' : 'none'
                        }}
                      >
                        <div
                          onClick={() => {
                            if (client.orders.length > 0) {
                              setSelectedAccount(client.orders[0]);
                            }
                          }}
                          title="Toca para ver orden en el panel lateral"
                          style={{ display: 'flex', alignItems: 'center', gap: 12, cursor: 'pointer' }}
                        >
                          {/* Client Avatar / Initial */}
                          <div
                            style={{
                              width: 38,
                              height: 38,
                              borderRadius: 10,
                              background: isExpanded ? '#2D2E32' : '#f1f5f9',
                              color: isExpanded ? '#fff' : '#475569',
                              display: 'grid',
                              placeItems: 'center',
                              fontWeight: 800,
                              fontSize: 14,
                              flexShrink: 0
                            }}
                          >
                            {client.clientName.slice(0, 2).toUpperCase()}
                          </div>

                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                                {client.clientName}
                              </span>
                              {client.customerDoc && (
                                <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#64748b' }}>
                                  ({client.customerDoc})
                                </span>
                              )}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                              <span style={{ fontSize: 12, color: '#64748b', fontWeight: 500 }}>
                                {client.orders.length} {client.orders.length === 1 ? 'orden' : 'órdenes'}
                              </span>
                              <span style={{ fontSize: 11, color: '#cbd5e1' }}>•</span>
                              {client.pendingCount > 0 ? (
                                <span style={{ fontSize: 11, color: '#b91c1c', fontWeight: 700 }}>
                                  {client.pendingCount} pendiente{client.pendingCount > 1 ? 's' : ''}
                                </span>
                              ) : (
                                <span style={{ fontSize: 11, color: '#15803D', fontWeight: 700 }}>
                                  Todas canceladas (al día)
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Financial Totals & Accordion Chevron */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontSize: 14, fontWeight: 800, color: client.totalPending > 0 ? '#0f172a' : '#15803D' }}>
                              Saldo: {formatUSD(client.totalPending, '$ ')}
                            </div>
                            <div style={{ fontSize: 11, color: '#64748b' }}>
                              {formatVES(client.totalPending * activeRate)}
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            {client.advanceAvailable > 0.005 && (
                              <span className="adv-client-chip" title="Saldo de anticipos a favor del cliente">
                                Anticipo {formatUSD(client.advanceAvailable, '$ ')}
                              </span>
                            )}
                            <Badge
                              tone={
                                client.status === 'Pagada'
                                  ? 'success'
                                  : client.status === 'Parcial'
                                  ? 'warning'
                                  : client.status === 'Vencida'
                                  ? 'danger'
                                  : 'brand'
                              }
                            >
                              {client.status}
                            </Badge>

                            {/* Botón flecha de desplegar - Despliega u oculta las órdenes */}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleClientAccordion(client.clientName);
                              }}
                              aria-label={isExpanded ? 'Contraer órdenes del cliente' : 'Desplegar órdenes del cliente'}
                              title={isExpanded ? 'Clic en la flecha para contraer' : 'Clic en la flecha para desplegar'}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 6,
                                padding: '6px 10px',
                                borderRadius: 8,
                                background: isExpanded ? '#FFFDEB' : '#f1f5f9',
                                color: isExpanded ? '#2D2E32' : '#475569',
                                border: '1px solid',
                                borderColor: isExpanded ? '#2D2E32' : '#cbd5e1',
                                cursor: 'pointer',
                                fontSize: 12,
                                fontWeight: 700,
                                transition: 'all 0.15s ease'
                              }}
                            >
                              <span style={{ fontSize: 11 }}>{isExpanded ? 'Ocultar' : 'Desplegar'}</span>
                              {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Expanded Orders of this Client */}
                      {isExpanded && (
                        <div style={{ background: '#f8fafc', padding: '12px 16px', borderTop: '1px solid #FFFDEB' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, padding: '0 4px' }}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                              Órdenes y documentos de {client.clientName}:
                            </span>
                            <span style={{ fontSize: 11, color: '#2D2E32', fontWeight: 600 }}>
                              Toca una orden para ver su historial tal cual se canceló ➔
                            </span>
                          </div>

                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {client.orders.map((order) => {
                              const isOrderSelected = selectedAccount?.id === order.id;
                              const isOverdue = order.status !== 'Pagada' && order.due_date && new Date(order.due_date) < now;
                              const badgeText = getOrderBadgeText(order.doc_number, order.concept);

                              return (
                                <div
                                  key={order.id}
                                  className="ar-order-row"
                                  onClick={() => setSelectedAccount(order)}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    padding: '12px 14px',
                                    borderRadius: 10,
                                    background: isOrderSelected ? '#FFFDEB' : '#fff',
                                    border: isOrderSelected ? '2px solid #2D2E32' : '1px solid var(--border)',
                                    cursor: 'pointer',
                                    boxShadow: isOrderSelected ? '0 4px 12px rgba(45, 46, 50,0.12)' : 'none',
                                    transition: 'all 0.15s ease'
                                  }}
                                >
                                  {/* Left: Order badge, Document and Concept */}
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                                    <div
                                      style={{
                                        padding: '5px 10px',
                                        borderRadius: 8,
                                        background: isOrderSelected ? '#2D2E32' : '#FFFDEB',
                                        color: isOrderSelected ? '#fff' : '#111827',
                                        fontWeight: 800,
                                        fontSize: 12,
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 5
                                      }}
                                    >
                                      <Receipt size={13} />
                                      {badgeText}
                                    </div>

                                    <div>
                                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                        <span style={{ fontSize: 13, fontWeight: 700, color: '#0f172a' }}>
                                          {order.concept}
                                        </span>
                                        <span style={{ fontSize: 11, fontFamily: 'monospace', color: '#64748b' }}>
                                          Doc: {order.doc_number}
                                        </span>
                                      </div>
                                      <div style={{ display: 'flex', gap: 10, fontSize: 11, color: '#64748b', marginTop: 2 }}>
                                        <span>Emisión: {order.issue_date || 'N/A'}</span>
                                        <span>•</span>
                                        <span style={{ color: isOverdue ? '#b91c1c' : '#64748b', fontWeight: isOverdue ? 700 : 400 }}>
                                          Vencimiento: {order.due_date || 'N/A'} {isOverdue ? '(Vencida)' : ''}
                                        </span>
                                      </div>
                                    </div>
                                  </div>

                                  {/* Right: Amounts, Status, and Select Button */}
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                                    <div style={{ textAlign: 'right' }}>
                                      <div style={{ fontSize: 13, fontWeight: 800, color: order.remaining_amount > 0 ? '#b91c1c' : '#15803D' }}>
                                        {order.remaining_amount > 0 ? `Resta: ${formatUSD(order.remaining_amount, '$ ')}` : 'Cancelada'}
                                      </div>
                                      <div style={{ fontSize: 11, color: '#64748b' }}>
                                        Total: {formatUSD(order.total_amount, '$ ')}
                                      </div>
                                    </div>

                                    <Badge
                                      tone={
                                        order.status === 'Pagada'
                                          ? 'success'
                                          : order.status === 'Parcial'
                                          ? 'warning'
                                          : isOverdue
                                          ? 'danger'
                                          : 'brand'
                                      }
                                    >
                                      {isOverdue && order.status !== 'Pagada' ? 'Vencida' : order.status}
                                    </Badge>

                                    {order.remaining_amount > 0 ? (
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          openPayModal(order, order.remaining_amount);
                                        }}
                                        style={{
                                          height: 30,
                                          padding: '0 10px',
                                          borderRadius: 6,
                                          background: '#2D2E32',
                                          color: '#fff',
                                          border: 'none',
                                          fontSize: 11,
                                          fontWeight: 700,
                                          cursor: 'pointer',
                                          display: 'flex',
                                          alignItems: 'center',
                                          gap: 4
                                        }}
                                      >
                                        <DollarSign size={12} /> Pagar
                                      </button>
                                    ) : (
                                      <span style={{ fontSize: 11, fontWeight: 700, color: '#15803D', display: 'flex', alignItems: 'center', gap: 4 }}>
                                        <CheckCircle2 size={14} /> Solvente
                                      </span>
                                    )}

                                    <button
                                      type="button"
                                      onClick={() => setSelectedAccount(order)}
                                      style={{
                                        height: 30,
                                        padding: '0 10px',
                                        borderRadius: 6,
                                        background: isOrderSelected ? '#2D2E32' : '#fff',
                                        color: isOrderSelected ? '#fff' : '#64748b',
                                        border: isOrderSelected ? 'none' : '1px solid var(--border)',
                                        fontSize: 11,
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: 4
                                      }}
                                    >
                                      Historial <ArrowRight size={12} />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              /* VIEW 2: FLAT TABLE OF ALL ORDERS */
              <div className="table-wrap">
                <table className="table ar-flat-table" style={{ fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th>Cliente / Documento</th>
                      <th className="ar-col-concepto">Concepto</th>
                      <th>Vencimiento</th>
                      <th className="num">Pendiente</th>
                      <th style={{ textAlign: 'center' }}>Estado</th>
                      <th style={{ textAlign: 'right' }}>Acción</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAccounts.map((acc) => {
                      const isSelected = selectedAccount?.id === acc.id;
                      const isOverdue = acc.status !== 'Pagada' && acc.due_date && new Date(acc.due_date) < now;
                      const badgeText = getOrderBadgeText(acc.doc_number, acc.concept);

                      return (
                        <tr
                          key={acc.id}
                          onClick={() => setSelectedAccount(acc)}
                          style={{
                            cursor: 'pointer',
                            background: isSelected ? '#FFFDEB' : 'transparent'
                          }}
                        >
                          <td>
                            <div style={{ fontWeight: 800, color: '#0f172a' }}>{acc.customer_name}</div>
                            <span className="muted small" style={{ fontSize: 11, fontFamily: 'monospace', color: '#2D2E32' }}>
                              {badgeText} · {acc.doc_number}
                            </span>
                          </td>
                          <td className="ar-col-concepto">
                            <div>{acc.concept}</div>
                            <span className="muted small" style={{ fontSize: 11, color: '#64748b' }}>
                              Emisión: {acc.issue_date}
                            </span>
                          </td>
                          <td>
                            <div style={{ color: isOverdue ? '#b91c1c' : '#0f172a', fontWeight: isOverdue ? 700 : 400 }}>
                              {acc.due_date || 'N/A'}
                            </div>
                            {isOverdue && <span style={{ fontSize: 10, color: '#b91c1c', fontWeight: 700 }}>Vencida</span>}
                          </td>
                          <td className="num" style={{ fontWeight: 800, color: '#0f172a' }}>
                            {formatUSD(acc.remaining_amount, '$ ')}
                            <div style={{ fontSize: 10, fontWeight: 500, color: '#64748b' }}>
                              {formatVES(acc.remaining_amount * activeRate)}
                            </div>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <Badge
                              tone={
                                acc.status === 'Pagada'
                                  ? 'success'
                                  : acc.status === 'Parcial'
                                  ? 'warning'
                                  : isOverdue
                                  ? 'danger'
                                  : 'brand'
                              }
                            >
                              {isOverdue && acc.status !== 'Pagada' ? 'Vencida' : acc.status}
                            </Badge>
                          </td>
                          <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                            {acc.remaining_amount > 0 ? (
                              <button
                                onClick={() => openPayModal(acc, acc.remaining_amount)}
                                style={{
                                  height: 32,
                                  padding: '0 12px',
                                  borderRadius: 8,
                                  background: '#2D2E32',
                                  color: '#fff',
                                  border: 'none',
                                  fontSize: 11,
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                  boxShadow: '0 2px 6px rgba(45, 46, 50,0.3)'
                                }}
                              >
                                <DollarSign size={13} /> Pagar
                              </button>
                            ) : (
                              <span style={{ fontSize: 11, fontWeight: 700, color: '#15803D' }}>
                                ✓ Cancelada
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right Side: Exact Cancelation History and Order Details Panel */}
        <div className="card" style={{ padding: 22, display: 'flex', flexDirection: 'column', position: 'sticky', top: 20 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              marginBottom: 16,
              borderBottom: '1px solid var(--border)',
              paddingBottom: 12
            }}
          >
            <Clock size={18} style={{ color: '#2D2E32' }} />
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
              Historial tal cual se canceló
            </h3>
            {selectedAccount && (
              <div
                style={{
                  marginLeft: 'auto',
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8
                }}
              >
                {selectedAccount.remaining_amount > 0.01 && (
                  <button
                    type="button"
                    onClick={() => handleSendReminder(selectedAccount)}
                    title="Enviar recordatorio"
                    style={{
                      height: 30,
                      padding: '0 10px',
                      borderRadius: 8,
                      border: '1px solid #86efac',
                      background: '#f0fdf4',
                      color: '#15803d',
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5
                    }}
                  >
                    <WhatsAppIcon size={13} /> Enviar recordatorio
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handlePrintOrderHistory(selectedAccount)}
                  title="Imprimir el historial de esta orden"
                  style={{
                    height: 30,
                    padding: '0 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: '#fff',
                    color: '#334155',
                    fontSize: 11,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5
                  }}
                >
                  <Printer size={13} /> Imprimir
                </button>
              </div>
            )}
          </div>

          {!selectedAccount ? (
            <div style={{ padding: '60px 20px', textAlign: 'center', color: '#94a3b8' }}>
              <User size={40} style={{ margin: '0 auto 12px', opacity: 0.35 }} />
              <p style={{ fontSize: 13, fontWeight: 600, color: '#475569', margin: '0 0 6px' }}>
                Ninguna orden seleccionada
              </p>
              <p style={{ fontSize: 12, margin: 0, color: '#94a3b8' }}>
                Toca cualquier cliente en la lista y selecciona una de sus órdenes para ver sus artículos facturados y su historial de liquidación.
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Active Order Card */}
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid var(--border)',
                  borderRadius: 12,
                  padding: 14
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <span style={{ fontSize: 10, fontWeight: 800, textTransform: 'uppercase', color: '#2D2E32', letterSpacing: '0.04em' }}>
                      {getOrderBadgeText(selectedAccount.doc_number, selectedAccount.concept)}
                    </span>
                    <h4 style={{ margin: '2px 0 0', fontSize: 16, fontWeight: 800, color: '#0f172a' }}>
                      {selectedAccount.customer_name}
                    </h4>
                    <span style={{ fontSize: 12, color: '#64748b' }}>
                      {selectedAccount.concept} · Doc #{selectedAccount.doc_number}
                    </span>
                  </div>

                  <Badge
                    tone={
                      selectedAccount.status === 'Pagada'
                        ? 'success'
                        : selectedAccount.status === 'Parcial'
                        ? 'warning'
                        : selectedAccount.status === 'Vencida'
                        ? 'danger'
                        : 'brand'
                    }
                  >
                    {selectedAccount.status}
                  </Badge>
                </div>

                {/* 3 Metric Badges */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: 8,
                    marginTop: 12,
                    background: '#fff',
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid #e2e8f0'
                  }}
                >
                  <div>
                    <span style={{ fontSize: 10, color: '#64748b', fontWeight: 600 }}>Total Orden</span>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#0f172a' }}>
                      {formatUSD(selectedAccount.total_amount, '$ ')}
                    </div>
                  </div>
                  <div>
                    <span style={{ fontSize: 10, color: '#15803D', fontWeight: 600 }}>Abonado</span>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#15803D' }}>
                      {formatUSD(selectedAccount.paid_amount, '$ ')}
                    </div>
                  </div>
                  <div>
                    <span style={{ fontSize: 10, color: selectedAccount.remaining_amount > 0 ? '#b91c1c' : '#15803D', fontWeight: 600 }}>
                      Saldo Restante
                    </span>
                    <div style={{ fontSize: 13, fontWeight: 800, color: selectedAccount.remaining_amount > 0 ? '#b91c1c' : '#15803D' }}>
                      {formatUSD(selectedAccount.remaining_amount, '$ ')}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#64748b', marginTop: 10, padding: '0 4px' }}>
                  <span>Emisión: <strong>{selectedAccount.issue_date || 'N/A'}</strong></span>
                  <span>Vence: <strong>{selectedAccount.due_date || 'N/A'}</strong></span>
                </div>
                {selectedAccount.ultimo_recordatorio_at ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11,
                      color: '#15803d',
                      fontWeight: 700,
                      marginTop: 8,
                      padding: '0 4px'
                    }}
                  >
                    <WhatsAppIcon size={12} /> Último recordatorio:{' '}
                    {formatReminderTimestamp(selectedAccount.ultimo_recordatorio_at)}
                  </div>
                ) : null}
              </div>

              {/* Artículos reales de la orden en Supabase */}
              {selectedAccount.items && selectedAccount.items.length > 0 && (
                <div
                  style={{
                    background: '#fff',
                    border: '1px solid var(--border)',
                    borderRadius: 12,
                    padding: '12px 14px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <span style={{ fontSize: 11, fontWeight: 800, color: '#0f172a', textTransform: 'uppercase', letterSpacing: '0.04em', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <FileText size={13} style={{ color: '#2D2E32' }} /> Artículos Facturados ({selectedAccount.items.length})
                    </span>
                    <span style={{ fontSize: 10, color: '#15803D', fontWeight: 600 }}>Supabase</span>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {selectedAccount.items.map((it, idx) => (
                      <div
                        key={idx}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          fontSize: 12,
                          padding: '4px 0',
                          borderBottom: idx < selectedAccount.items!.length - 1 ? '1px dashed #f1f5f9' : 'none'
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, color: '#0f172a' }}>{it.name}</div>
                          <div style={{ fontSize: 10, color: '#64748b', fontFamily: 'monospace' }}>
                            SKU: {it.sku} · {it.quantity} un. × {formatUSD(it.unit_price_usd, '$ ')}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right', fontWeight: 800, color: '#0f172a' }}>
                          {formatUSD(it.total_usd, '$ ')}
                          <div style={{ fontSize: 10, color: '#64748b', fontWeight: 500 }}>
                            {formatVES(it.total_usd * activeRate)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Exact Payment / Cancellation History */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: '#0f172a', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Historial de pagos ({selectedAccount.payments_history?.length || 0})
                  </span>
                  {selectedAccount.remaining_amount <= 0.01 && (
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#15803D', display: 'flex', alignItems: 'center', gap: 4 }}>
                      <CheckCircle2 size={13} /> 100% Cancelada
                    </span>
                  )}
                </div>

                {(!selectedAccount.payments_history || selectedAccount.payments_history.length === 0) ? (
                  <div
                    style={{
                      padding: '24px 14px',
                      background: '#f8fafc',
                      borderRadius: 10,
                      border: '1px dashed #cbd5e1',
                      textAlign: 'center'
                    }}
                  >
                    <Clock size={20} style={{ margin: '0 auto 6px', color: '#94a3b8' }} />
                    <span style={{ fontSize: 12, color: '#64748b', display: 'block', fontWeight: 600 }}>
                      No se han registrado pagos para esta orden.
                    </span>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>
                      La totalidad de la orden se encuentra pendiente de cobro.
                    </span>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 280, overflowY: 'auto' }}>
                    {selectedAccount.payments_history.map((pay, idx) => (
                      <div
                        key={idx}
                        style={{
                          padding: '10px 12px',
                          background: '#fff',
                          borderRadius: 10,
                          border: '1px solid #e2e8f0',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span
                              style={{
                                width: 20,
                                height: 20,
                                borderRadius: 6,
                                background: '#ecfdf5',
                                color: '#15803D',
                                display: 'grid',
                                placeItems: 'center',
                                fontSize: 10,
                                fontWeight: 800
                              }}
                            >
                              #{idx + 1}
                            </span>
                            <span style={{ fontSize: 13, fontWeight: 800, color: '#0f172a' }}>
                              {formatUSD(pay.amount, '$ ')}
                            </span>
                            <span style={{ fontSize: 11, color: '#64748b' }}>
                              ({formatVES(pay.amount * activeRate)})
                            </span>
                          </div>

                          <span style={{ fontSize: 11, color: '#2D2E32', fontWeight: 700 }}>
                            {pay.date}
                          </span>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: '#64748b', marginTop: 2 }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            <Building size={12} style={{ color: '#94a3b8' }} />
                            {pay.bank_name || 'Caja / Banco receptor'}
                          </span>
                          <span style={{ fontFamily: 'monospace', fontWeight: 600, color: '#334155' }}>
                            Ref: {pay.ref || 'S/R'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Status Banner / Action Button */}
              {selectedAccount.remaining_amount <= 0.01 ? (
                <div
                  style={{
                    background: '#ecfdf5',
                    border: '1px solid #a7f3d0',
                    borderRadius: 10,
                    padding: '12px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10
                  }}
                >
                  <CheckCircle size={22} style={{ color: '#15803D', flexShrink: 0 }} />
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 800, color: '#065f46' }}>
                      Orden completamente liquidada
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  onClick={() => openPayModal(selectedAccount, selectedAccount.remaining_amount)}
                  style={{
                    height: 42,
                    width: '100%',
                    borderRadius: 10,
                    background: '#2D2E32',
                    color: '#fff',
                    border: 'none',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    boxShadow: '0 4px 14px rgba(45, 46, 50,0.35)',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <DollarSign size={16} /> Registrar Cobro / Abonar a esta Orden
                </button>
              )}
            </div>
          )}
        </div>
      </div>
        </>
      )}

      {/* MODAL 1: Cuenta Manual */}
      {isManualModalOpen && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(15,23,42,0.5)',
            backdropFilter: 'blur(4px)',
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
              maxWidth: 540,
              background: '#fff',
              borderRadius: 16,
              overflow: 'hidden',
              boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
              position: 'relative'
            }}
          >
            {/* Cabecera amarilla */}
            <div style={{ background: 'var(--brand-accent)', color: '#111827', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #FDF06F' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ width: 38, height: 38, borderRadius: 10, background: '#111827', color: '#fff', display: 'grid', placeItems: 'center' }}>
                  <Plus size={20} />
                </div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#111827' }}>
                  Agregar Cuenta Pendiente
                </h3>
              </div>
              <button
                onClick={() => setIsManualModalOpen(false)}
                style={{ background: 'transparent', border: 'none', color: '#111827', cursor: 'pointer' }}
              >
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveManualAccount} style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: 24 }}>
              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Tipo de Cuenta:</label>
                <div style={{ display: 'flex', gap: 10 }}>
                  <div
                    style={{
                      flex: 1,
                      height: 38,
                      borderRadius: 8,
                      border: '2px solid #2D2E32',
                      background: '#FFFDEB',
                      color: '#2D2E32',
                      fontWeight: 700,
                      fontSize: 12,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}
                  >
                    Cuenta por Cobrar (CxC)
                  </div>
                </div>
              </div>

              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Cliente registrado:</label>
                  <button
                    type="button"
                    onClick={handleOpenNewCustomerModal}
                    style={{ height: 28, padding: '0 14px', borderRadius: 9999, border: '1px solid #111827', background: '#2D2E32', color: '#fff', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}
                  >
                    + Nuevo Cliente
                  </button>
                </div>
                <div style={{ position: 'relative' }}>
                  <input
                    required
                    placeholder="Escribe para buscar o haz clic para ver el catálogo"
                    value={manualEntity}
                    onChange={(e) => {
                      setManualEntity(e.target.value);
                      // El texto libre invalida la selección previa del catálogo
                      setManualCustomerId(null);
                      setIsManualCustomerDropdownOpen(true);
                    }}
                    onFocus={() => setIsManualCustomerDropdownOpen(true)}
                    className="input"
                    style={{ height: 38, fontSize: 13 }}
                    autoComplete="off"
                  />
                  {isManualCustomerDropdownOpen && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 'calc(100% + 4px)',
                        left: 0,
                        right: 0,
                        zIndex: 30,
                        border: '1px solid var(--border)',
                        borderRadius: 10,
                        background: '#fff',
                        boxShadow: '0 12px 28px rgba(15,23,42,0.15)',
                        padding: 8,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        maxHeight: 220,
                        overflowY: 'auto'
                      }}
                    >
                      <div style={{ fontSize: 10, fontWeight: 700, color: '#6B7280', padding: '2px 6px', textTransform: 'uppercase' }}>
                        Clientes registrados (clic para asignar):
                      </div>
                      {manualCustomers.filter(c =>
                        manualEntity.trim() === '' ||
                        c.name.toLowerCase().includes(manualEntity.trim().toLowerCase()) ||
                        (c.doc_number || '').toString().toLowerCase().includes(manualEntity.trim().toLowerCase()) ||
                        (c.phone || '').includes(manualEntity.trim())
                      ).length === 0 ? (
                        <div style={{ padding: '10px 8px', fontSize: 12, color: '#6B7280', textAlign: 'center' }}>
                          No hay clientes con esos datos. Usa "+ Nuevo Cliente" para registrarlos.
                        </div>
                      ) : (
                        manualCustomers.filter(c =>
                          manualEntity.trim() === '' ||
                          c.name.toLowerCase().includes(manualEntity.trim().toLowerCase()) ||
                          (c.doc_number || '').toString().toLowerCase().includes(manualEntity.trim().toLowerCase()) ||
                          (c.phone || '').includes(manualEntity.trim())
                        ).map((c, index) => (
                          <div
                            key={c.id || `${c.name}-${index}`}
                            onMouseDown={(ev) => {
                              ev.preventDefault();
                              setManualEntity(c.name);
                              setManualCustomerId(c.id || null);
                              setIsManualCustomerDropdownOpen(false);
                            }}
                            style={{ padding: '8px 10px', borderRadius: 8, cursor: 'pointer', background: '#fff', display: 'flex', justifyContent: 'space-between', fontSize: 12, border: '1px solid var(--border)' }}
                          >
                            <b>{c.name}</b>
                            <span className="muted small">{c.doc_number || ''}</span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Número de documento u orden:</label>
                <input
                  required
                  placeholder="Ej. ORD-0018 o FACT-102"
                  value={manualDocNumber}
                  onChange={(e) => setManualDocNumber(e.target.value)}
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                />
              </div>

              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Monto Total (USD):</label>
                <input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  placeholder="0.00"
                  value={manualTotal}
                  onChange={(e) => setManualTotal(e.target.value)}
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                />
              </div>

              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Fecha de Vencimiento:</label>
                <input
                  type="date"
                  value={manualDueDate}
                  onChange={(e) => setManualDueDate(e.target.value)}
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                />
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                <button
                  type="button"
                  onClick={() => setIsManualModalOpen(false)}
                  style={{ height: 38, padding: '0 16px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  style={{ height: 38, padding: '0 20px', borderRadius: 8, background: '#2D2E32', color: '#fff', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
                >
                  Guardar Cuenta
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 1.5: Registrar Nuevo Cliente (desde el flujo de Cuentas por Cobrar) */}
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
            {/* Cabecera */}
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
                <User size={18} style={{ color: '#111827' }} />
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

            {/* Formulario */}
            <form onSubmit={handleSaveNewCustomer} style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className="field">
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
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
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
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
                <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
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
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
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
                  <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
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
                <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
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
                <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', textTransform: 'uppercase' }}>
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
                    borderRadius: 9999,
                    border: '1px solid #E2E8F0',
                    background: 'white',
                    color: '#1F2937',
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
                    background: '#2D2E32',
                    border: '1px solid #111827',
                    borderRadius: 9999,
                    fontWeight: 700
                  }}
                >
                  {isSavingCustomer ? (
                    <>
                      <RefreshCw size={14} className="animate-spin" />
                      <span>Guardando...</span>
                    </>
                  ) : (
                    <span>Guardar y Asignar a la Cuenta</span>
                  )}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Registrar Pago / Pagar Asociado a Cuenta Bancaria */}
      {isPayModalOpen && selectedAccount && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(15,23,42,0.5)',
            backdropFilter: 'blur(4px)',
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
              maxWidth: 440,
              background: '#fff',
              borderRadius: 16,
              padding: 24,
              boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
              position: 'relative'
            }}
          >
            <button
              onClick={() => setIsPayModalOpen(false)}
              style={{ position: 'absolute', top: 20, right: 20, background: 'transparent', border: 'none', color: '#64748b', cursor: 'pointer' }}
            >
              <X size={20} />
            </button>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
              <div style={{ width: 38, height: 38, borderRadius: 10, background: '#ecfdf5', color: '#047857', display: 'grid', placeItems: 'center' }}>
                <DollarSign size={20} />
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                  Registrar Cobro / Abono
                </h3>
                <span className="muted small" style={{ fontSize: 11, color: '#64748b' }}>
                  {selectedAccount.customer_name} · {getOrderBadgeText(selectedAccount.doc_number, selectedAccount.concept)} ({selectedAccount.doc_number})
                </span>
              </div>
            </div>

            <form onSubmit={handleProcessPayment} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: 8, border: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>Saldo Pendiente:</span>
                <span style={{ fontSize: 14, fontWeight: 800, color: '#b91c1c' }}>
                  {formatUSD(selectedAccount.remaining_amount, '$ ')} ({formatVES(selectedAccount.remaining_amount * activeRate)})
                </span>
              </div>

              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Monto a Cobrar (USD):</label>
                <input
                  required
                  type="number"
                  step="0.01"
                  max={selectedAccount.remaining_amount}
                  placeholder="0.00"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                />
              </div>

              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Forma de cobro:</label>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setPaySource('bank')}
                    style={{
                      flex: '1 1 130px',
                      height: 36,
                      borderRadius: 8,
                      border: paySource === 'bank' ? 'none' : '1px solid #cbd5e1',
                      background: paySource === 'bank' ? '#2D2E32' : '#fff',
                      color: paySource === 'bank' ? '#fff' : '#334155',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    Cuenta bancaria
                  </button>
                  {selectedAccountAdvances.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPaySource('advance');
                        setPayAdvanceId(selectedAccountAdvances[0]?.id || '');
                      }}
                      style={{
                        flex: '1 1 130px',
                        height: 36,
                        borderRadius: 8,
                        border: paySource === 'advance' ? 'none' : '1px solid #cbd5e1',
                        background: paySource === 'advance' ? '#2D2E32' : '#fff',
                        color: paySource === 'advance' ? '#fff' : '#334155',
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer'
                      }}
                    >
                      Anticipo del cliente
                    </button>
                  )}
                </div>
                {selectedAccountAdvances.length === 0 && (
                  <span className="muted small" style={{ fontSize: 10, color: '#64748b' }}>
                    Este cliente no tiene anticipos disponibles: el cobro se registra en una cuenta bancaria.
                  </span>
                )}
              </div>

              {paySource === 'advance' && selectedAccountAdvances.length > 0 ? (
                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Anticipo disponible del cliente:</label>
                  <select
                    required
                    value={payAdvanceId}
                    onChange={(e) => setPayAdvanceId(e.target.value)}
                    className="input"
                    style={{ height: 38, fontSize: 13, cursor: 'pointer' }}
                  >
                    <option value="">Seleccione anticipo...</option>
                    {selectedAccountAdvances.map(a => (
                      <option key={a.id} value={a.id}>
                        {a.advance_number} — Disponible {formatUSD(a.balance_usd, '$ ')}
                      </option>
                    ))}
                  </select>
                  <span className="muted small" style={{ fontSize: 10, color: '#64748b' }}>
                    * Se descuenta del saldo a favor del cliente; no genera un nuevo ingreso bancario.
                  </span>
                </div>
              ) : (
                <div className="field">
                  <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Cuenta Bancaria Receptora (Ingreso a Banco):</label>
                  <select
                    required
                    value={payBankId}
                    onChange={(e) => setPayBankId(e.target.value)}
                    className="input"
                    style={{ height: 38, fontSize: 13, cursor: 'pointer' }}
                  >
                    <option value="">Seleccione cuenta registrada...</option>
                    {bankAccounts.map(b => (
                      <option key={b.id} value={b.id}>
                        {b.bank_name} — {b.currency} (Saldo: {b.currency === 'VES' ? formatVES(b.balance) : formatUSD(b.balance, '$ ')})
                      </option>
                    ))}
                  </select>
                  <span className="muted small" style={{ fontSize: 10, color: '#64748b' }}>
                    * Al procesar el cobro, el dinero ingresará automáticamente al saldo y movimientos de la cuenta bancaria seleccionada.
                  </span>
                </div>
              )}

              <div className="field">
                <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Referencia de Pago:</label>
                <input
                  placeholder="Ej. Transferencia 123456, Zelle, Pago Móvil..."
                  value={payReference}
                  onChange={(e) => setPayReference(e.target.value)}
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                />
              </div>

              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                <button
                  type="button"
                  onClick={() => setIsPayModalOpen(false)}
                  style={{ height: 38, padding: '0 16px', borderRadius: 8, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingPayment}
                  style={{
                    height: 38,
                    padding: '0 20px',
                    borderRadius: 8,
                    background: '#2D2E32',
                    color: '#fff',
                    border: 'none',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  {isSubmittingPayment ? 'Procesando...' : paySource === 'advance' && selectedAccountAdvances.length > 0 ? 'Aplicar Anticipo' : 'Confirmar Cobro'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <OperationReceiptModal
        receipt={receiptVoucher}
        warning={receiptWarning}
        onClose={() => {
          setReceiptVoucher(null);
          setReceiptWarning(null);
        }}
      />
    </div>
  );
}
