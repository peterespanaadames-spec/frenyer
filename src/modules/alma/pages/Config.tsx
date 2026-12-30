import { useState, useEffect } from 'react';
import {
  Building,
  Save,
  RefreshCw,
  Globe,
  Users,
  Plus,
  Search,
  Trash2,
  Edit2,
  Shield,
  Upload,
  TrendingUp,
  Coins,
  CheckCircle,
  HelpCircle,
  FolderArchive,
  Check,
  AlertTriangle,
  X,
  CreditCard,
  Database,
  MapPin,
  Phone,
  Monitor,
  Printer,
  Copy,
  Eye,
  EyeOff
} from 'lucide-react';
import { Card } from '../../../components/ui/Card';
import { Button } from '../../../components/ui/Button';
import { Badge } from '../../../components/ui/Badge';
import { useAuth } from '../../../context/AuthContext';
import { canManageUsersRole } from '../../../lib/auth/roles';
import { getActiveExchangeRate, setActiveExchangeRate, formatUSD, formatVES } from '../../../lib/currency';
import { authenticatedFetch } from '../../../lib/supabase/api';
import { refreshSupabaseStatus } from '../../../lib/supabase/client';
import {
  DEFAULT_BUSINESS_PROFILE,
  applyBrandingToDocument,
  getBusinessProfile,
  saveBusinessProfile,
  uploadBusinessAsset,
  withBusinessDefaults
} from '../../../lib/businessProfile';
import { getPrintSettings, savePrintSettings, refreshPrintSettingsFromServer } from '../../../lib/printSettings';
import {
  DbBranch,
  fetchBranchesFromSupabase,
  createBranchInSupabase,
  updateBranchInSupabase,
  deleteBranchFromSupabase
} from '../../../lib/supabase/db';

interface AssociatedUser {
  id: string | number;
  name: string;
  email: string;
  role: string;
  active: boolean;
  title: string;
  initials: string;
  permissions?: string[];
  created_at?: string;
}

/**
 * La base de datos guarda el rol en formato canonico (gerente, administrador,
 * cajero, cliente) mientras la interfaz trabaja con Admin/Manager/Cashier/Viewer.
 * Esta funcion traduce entre ambos para que el selector siempre tenga valor.
 */
function normalizeRoleForUi(role?: string | null): 'Admin' | 'Manager' | 'Cashier' | 'Viewer' {
  const value = (role || '').trim().toLowerCase();
  if (['admin', 'administrador', 'propietario', 'owner', 'superadmin'].includes(value)) return 'Admin';
  if (['manager', 'gerente', 'gerente general', 'supervisor'].includes(value)) return 'Manager';
  if (['cashier', 'cajero', 'vendedor'].includes(value)) return 'Cashier';
  return 'Viewer';
}

interface RateRecord {
  id: string;
  date: string;
  source: string;
  rate: string;
}

interface BankAccountRecord {
  id: string;
  bank_name: string;
  account_number: string;
  account_type: string;
  currency: string;
  balance: number;
  status: string;
  created_at?: string;
}

interface PaymentMethodRecord {
  id: string;
  name: string;
  currency: string;
  type: string;
  bank_account_id: string | null;
  code?: string;
}

export function ConfigPage() {
  const [deliveryRetiroEnabled, setDeliveryRetiroEnabled] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem('frenyer_delivery_methods');
      if (raw) {
        const parsed = JSON.parse(raw);
        return parsed?.retiro !== false;
      }
    } catch {}
    return true;
  });
  const [deliveryDomicilioEnabled, setDeliveryDomicilioEnabled] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem('frenyer_delivery_methods');
      if (raw) {
        const parsed = JSON.parse(raw);
        return parsed?.domicilio === true;
      }
    } catch {}
    return false;
  });

  useEffect(() => {
    try {
      localStorage.setItem('frenyer_delivery_methods', JSON.stringify({ retiro: deliveryRetiroEnabled, domicilio: deliveryDomicilioEnabled }));
    } catch {}
  }, [deliveryRetiroEnabled, deliveryDomicilioEnabled]);
  const [activeTab, setActiveTab] = useState<'negocio' | 'almacen' | 'usuarios' | 'auditoria' | 'respaldo'>('negocio');
  const [isBackupLoading, setIsBackupLoading] = useState<'excel' | 'json' | null>(null);
  // Cierre de sesión en todos los dispositivos (revoca el registro de sesiones)
  const { signOut, activeOrganizationId, profile, role, session } = useAuth();
  const canManageUsers = canManageUsersRole(profile?.role || role, session?.mode);
  const [isClosingAllSessions, setIsClosingAllSessions] = useState(false);
  const [logoutAllMessage, setLogoutAllMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const handleCloseAllSessions = async () => {
    const confirmed = window.confirm(
      'Se cerrará tu sesión en TODOS los dispositivos (computadoras y móviles) al momento. Otros equipos que entraron con tu cuenta quedarán fuera en un máximo de 1 minuto. ¿Continuar?'
    );
    if (!confirmed) return;
    setIsClosingAllSessions(true);
    setLogoutAllMessage(null);
    try {
      const res = await authenticatedFetch('/api/auth/logout-all', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setLogoutAllMessage({ tone: 'error', text: data?.error || 'No se pudo completar el cierre de sesiones.' });
        setIsClosingAllSessions(false);
        return;
      }
      setLogoutAllMessage({ tone: 'ok', text: 'Sesiones cerradas. Redirigiendo al inicio de sesión...' });
      await signOut();
      window.location.href = '/login';
    } catch {
      setLogoutAllMessage({ tone: 'error', text: 'Error de red al cerrar las sesiones. Intenta de nuevo.' });
      setIsClosingAllSessions(false);
    }
  };

  const [backupMessage, setBackupMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  /** Descarga el respaldo del servidor como archivo (Excel o JSON). */
  const downloadBackup = async (format: 'excel' | 'json') => {
    setIsBackupLoading(format);
    setBackupMessage(null);
    try {
      const res = await authenticatedFetch(`/api/backup?format=${format}`);
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        throw new Error(json?.error || `El servidor respondió con estado ${res.status}.`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('Content-Disposition') || '';
      const match = disposition.match(/filename="?([^"]+)"?/i);
      const filename = match ? match[1] : `frenyer-respaldo-${new Date().toISOString().slice(0, 10)}.${format === 'excel' ? 'xls' : 'json'}`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setBackupMessage({ tone: 'ok', text: `Respaldo descargado: ${filename}` });
    } catch (e: any) {
      setBackupMessage({ tone: 'error', text: e?.message || 'No se pudo generar el respaldo. Intenta de nuevo.' });
    } finally {
      setIsBackupLoading(null);
    }
  };

  // --- SEDES Y ALMACENES (BRANCHES) STATE ---
  const [branches, setBranches] = useState<DbBranch[]>([]);
  const [isBranchesLoading, setIsBranchesLoading] = useState(false);
  const [isBranchModalOpen, setIsBranchModalOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<DbBranch | null>(null);

  // Form state
  const [branchCode, setBranchCode] = useState('SUC-01');
  const [branchName, setBranchName] = useState('');
  const [branchAddress, setBranchAddress] = useState('');
  const [branchPhone, setBranchPhone] = useState('+58 412-5043857');
  const [branchStatus, setBranchStatus] = useState<'Habilitada' | 'Deshabilitada'>('Habilitada');
  const [isSavingBranch, setIsSavingBranch] = useState(false);
  const [isBranchSqlModalOpen, setIsBranchSqlModalOpen] = useState(false);
  const [isCopiedBranchSql, setIsCopiedBranchSql] = useState(false);

  // Delete branch modal
  const [branchToDelete, setBranchToDelete] = useState<DbBranch | null>(null);

  // Manage cash registers modal
  const [managingBranchCajas, setManagingBranchCajas] = useState<DbBranch | null>(null);
  const [newCajasCount, setNewCajasCount] = useState<number>(0);

  const loadBranches = async () => {
    setIsBranchesLoading(true);
    try {
      const data = await fetchBranchesFromSupabase();
      setBranches(data);
    } catch {
      // ignore
    } finally {
      setIsBranchesLoading(false);
    }
  };

  useEffect(() => {
    loadBranches();
  }, []);

  const handleOpenNewBranch = () => {
    setEditingBranch(null);
    const nextNum = branches.length + 1;
    setBranchCode(`SUC-${nextNum.toString().padStart(2, '0')}`);
    setBranchName('');
    setBranchAddress('');
    setBranchPhone('+58 412-5043857');
    setBranchStatus('Habilitada');
    setIsBranchModalOpen(true);
  };

  const handleOpenEditBranch = (b: DbBranch) => {
    setEditingBranch(b);
    setBranchCode(b.code);
    setBranchName(b.name);
    setBranchAddress(b.address || '');
    setBranchPhone(b.phone || '');
    setBranchStatus(b.status === 'Deshabilitada' ? 'Deshabilitada' : 'Habilitada');
    setIsBranchModalOpen(true);
  };

  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branchName.trim()) {
      showNotification('Ingrese el nombre de la sede o almacén.', 'info');
      return;
    }

    setIsSavingBranch(true);
    try {
      if (editingBranch && editingBranch.id) {
        const res = await updateBranchInSupabase(editingBranch.id, {
          code: branchCode.trim(),
          name: branchName.trim(),
          address: branchAddress.trim(),
          phone: branchPhone.trim(),
          status: branchStatus,
          is_active: branchStatus === 'Habilitada'
        });
        if (res.success) {
          showNotification(`Sede "${branchName.trim()}" actualizada con éxito.`);
          await loadBranches();
          setIsBranchModalOpen(false);
        } else {
          showNotification(`Error: ${res.error || 'No se pudo actualizar'}`, 'info');
        }
      } else {
        const res = await createBranchInSupabase({
          code: branchCode.trim(),
          name: branchName.trim(),
          address: branchAddress.trim(),
          phone: branchPhone.trim(),
          status: branchStatus,
          is_active: branchStatus === 'Habilitada',
          cash_registers: 0
        });
        if (res.success) {
          showNotification(`Sede "${branchName.trim()}" guardada exitosamente.`);
          await loadBranches();
          setIsBranchModalOpen(false);
        } else {
          showNotification(`Error: ${res.error || 'No se pudo guardar'}`, 'info');
        }
      }
    } catch {
      showNotification('Error al procesar la operación.', 'info');
    } finally {
      setIsSavingBranch(false);
    }
  };

  const handleDeleteBranchConfirm = async () => {
    if (!branchToDelete || !branchToDelete.id) return;
    try {
      const res = await deleteBranchFromSupabase(branchToDelete.id);
      if (res.success) {
        showNotification(`Sede "${branchToDelete.name}" eliminada.`);
        await loadBranches();
      } else {
        showNotification(`Error: ${res.error || 'No se pudo eliminar'}`, 'info');
      }
    } catch {
      showNotification('Error eliminando la sede.', 'info');
    } finally {
      setBranchToDelete(null);
    }
  };

  const handleUpdateCajas = async () => {
    if (!managingBranchCajas || !managingBranchCajas.id) return;
    try {
      await updateBranchInSupabase(managingBranchCajas.id, {
        cash_registers: Math.max(0, newCajasCount)
      });
      showNotification(`Terminales de "${managingBranchCajas.name}" actualizados.`);
      await loadBranches();
    } catch {
      showNotification('Error al actualizar cajas.', 'info');
    } finally {
      setManagingBranchCajas(null);
    }
  };

  // --- BANK ACCOUNTS AUDIT STATE ---
  const [auditFolder, setAuditFolder] = useState<'activas' | 'inactivas'>('activas');
  const [auditAccounts, setAuditAccounts] = useState<BankAccountRecord[]>([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [isAuditLoading, setIsAuditLoading] = useState(false);
  const [auditConfirmModal, setAuditConfirmModal] = useState<{
    isOpen: boolean;
    account: BankAccountRecord | null;
    action: 'inactivar' | 'reactivar' | 'eliminar_permanente';
  }>({
    isOpen: false,
    account: null,
    action: 'inactivar'
  });

  // --- MODALS FOR CREAR CUENTA & METODO DE PAGO (AUDITORIA TAB) ---
  const [isCreateAccountModalOpen, setIsCreateAccountModalOpen] = useState(false);
  const [isPaymentMethodsModalOpen, setIsPaymentMethodsModalOpen] = useState(false);
  const [auditPaymentMethods, setAuditPaymentMethods] = useState<PaymentMethodRecord[]>([]);
  const [isSubmittingAccount, setIsSubmittingAccount] = useState(false);
  const [isSubmittingPm, setIsSubmittingPm] = useState(false);

  // Form states - New Account
  const [newAccName, setNewAccountName] = useState('');
  const [newAccBank, setNewAccountBank] = useState('');
  const [newAccNum, setNewAccountNumber] = useState('');
  const [newAccType, setNewAccountType] = useState('Corriente');
  const [newAccCurrency, setNewAccountCurrency] = useState('VES');
  const [newAccInitialBalance, setNewAccountInitialBalance] = useState('');

  // Form states - New Payment Method
  const [newPmName, setNewPmName] = useState('');
  const [newPmCurrency, setNewPmCurrency] = useState('VES');
  const [newPmType, setNewPmType] = useState('Pago Móvil');
  const [newPmAccountId, setNewPmAccountId] = useState('');

  // Form states - Edit Account (Audit)
  const [isEditAccountModalOpen, setIsEditAccountModalOpen] = useState(false);
  const [editingBankAccount, setEditingBankAccount] = useState<BankAccountRecord | null>(null);
  const [editAccName, setEditAccName] = useState('');
  const [editAccNum, setEditAccNum] = useState('');
  const [editAccType, setEditAccType] = useState('Corriente');
  const [editAccCurrency, setEditAccCurrency] = useState('VES');
  const [editAccStatus, setEditAccStatus] = useState('Activo');
  const [isSubmittingEditAccount, setIsSubmittingEditAccount] = useState(false);

  const handleOpenEditBankAccount = (acc: BankAccountRecord) => {
    setEditingBankAccount(acc);
    setEditAccName(acc.bank_name);
    setEditAccNum(acc.account_number);
    setEditAccType(acc.account_type || 'Corriente');
    setEditAccCurrency(acc.currency || 'VES');
    setEditAccStatus(acc.status || 'Activo');
    setIsEditAccountModalOpen(true);
  };

  const handleUpdateAuditBankAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBankAccount) return;
    setIsSubmittingEditAccount(true);
    const updates = {
      bank_name: editAccName.trim(),
      account_number: editAccNum.trim(),
      account_type: editAccType,
      currency: editAccCurrency,
      status: editAccStatus
    };
    try {
      const res = await authenticatedFetch(`/api/bank-accounts/${editingBankAccount.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates)
      });
      const json = await res.json();
      if (json.success) {
        showNotification('Cuenta actualizada con éxito.');
        setIsEditAccountModalOpen(false);
        setEditingBankAccount(null);
        await loadAuditAccounts();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('frenyer:bank-updated'));
        }
      } else {
        showNotification(json.error || 'No se pudo actualizar la cuenta.', 'info');
      }
    } catch {
      showNotification('Error al conectar con el servidor.', 'info');
    } finally {
      setIsSubmittingEditAccount(false);
    }
  };

  const loadPaymentMethods = async () => {
    try {
      const ts = Date.now();
      const res = await authenticatedFetch(`/api/payment-methods?t=${ts}`);
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          setAuditPaymentMethods(json.data);
        }
      }
    } catch {
      // ignore
    }
  };

  const handleSaveBankAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAccName.trim() || !newAccBank.trim()) {
      showNotification('Por favor, complete los campos obligatorios.', 'info');
      return;
    }

    setIsSubmittingAccount(true);
    const payload = {
      bank_name: newAccName.trim(),
      account_number: newAccNum.trim() || '—',
      account_type: newAccType,
      currency: newAccCurrency,
      balance: parseFloat(newAccInitialBalance) || 0,
      status: 'Activo'
    };

    try {
      const res = await authenticatedFetch('/api/bank-accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      if (json.success) {
        showNotification('Cuenta bancaria registrada con éxito.');
        setIsCreateAccountModalOpen(false);
        setNewAccountName('');
        setNewAccountBank('');
        setNewAccountNumber('');
        setNewAccountInitialBalance('');
        await loadAuditAccounts();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('frenyer:bank-updated'));
        }
      } else {
        showNotification(json.error || 'No se pudo guardar la cuenta.', 'info');
      }
    } catch {
      showNotification('Error al conectar con el servidor.', 'info');
    } finally {
      setIsSubmittingAccount(false);
    }
  };

  const handleSavePaymentMethod = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPmName.trim()) {
      showNotification('Ingrese el nombre del método de pago.', 'info');
      return;
    }

    setIsSubmittingPm(true);
    const payload = {
      name: newPmName.trim(),
      currency: newPmCurrency,
      type: newPmType,
      bank_account_id: newPmAccountId || null
    };

    try {
      const res = await authenticatedFetch('/api/payment-methods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json();
      if (json.success) {
        showNotification('Método de pago registrado exitosamente.');
        setNewPmName('');
        setNewPmAccountId('');
        await loadPaymentMethods();
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('frenyer:bank-updated'));
        }
      } else {
        showNotification(json.error || 'Error al guardar método de pago.', 'info');
      }
    } catch {
      showNotification('Error de conexión.', 'info');
    } finally {
      setIsSubmittingPm(false);
    }
  };

  const handleDeletePaymentMethod = async (id: string) => {
    try {
      const res = await authenticatedFetch(`/api/payment-methods/${id}`, { method: 'DELETE' });
      const json = await res.json();
      if (json.success) {
        setAuditPaymentMethods(prev => prev.filter(pm => pm.id !== id));
        showNotification('Método de pago eliminado.');
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('frenyer:bank-updated'));
        }
      } else {
        showNotification(json.error || 'Error al eliminar método.', 'info');
      }
    } catch {
      showNotification('Error de red.', 'info');
    }
  };

  const loadAuditAccounts = async () => {
    setIsAuditLoading(true);
    try {
      const ts = Date.now();
      const res = await authenticatedFetch(`/api/bank-accounts?t=${ts}`);
      if (res.ok) {
        const json = await res.json();
        if (json.success) {
          setAuditAccounts(json.data || []);
        }
      }
    } catch {
      // ignore
    } finally {
      setIsAuditLoading(false);
    }
  };

  const handleExecuteAuditAction = async () => {
    if (!auditConfirmModal.account) return;
    const { id, bank_name } = auditConfirmModal.account;
    const action = auditConfirmModal.action;

    try {
      if (action === 'inactivar') {
        const res = await authenticatedFetch(`/api/bank-accounts/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'Inactivo' })
        });
        const json = await res.json();
        if (json.success) {
          showNotification(`Cuenta "${bank_name}" movida a inactivas.`);
          await loadAuditAccounts();
        }
      } else if (action === 'reactivar') {
        const res = await authenticatedFetch(`/api/bank-accounts/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'Activo' })
        });
        const json = await res.json();
        if (json.success) {
          showNotification(`Cuenta "${bank_name}" reactivada con éxito.`);
          await loadAuditAccounts();
        }
      } else if (action === 'eliminar_permanente') {
        const res = await authenticatedFetch(`/api/bank-accounts/${id}?permanent=true`, {
          method: 'DELETE'
        });
        const json = await res.json();
        if (json.success) {
          showNotification(`Cuenta "${bank_name}" eliminada definitivamente.`);
          await loadAuditAccounts();
        }
      }
    } catch {
      showNotification('Error al procesar la operación.', 'info');
    } finally {
      setAuditConfirmModal({ isOpen: false, account: null, action: 'inactivar' });
    }
  };

  // --- BUSINESS INFO STATE ---
  const initialProfile = getBusinessProfile(activeOrganizationId);
  const [businessName, setBusinessName] = useState(initialProfile.businessName);
  const [rif, setRif] = useState(initialProfile.rif);
  const [email, setEmail] = useState(initialProfile.email);
  const [address, setAddress] = useState(initialProfile.address);
  const [phone, setPhone] = useState(initialProfile.phone);
  const [whatsapp, setWhatsapp] = useState(initialProfile.whatsapp);
  const [logo, setLogo] = useState<string | null>(initialProfile.logo);
  const [favicon, setFavicon] = useState<string | null>(initialProfile.favicon);
  const [isLoadingBusiness, setIsLoadingBusiness] = useState(true);
  const [isSavingBusiness, setIsSavingBusiness] = useState(false);
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [isUploadingFavicon, setIsUploadingFavicon] = useState(false);
  const [businessFieldErrors, setBusinessFieldErrors] = useState<Record<string, string>>({});
  const [businessFeedback, setBusinessFeedback] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Al montar o cambiar de tenant activo, sincronizar los campos con la base de datos (fuente de verdad).
  useEffect(() => {
    let alive = true;
    setIsLoadingBusiness(true);
    setBusinessFieldErrors({});
    setBusinessFeedback(null);

    (async () => {
      try {
        const res = await authenticatedFetch('/api/business-profile');
        const json = await res.json().catch(() => null);
        if (!alive) return;

        if (res.ok && json?.success && json?.data) {
          const normalized = withBusinessDefaults(json.data);
          const merged = saveBusinessProfile(normalized, activeOrganizationId || json.data.organizationId);
          setBusinessName(merged.businessName);
          setRif(merged.rif);
          setEmail(merged.email);
          setAddress(merged.address);
          setPhone(merged.phone);
          setWhatsapp(merged.whatsapp);
          setLogo(merged.logo);
          setFavicon(merged.favicon);
          applyBrandingToDocument(merged);
        } else {
          const fallback = withBusinessDefaults(getBusinessProfile(activeOrganizationId));
          setBusinessName(fallback.businessName);
          setRif(fallback.rif);
          setEmail(fallback.email);
          setAddress(fallback.address);
          setPhone(fallback.phone);
          setWhatsapp(fallback.whatsapp);
          setLogo(fallback.logo);
          setFavicon(fallback.favicon);
        }
      } catch {
        if (!alive) return;
        const fallback = withBusinessDefaults(getBusinessProfile(activeOrganizationId));
        setBusinessName(fallback.businessName);
        setRif(fallback.rif);
        setEmail(fallback.email);
        setAddress(fallback.address);
        setPhone(fallback.phone);
        setWhatsapp(fallback.whatsapp);
        setLogo(fallback.logo);
        setFavicon(fallback.favicon);
        setBusinessFeedback({
          tone: 'error',
          text: 'No se pudo cargar el perfil desde el servidor; se muestran los datos locales del negocio.'
        });
      } finally {
        if (alive) setIsLoadingBusiness(false);
      }
    })();

    return () => { alive = false; };
  }, [activeOrganizationId]);

  const clearBusinessFieldError = (field: string) => {
    setBusinessFieldErrors(prev => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const validateBusinessFields = (): Record<string, string> => {
    const errors: Record<string, string> = {};
    if (!businessName.trim() || businessName.trim().length < 2) {
      errors.businessName = 'Ingresa el nombre del negocio (mínimo 2 caracteres).';
    }
    if (!rif.trim() || !/^[JVGPE]-?\d{7,9}(-\d)?$/i.test(rif.trim())) {
      errors.rif = 'Formato fiscal inválido. Ejemplo válido: J-00000000-1.';
    }
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      errors.email = 'Ingresa un correo electrónico válido.';
    }
    if (!address.trim() || address.trim().length < 3) {
      errors.address = 'Ingresa la dirección fiscal del negocio.';
    }
    if (!phone.trim() || phone.replace(/\D/g, '').length < 7) {
      errors.phone = 'Ingresa un número de teléfono válido.';
    }
    if (whatsapp.trim() && whatsapp.replace(/\D/g, '').length < 7) {
      errors.whatsapp = 'Ingresa un número de WhatsApp válido.';
    }
    return errors;
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    clearBusinessFieldError('logo');
    const allowedTypes = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    if (!allowedTypes.includes(file.type.toLowerCase())) {
      setBusinessFieldErrors(prev => ({ ...prev, logo: 'Formato inválido. Sube una imagen PNG o JPG.' }));
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setBusinessFieldErrors(prev => ({ ...prev, logo: 'El logo no debe superar los 2 MB.' }));
      return;
    }

    setIsUploadingLogo(true);
    setBusinessFeedback(null);
    try {
      const publicUrl = await uploadBusinessAsset('logo', file);
      setLogo(publicUrl);
      showNotification('Logo cargado correctamente. Haz clic en Guardar para aplicarlo.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo subir el logo.';
      setBusinessFieldErrors(prev => ({ ...prev, logo: msg }));
    } finally {
      setIsUploadingLogo(false);
    }
  };

  const handleFaviconUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    clearBusinessFieldError('favicon');
    const allowedTypes = [
      'image/png',
      'image/jpeg',
      'image/jpg',
      'image/webp',
      'image/x-icon',
      'image/vnd.microsoft.icon',
      'image/svg+xml'
    ];
    if (!allowedTypes.includes(file.type.toLowerCase())) {
      setBusinessFieldErrors(prev => ({ ...prev, favicon: 'Usa formato PNG, JPG, ICO o SVG para el favicon.' }));
      return;
    }
    if (file.size > 512 * 1024) {
      setBusinessFieldErrors(prev => ({ ...prev, favicon: 'El favicon debe pesar máximo 512 KB.' }));
      return;
    }

    // Verificar proporción cuadrada para PNG/JPG
    if (file.type !== 'image/svg+xml' && file.type !== 'image/x-icon' && file.type !== 'image/vnd.microsoft.icon') {
      const isSquare = await new Promise<boolean>((resolve) => {
        const img = new Image();
        const objectUrl = URL.createObjectURL(file);
        img.onload = () => {
          URL.revokeObjectURL(objectUrl);
          resolve(Math.abs(img.naturalWidth - img.naturalHeight) <= 4);
        };
        img.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          resolve(true);
        };
        img.src = objectUrl;
      });
      if (!isSquare) {
        setBusinessFieldErrors(prev => ({
          ...prev,
          favicon: 'El favicon debe ser cuadrado (recomendado 64x64 px).'
        }));
        return;
      }
    }

    setIsUploadingFavicon(true);
    setBusinessFeedback(null);
    try {
      const publicUrl = await uploadBusinessAsset('favicon', file);
      setFavicon(publicUrl);
      showNotification('Favicon cargado correctamente. Haz clic en Guardar para aplicarlo.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo subir el favicon.';
      setBusinessFieldErrors(prev => ({ ...prev, favicon: msg }));
    } finally {
      setIsUploadingFavicon(false);
    }
  };

  const handleSaveBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingBusiness || isUploadingLogo || isUploadingFavicon) return;

    const errors = validateBusinessFields();
    setBusinessFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setBusinessFeedback({
        tone: 'error',
        text: 'Revisa los campos marcados antes de guardar la identidad del negocio.'
      });
      return;
    }

    setIsSavingBusiness(true);
    setBusinessFeedback(null);
    try {
      const payload = {
        businessName: businessName.trim(),
        rif: rif.trim().toUpperCase(),
        email: email.trim(),
        address: address.trim(),
        phone: phone.trim(),
        whatsapp: whatsapp.trim() || phone.trim(),
        slogan: getBusinessProfile(activeOrganizationId).slogan || DEFAULT_BUSINESS_PROFILE.slogan,
        logo,
        favicon
      };

      // Persistencia definitiva en Supabase (tabla organizations).
      const res = await authenticatedFetch('/api/business-profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || json?.success === false) {
        throw new Error(json?.error || 'No se pudo guardar en la base de datos.');
      }

      const savedData = withBusinessDefaults(json?.data || payload);
      savedData.logo = json?.data && 'logo' in json.data ? json.data.logo : payload.logo;
      savedData.favicon = json?.data && 'favicon' in json.data ? json.data.favicon : payload.favicon;

      // Actualizar caché del tenant activo, título, favicon y tienda pública al instante
      saveBusinessProfile(savedData, activeOrganizationId || savedData.organizationId);
      applyBrandingToDocument(savedData);

      setBusinessName(savedData.businessName);
      setRif(savedData.rif);
      setEmail(savedData.email);
      setAddress(savedData.address);
      setPhone(savedData.phone);
      setWhatsapp(savedData.whatsapp);
      setLogo(savedData.logo);
      setFavicon(savedData.favicon);

      const warnings: string[] = json?.warnings || [];
      if (warnings.length > 0) {
        setBusinessFeedback({ tone: 'info', text: warnings[0] });
        showNotification(`Identidad guardada. ${warnings[0]}`, 'info');
      } else {
        setBusinessFeedback({
          tone: 'success',
          text: 'Identidad y perfil de tienda guardados correctamente. Los cambios ya están activos en la tienda pública, pestaña del navegador y comprobantes.'
        });
        showNotification('Identidad y datos fiscales guardados y aplicados en todo el sistema.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al guardar el perfil del negocio.';
      setBusinessFeedback({ tone: 'error', text: msg });
      showNotification(msg, 'info');
    } finally {
      setIsSavingBusiness(false);
    }
  };

  // --- RATE MANAGEMENT STATE ---
  const [currentRate, setCurrentRate] = useState(() => {
    const rate = getActiveExchangeRate();
    return rate.toFixed(2).replace('.', ',');
  });
  const [rateInput, setRateInput] = useState(() => getActiveExchangeRate().toString());
  const [rateSource, setRateSource] = useState(() => localStorage.getItem('frenyer_bcv_rate_source') || 'BCV Oficial');
  const [rateDate, setRateDate] = useState(() => localStorage.getItem('frenyer_bcv_rate_date') || new Date().toISOString().split('T')[0]);
  const [autoUpdateBcv, setAutoUpdateBcv] = useState(() => {
    const pref = localStorage.getItem('frenyer_auto_update_bcv');
    return pref !== null ? pref === 'true' : true;
  });
  const [rateHistory, setRateHistory] = useState<RateRecord[]>([]);
  const [isConsultingBcv, setIsConsultingBcv] = useState(false);
  const [isFutureRateActive, setIsFutureRateActive] = useState(false);

  // Load real rate history on mount
  const loadRateHistory = async () => {
    try {
      const res = await authenticatedFetch('/api/exchange-rates/history');
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.data) && json.data.length > 0) {
          const mapped: RateRecord[] = json.data.map((r: any) => ({
            id: r.id ? `TAS-${r.id.slice(0, 4)}` : `TAS-${Date.now().toString().slice(-4)}`,
            date: r.observed_at ? new Date(r.observed_at).toLocaleDateString('es-VE') : 'Hoy',
            source: r.source === 'MANUAL' ? 'Manual / Interna' : r.is_future_rate ? 'BCV (Tasa Futura)' : 'BCV Oficial',
            rate: `Bs. ${Number(r.rate).toFixed(4)}`
          }));
          setRateHistory(mapped);
          return;
        }
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadRateHistory();
  }, []);

  const handleToggleAutoUpdate = (active: boolean) => {
    setAutoUpdateBcv(active);
    localStorage.setItem('frenyer_auto_update_bcv', active ? 'true' : 'false');
    showNotification(`Verificación automática ${active ? 'activada' : 'desactivada'}.`);
  };

  // --- SYSTEM PARAMETERS STATE ---
  const [mainCurrency, setMainCurrency] = useState('VES');
  const [stockAlert, setStockAlert] = useState(5);
  const [ticketFooter, setTicketFooter] = useState('¡Gracias por su compra!');
  const [defaultPrintFormat, setDefaultPrintFormat] = useState('ticket80');
  const [cashDrawerTrigger, setCashDrawerTrigger] = useState(true);
  const [headerMessage, setHeaderMessage] = useState('¡Gracias por su compra en Bella Vista!');

  useEffect(() => {
    const ps = getPrintSettings();
    setDefaultPrintFormat(ps.defaultFormat);
    setCashDrawerTrigger(ps.cashDrawerTrigger);
    setHeaderMessage(ps.headerMessage);
    setTicketFooter(ps.footerMessage);
    refreshPrintSettingsFromServer().then((s) => {
      setDefaultPrintFormat(s.defaultFormat);
      setCashDrawerTrigger(s.cashDrawerTrigger);
      setHeaderMessage(s.headerMessage);
      setTicketFooter(s.footerMessage);
    }).catch(() => {});
  }, []);

  // --- ASSOCIATED USERS & RBAC STATE ---
  const [users, setUsers] = useState<AssociatedUser[]>([]);
  const [isLoadingUsers, setIsLoadingUsers] = useState(false);
  const [userSearch, setUserSearch] = useState('');
  const [isAddUserModalOpen, setIsAddUserModalOpen] = useState(false);
  const [editingUserId, setEditingUserId] = useState<string | number | null>(null);

  // Add / Edit User Form State
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserRole, setNewUserRole] = useState<'Admin' | 'Manager' | 'Cashier' | 'Viewer'>('Cashier');
  const [newUserTitle, setNewUserTitle] = useState('Cajero Principal');
  const [newUserActive, setNewUserActive] = useState(true);
  const [newUserPermissions, setNewUserPermissions] = useState<string[]>(['ventas']);
  const [newUserPassword, setNewUserPassword] = useState('');
  const [showUserPassword, setShowUserPassword] = useState(false);
  const [isSavingUser, setIsSavingUser] = useState(false);

  // Alert/Notifications
  const [notification, setNotification] = useState<{ type: 'success' | 'info'; message: string } | null>(null);

  const showNotification = (message: string, type: 'success' | 'info' = 'success') => {
    setNotification({ type, message });
    setTimeout(() => setNotification(null), 3000);
  };

  const handleConsultBcv = async () => {
    setIsConsultingBcv(true);
    try {
      const res = await authenticatedFetch('/api/bcv/rates?refresh=true');
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.success === false) {
        showNotification(
          data?.error || 'No se pudo consultar el portal BCV en este momento.',
          'info'
        );
        return;
      }
      // La tasa efectiva puede ser la manual del día o la BCV certificada.
      const chosenRate = Number(data.appliedRate) || Number(data.usdRate) || 0;
      if (!Number.isFinite(chosenRate) || chosenRate <= 0) {
        showNotification('El servicio BCV no devolvió una tasa válida.', 'info');
        return;
      }
      const isManual = Boolean(data.isManual) || data.source === 'MANUAL';
      const isFuture = Boolean(data.bcvIsFutureApplied ?? data.isFutureApplied);
      const sourceLabel = isManual
        ? 'Tasa Manual Vigente'
        : isFuture
          ? 'BCV Oficial (Tasa Futura)'
          : 'BCV Oficial';

      setRateInput(chosenRate.toString());
      setActiveExchangeRate(chosenRate);
      setCurrentRate(chosenRate.toFixed(2).replace('.', ','));
      setRateSource(sourceLabel);
      setIsFutureRateActive(isManual ? Boolean(data.isFutureApplied) : isFuture);
      if (data.valueDate) setRateDate(data.valueDate);

      localStorage.setItem('frenyer_bcv_is_future', isFuture ? 'true' : 'false');
      localStorage.setItem('frenyer_bcv_rate_source', data.source || 'BCV');
      if (data.valueDate) localStorage.setItem('frenyer_bcv_rate_date', data.valueDate);

      window.dispatchEvent(new CustomEvent('frenyer:rate-changed', {
        detail: { rate: chosenRate, isFutureRate: isFuture, source: data.source || 'BCV' }
      }));

      await loadRateHistory();
      showNotification(
        isManual
          ? `Tasa manual vigente de la organización: Bs. ${chosenRate.toFixed(4)}${Number(data.bcvRate) > 0 ? ` (BCV: Bs. ${Number(data.bcvRate).toFixed(4)})` : ''}`
          : isFuture
            ? `Tasa futura detectada y grabada: Bs. ${chosenRate.toFixed(4)} (Fecha valor: ${data.valueDate})`
            : `Consulta realizada con éxito. Tasa oficial BCV: Bs. ${chosenRate.toFixed(4)}`
      );
    } catch {
      showNotification('Error de conexión al consultar el portal BCV.', 'info');
    } finally {
      setIsConsultingBcv(false);
    }
  };

  const handleSaveRate = async () => {
    const numericRate = parseFloat(rateInput.replace(',', '.'));
    if (!isNaN(numericRate) && numericRate > 0) {
      try {
        const res = await authenticatedFetch('/api/bcv/rates/manual', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rate: numericRate,
            valueDate: rateDate,
            notes: `Registro desde panel de Configuración (${rateSource})`
          })
        });

        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'No se pudo guardar la tasa en Supabase.');
        }
        const effective =
          Number(data.appliedRate) ||
          Number(data.certifiedRate?.appliedRate) ||
          Number(data.certifiedRate?.usdRate);
        if (!Number.isFinite(effective) || effective <= 0) {
          throw new Error('Supabase no devolvió una tasa certificada válida.');
        }
        setActiveExchangeRate(effective);
        setCurrentRate(effective.toFixed(2).replace('.', ','));
        setRateInput(effective.toString());
        setRateSource('Tasa Manual / Interna');
        localStorage.setItem('frenyer_bcv_rate', effective.toString());
        localStorage.setItem('frenyer_bcv_rate_date', rateDate);
        localStorage.setItem('frenyer_bcv_rate_source', 'MANUAL');

        window.dispatchEvent(new CustomEvent('frenyer:rate-changed', {
          detail: { rate: effective, isFutureRate: false, source: 'MANUAL' }
        }));

        await loadRateHistory();
        showNotification(`Nueva tasa de cambio guardada en base de datos: Bs. ${effective.toFixed(4)}`);
      } catch (error) {
        showNotification(
          error instanceof Error ? error.message : 'Error al guardar la tasa en Supabase.',
          'info'
        );
      }
    }
  };

  // --- ASSOCIATED USERS & RBAC FUNCTIONS ---
  const fetchUsers = async () => {
    if (!canManageUsers) {
      setUsers([]);
      setIsLoadingUsers(false);
      return;
    }
    setIsLoadingUsers(true);
    try {
      const res = await authenticatedFetch('/api/users');
      if (res.ok) {
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          setUsers(json.data);
        }
      }
    } catch (err) {
      console.warn('Aviso cargando usuarios asociados:', err);
    } finally {
      setIsLoadingUsers(false);
    }
  };

  useEffect(() => {
    if (!canManageUsers) {
      setUsers([]);
      setIsLoadingUsers(false);
      return;
    }
    fetchUsers();
  }, [canManageUsers]);

  useEffect(() => {
    if (!canManageUsers && activeTab === 'usuarios') {
      setActiveTab('negocio');
    }
  }, [canManageUsers, activeTab]);

  const handleRoleChange = (role: 'Admin' | 'Manager' | 'Cashier' | 'Viewer') => {
    setNewUserRole(role);
    if (role === 'Admin') {
      setNewUserPermissions(['ventas', 'inventario', 'finanzas', 'reportes', 'usuarios']);
      if (!newUserName) setNewUserTitle('Administrador General');
    } else if (role === 'Manager') {
      setNewUserPermissions(['ventas', 'inventario', 'reportes']);
      if (!newUserName) setNewUserTitle('Gerente de Operaciones');
    } else if (role === 'Cashier') {
      setNewUserPermissions(['ventas']);
      if (!newUserName) setNewUserTitle('Cajero Principal');
    } else if (role === 'Viewer') {
      setNewUserPermissions(['reportes']);
      if (!newUserName) setNewUserTitle('Auditor de Gestión');
    }
  };

  const togglePermission = (permKey: string) => {
    setNewUserPermissions(prev =>
      prev.includes(permKey) ? prev.filter(p => p !== permKey) : [...prev, permKey]
    );
  };

  const toggleUserStatus = async (id: string | number) => {
    try {
      const res = await authenticatedFetch(`/api/users/${id}/toggle-status`, { method: 'POST' });
      if (res.ok) {
        const json = await res.json();
        if (json.success) {
          setUsers(prev => prev.map(u => String(u.id) === String(id) ? { ...u, active: json.active } : u));
          showNotification(`Estado de usuario actualizado: ${json.active ? 'Activo' : 'Inactivo'}.`);
          return;
        }
      }
      throw new Error('No se pudo actualizar');
    } catch {
      showNotification('Error al alternar el estatus del usuario.', 'info');
    }
  };

  const handleDeleteUser = async (id: string | number) => {
    if (!window.confirm('¿Está seguro de que desea eliminar este usuario asociado?')) return;
    try {
      const res = await authenticatedFetch(`/api/users/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setUsers(prev => prev.filter(u => String(u.id) !== String(id)));
        showNotification('Usuario eliminado exitosamente.');
      } else {
        throw new Error('Error al eliminar');
      }
    } catch {
      showNotification('No se pudo eliminar el usuario.', 'info');
    }
  };

  const handleOpenAddUser = () => {
    setEditingUserId(null);
    setNewUserName('');
    setNewUserEmail('');
    setNewUserPassword('');
    setNewUserRole('Cashier');
    setNewUserTitle('Cajero Principal');
    setNewUserActive(true);
    setNewUserPermissions(['ventas']);
    setShowUserPassword(false);
    setIsAddUserModalOpen(true);
  };

  const handleOpenEditUser = (user: AssociatedUser) => {
    setEditingUserId(user.id);
    setNewUserName(user.name);
    setNewUserEmail(user.email);
    setNewUserPassword('');
    setShowUserPassword(false);
    setNewUserRole(normalizeRoleForUi(user.role));
    setNewUserTitle(user.title || '');
    setNewUserActive(user.active !== false);
    setNewUserPermissions(user.permissions && user.permissions.length > 0 ? user.permissions : ['ventas']);
    setIsAddUserModalOpen(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserName.trim() || !newUserEmail.trim()) {
      showNotification('Por favor ingrese el nombre y correo del usuario.', 'info');
      return;
    }

    setIsSavingUser(true);
    try {
      const payload: any = {
        name: newUserName.trim(),
        email: newUserEmail.trim(),
        full_name: newUserName.trim(),
        role: newUserRole,
        title: newUserTitle.trim(),
        active: newUserActive,
        permissions: newUserPermissions
      };
      if (newUserPassword.trim()) {
        payload.password = newUserPassword.trim();
      }

      if (editingUserId) {
        // Actualizar usuario existente
        const res = await authenticatedFetch(`/api/users/${editingUserId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) {
          await fetchUsers(); // Re-fetch
          showNotification(`Usuario ${newUserName} actualizado correctamente.`);
          setIsAddUserModalOpen(false);
        } else {
          showNotification(
            json?.error || (res.status === 401
              ? 'Tu sesión expiró. Vuelve a iniciar sesión para guardar los cambios.'
              : 'Error al actualizar usuario.'),
            'info'
          );
        }
      } else {
        // Crear nuevo usuario asociado
        const res = await authenticatedFetch('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, password: newUserPassword.trim() })
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) {
          await fetchUsers(); // Re-fetch
          showNotification(`Usuario ${newUserName} registrado exitosamente.`);
          setIsAddUserModalOpen(false);
        } else {
          showNotification(json?.error || 'Error al registrar usuario.', 'info');
        }
      }
    } catch {
      showNotification('Error de conexión al procesar el usuario.', 'info');
    } finally {
      setIsSavingUser(false);
    }
  };

  const filteredUsers = users.filter(
    u => (u.name || '').toLowerCase().includes(userSearch.toLowerCase()) || (u.email || '').toLowerCase().includes(userSearch.toLowerCase())
  );

  return (
    <div className="content m-root cfg-root">
      {/* Toast Notification */}
      {notification && (
        <div
          style={{
            position: 'fixed',
            top: 24,
            right: 24,
            background: notification.type === 'success' ? '#237d5f' : '#8b78e8',
            color: 'white',
            padding: '12px 20px',
            borderRadius: 8,
            boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
            zIndex: 1000,
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: 8
          }}
        >
          <CheckCircle size={16} />
          {notification.message}
        </div>
      )}

      {/* Page Header exactly as Image 1 */}
      <div className="page-head" style={{ marginBottom: 12 }}>
        <div>
          <h1 style={{ fontWeight: 700, fontSize: 24, color: 'var(--text)' }}>
            Configuración de la empresa
          </h1>
          <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
            Administración general de negocio, perfil personal y usuarios asociados
          </p>
        </div>

        {/* Tasa USD Display on top-right header */}
      </div>

      {/* Tabs Menu */}
      <div className="config-tabs">
        <button
          onClick={() => setActiveTab('negocio')}
          className={`config-tab-btn ${activeTab === 'negocio' ? 'active' : ''}`}
        >
          Negocio
        </button>
        <button
          onClick={() => {
            setActiveTab('almacen');
            loadBranches();
          }}
          className={`config-tab-btn ${activeTab === 'almacen' ? 'active' : ''}`}
        >
          Almacén
        </button>
        {canManageUsers && (
          <button
            onClick={() => setActiveTab('usuarios')}
            className={`config-tab-btn ${activeTab === 'usuarios' ? 'active' : ''}`}
          >
            Usuarios asociados
          </button>
        )}
        <button
          onClick={() => {
            setActiveTab('auditoria');
            loadAuditAccounts();
          }}
          className={`config-tab-btn ${activeTab === 'auditoria' ? 'active' : ''}`}
        >
          Auditoría
        </button>
        <button
          onClick={() => setActiveTab('respaldo')}
          className={`config-tab-btn ${activeTab === 'respaldo' ? 'active' : ''}`}
        >
          Respaldo
        </button>
      </div>

      {activeTab === 'negocio' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Section 1: Identidad y datos fiscales */}
          <Card>
            <form onSubmit={handleSaveBusiness} noValidate>
              <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>
                    Identidad y datos fiscales
                  </h3>
                  <span className="muted small">
                    Se usan en facturas, tickets y en la tienda pública
                  </span>
                </div>
                {isLoadingBusiness && (
                  <span className="muted small" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                    <RefreshCw size={13} className="animate-spin" /> Cargando perfil activo...
                  </span>
                )}
              </div>

              {businessFeedback && (
                <div
                  role="status"
                  style={{
                    marginBottom: 16,
                    padding: '10px 14px',
                    borderRadius: 10,
                    fontSize: 12.5,
                    fontWeight: 600,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    border:
                      businessFeedback.tone === 'success'
                        ? '1px solid #bbf7d0'
                        : businessFeedback.tone === 'error'
                        ? '1px solid #fecaca'
                        : '1px solid #ddd6fe',
                    background:
                      businessFeedback.tone === 'success'
                        ? '#f0fdf4'
                        : businessFeedback.tone === 'error'
                        ? '#fef2f2'
                        : '#f5f3ff',
                    color:
                      businessFeedback.tone === 'success'
                        ? '#15803d'
                        : businessFeedback.tone === 'error'
                        ? '#b91c1c'
                        : '#5b21b6'
                  }}
                >
                  {businessFeedback.tone === 'error' ? <AlertTriangle size={16} /> : <CheckCircle size={16} />}
                  <span>{businessFeedback.text}</span>
                </div>
              )}

              <div className="form-grid" style={{ opacity: isLoadingBusiness ? 0.65 : 1, transition: 'opacity 0.15s ease' }}>
                <div className="field full">
                  <label htmlFor="cfg-business-name">Nombre del negocio *</label>
                  <input
                    id="cfg-business-name"
                    className="input"
                    value={businessName}
                    onChange={(e) => {
                      setBusinessName(e.target.value);
                      clearBusinessFieldError('businessName');
                    }}
                    placeholder={DEFAULT_BUSINESS_PROFILE.businessName}
                    disabled={isLoadingBusiness}
                    required
                  />
                  {businessFieldErrors.businessName && (
                    <span style={{ color: '#dc2626', fontSize: 11.5, fontWeight: 600 }}>
                      {businessFieldErrors.businessName}
                    </span>
                  )}
                </div>

                <div className="field">
                  <label htmlFor="cfg-business-rif">RIF *</label>
                  <input
                    id="cfg-business-rif"
                    className="input"
                    value={rif}
                    onChange={(e) => {
                      setRif(e.target.value.toUpperCase());
                      clearBusinessFieldError('rif');
                    }}
                    placeholder={DEFAULT_BUSINESS_PROFILE.rif}
                    disabled={isLoadingBusiness}
                    required
                  />
                  {businessFieldErrors.rif && (
                    <span style={{ color: '#dc2626', fontSize: 11.5, fontWeight: 600 }}>
                      {businessFieldErrors.rif}
                    </span>
                  )}
                </div>

                <div className="field">
                  <label htmlFor="cfg-business-email">Correo *</label>
                  <input
                    id="cfg-business-email"
                    type="email"
                    className="input"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      clearBusinessFieldError('email');
                    }}
                    placeholder={DEFAULT_BUSINESS_PROFILE.email}
                    disabled={isLoadingBusiness}
                    required
                  />
                  {businessFieldErrors.email && (
                    <span style={{ color: '#dc2626', fontSize: 11.5, fontWeight: 600 }}>
                      {businessFieldErrors.email}
                    </span>
                  )}
                </div>

                <div className="field full">
                  <label htmlFor="cfg-business-address">Dirección fiscal *</label>
                  <textarea
                    id="cfg-business-address"
                    className="input"
                    style={{ height: 80, padding: 12, resize: 'vertical' }}
                    value={address}
                    onChange={(e) => {
                      setAddress(e.target.value);
                      clearBusinessFieldError('address');
                    }}
                    placeholder={DEFAULT_BUSINESS_PROFILE.address}
                    disabled={isLoadingBusiness}
                    required
                  />
                  {businessFieldErrors.address && (
                    <span style={{ color: '#dc2626', fontSize: 11.5, fontWeight: 600 }}>
                      {businessFieldErrors.address}
                    </span>
                  )}
                </div>

                <div className="field">
                  <label htmlFor="cfg-business-phone">Teléfono *</label>
                  <input
                    id="cfg-business-phone"
                    className="input"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      clearBusinessFieldError('phone');
                    }}
                    placeholder={DEFAULT_BUSINESS_PROFILE.phone}
                    disabled={isLoadingBusiness}
                    required
                  />
                  {businessFieldErrors.phone && (
                    <span style={{ color: '#dc2626', fontSize: 11.5, fontWeight: 600 }}>
                      {businessFieldErrors.phone}
                    </span>
                  )}
                </div>

                <div className="field">
                  <label htmlFor="cfg-business-whatsapp">WhatsApp</label>
                  <input
                    id="cfg-business-whatsapp"
                    className="input"
                    value={whatsapp}
                    onChange={(e) => {
                      setWhatsapp(e.target.value);
                      clearBusinessFieldError('whatsapp');
                    }}
                    placeholder={`Ej: ${DEFAULT_BUSINESS_PROFILE.whatsapp}`}
                    disabled={isLoadingBusiness}
                  />
                  {businessFieldErrors.whatsapp && (
                    <span style={{ color: '#dc2626', fontSize: 11.5, fontWeight: 600 }}>
                      {businessFieldErrors.whatsapp}
                    </span>
                  )}
                </div>

                {/* Logo upload slot */}
                <div className="field">
                  <label>Logo</label>
                  <div className="upload-slot" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <div className="preview-box" style={{ width: 64, height: 64, border: '1px solid var(--border)', borderRadius: 10, display: 'grid', placeItems: 'center', overflow: 'hidden', background: '#fafbfc', flexShrink: 0 }}>
                      {logo ? (
                        <img src={logo} alt="Logo del negocio" referrerPolicy="no-referrer" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                      ) : (
                        <span className="muted" style={{ fontSize: 11 }}>Logo</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        id="logo-upload-input"
                        style={{ display: 'none' }}
                        onChange={handleLogoUpload}
                      />
                      <Button
                        type="button"
                        variant="primary"
                        disabled={isUploadingLogo || isLoadingBusiness}
                        style={{ background: 'var(--brand-accent)', color: '#111827', borderColor: '#FDF06F', minHeight: 36, fontSize: 12, fontWeight: 800 }}
                        onClick={() => document.getElementById('logo-upload-input')?.click()}
                      >
                        <Upload size={13} /> {isUploadingLogo ? 'Subiendo...' : logo ? 'Cambiar imagen' : 'Subir imagen'}
                      </Button>
                      {logo && (
                        <button
                          type="button"
                          onClick={() => {
                            setLogo(null);
                            clearBusinessFieldError('logo');
                          }}
                          style={{ background: 'transparent', border: 'none', color: '#DC2626', fontSize: 12, fontWeight: 600, cursor: 'pointer', textAlign: 'left', padding: '4px 0', minHeight: 28 }}
                        >
                          Quitar imagen
                        </button>
                      )}
                    </div>
                  </div>
                  {businessFieldErrors.logo && (
                    <span style={{ color: '#dc2626', fontSize: 11.5, fontWeight: 600 }}>
                      {businessFieldErrors.logo}
                    </span>
                  )}
                  <span className="muted small" style={{ fontSize: 11, marginTop: 4 }}>
                    Se usa en facturas, tickets y en la tienda pública. PNG o JPG (máx. 2 MB).
                  </span>
                </div>

                {/* Favicon upload slot */}
                <div className="field">
                  <label>Favicon</label>
                  <div className="upload-slot" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <div className="preview-box" style={{ width: 48, height: 48, border: '1px solid var(--border)', borderRadius: 10, display: 'grid', placeItems: 'center', overflow: 'hidden', background: '#fafbfc', flexShrink: 0 }}>
                      {favicon ? (
                        <img src={favicon} alt="Favicon del navegador" referrerPolicy="no-referrer" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
                      ) : (
                        <span className="muted" style={{ fontSize: 11 }}>64x64</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/x-icon,image/svg+xml"
                        id="favicon-upload-input"
                        style={{ display: 'none' }}
                        onChange={handleFaviconUpload}
                      />
                      <Button
                        type="button"
                        variant="primary"
                        disabled={isUploadingFavicon || isLoadingBusiness}
                        style={{ background: 'var(--brand-accent)', color: '#111827', borderColor: '#FDF06F', minHeight: 36, fontSize: 12, fontWeight: 800 }}
                        onClick={() => document.getElementById('favicon-upload-input')?.click()}
                      >
                        <Upload size={13} /> {isUploadingFavicon ? 'Subiendo...' : favicon ? 'Cambiar ícono' : 'Subir ícono'}
                      </Button>
                      {favicon && (
                        <button
                          type="button"
                          onClick={() => {
                            setFavicon(null);
                            clearBusinessFieldError('favicon');
                          }}
                          style={{ background: 'transparent', border: 'none', color: '#DC2626', fontSize: 12, fontWeight: 600, cursor: 'pointer', textAlign: 'left', padding: '4px 0', minHeight: 28 }}
                        >
                          Quitar ícono
                        </button>
                      )}
                    </div>
                  </div>
                  {businessFieldErrors.favicon && (
                    <span style={{ color: '#dc2626', fontSize: 11.5, fontWeight: 600 }}>
                      {businessFieldErrors.favicon}
                    </span>
                  )}
                  <span className="muted small" style={{ fontSize: 11, marginTop: 4 }}>
                    Ícono cuadrado de 64x64 px para la pestaña del navegador (máx. 512 KB).
                  </span>
                </div>
              </div>

              <div style={{ marginTop: 24, display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 10 }}>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={isSavingBusiness || isLoadingBusiness || isUploadingLogo || isUploadingFavicon}
                  style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 42, padding: '0 22px' }}
                >
                  <Save size={16} /> {isSavingBusiness ? 'Guardando...' : 'Guardar'}
                </Button>
              </div>
            </form>
          </Card>

          {/* Section 2: Tasa de Cambio Diaria */}
          <div>
            {/* Dark Blue Active Rate Card */}
            <div className="rate-display-card" style={{ backgroundColor: '#111827' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="rate-badge active">
                    <TrendingUp size={11} /> Tasa Activa en Ventas
                  </span>
                  <span className="rate-badge">
                    {rateSource}
                  </span>
                  {isFutureRateActive && (
                    <span
                      style={{
                        background: '#fef3c7',
                        color: '#92400e',
                        fontSize: 10,
                        fontWeight: 800,
                        padding: '1px 8px',
                        borderRadius: 4
                      }}
                    >
                      TASA FUTURA APLICADA
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 28, fontWeight: 800, marginTop: 4, display: 'flex', alignItems: 'baseline', gap: 4 }}>
                  Bs. {currentRate} <span style={{ fontSize: 13, fontWeight: 500, opacity: 0.8 }}>/1USD</span>
                </div>
                <span className="muted" style={{ fontSize: 11, color: '#94a3b8' }}>
                  🕒 Vigencia: {rateDate} • Origen: {rateSource}
                </span>
              </div>
              
              <Button
                style={{
                  background: 'rgba(255, 255, 255, 0.15)',
                  borderColor: 'rgba(255,255,255,0.3)',
                  color: 'white',
                  fontSize: 12
                }}
                disabled={isConsultingBcv}
                onClick={handleConsultBcv}
              >
                <RefreshCw size={14} className={isConsultingBcv ? 'animate-spin' : ''} /> {isConsultingBcv ? 'Consultando BCV...' : 'Consultar BCV Oficial'}
              </Button>
            </div>

            {/* Daily Exchange Rate update form */}
            <Card>
              <div style={{ marginBottom: 16, display: 'flex', gap: 8, alignItems: 'center' }}>
                <Coins size={18} className="muted" style={{ color: 'var(--brand-500)' }} />
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
                  Actualizar Tasa de Cambio Diaria
                </h3>
              </div>
              <span className="muted small" style={{ display: 'block', marginBottom: 16 }}>
                Esta tasa se almacena en la base de datos y se utiliza automáticamente para convertir precios de USD a VES en las ventas.
              </span>

              <div className="form-grid">
                <div className="field">
                  <label>Tasa (Bs. por 1 USD) *</label>
                  <input
                    className="input"
                    value={rateInput}
                    onChange={(e) => setRateInput(e.target.value)}
                  />
                </div>

                <div className="field">
                  <label>Origen / Fuente</label>
                  <select
                    className="input"
                    value={rateSource}
                    onChange={(e) => setRateSource(e.target.value)}
                  >
                    <option value="Tasa Manual / Interna">Tasa Manual / Interna</option>
                    <option value="BCV Oficial">BCV Oficial</option>
                    <option value="Tasa de Mercado">Tasa de Mercado (Paralelo)</option>
                  </select>
                </div>

                <div className="field">
                  <label>Fecha de Vigencia</label>
                  <input
                    type="date"
                    className="input"
                    value={rateDate}
                    onChange={(e) => setRateDate(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 20, flexWrap: 'wrap', gap: 12 }}>
                <span className="muted small" style={{ color: '#237d5f', display: 'flex', alignItems: 'center', gap: 6 }}>
                  ✔ Los cálculos de ventas usarán la tasa guardada inmediatamente.
                </span>
                <Button variant="primary" onClick={handleSaveRate}>
                  <Save size={15} /> Guardar en Base de Datos
                </Button>
              </div>
            </Card>

            {/* Historical logs of exchange rates */}
            <Card className="spaced">
              <span className="muted small" style={{ textTransform: 'uppercase', fontWeight: 700, fontSize: 11, letterSpacing: '0.06em', display: 'block', marginBottom: 12 }}>
                ⏳ HISTORIAL DE TASAS REGISTRADAS
              </span>
              
              {rateHistory.length === 0 ? (
                <div className="empty" style={{ padding: '24px 0', fontSize: 12 }}>
                  No hay historial previo registrado.
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="table" style={{ fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th>ID Registro</th>
                        <th>Fecha Vigencia</th>
                        <th>Origen / Fuente</th>
                        <th className="num">Tasa Registrada</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rateHistory.map((item) => (
                        <tr key={item.id}>
                          <td><b>{item.id}</b></td>
                          <td>{item.date}</td>
                          <td>{item.source}</td>
                          <td className="num" style={{ fontWeight: 700, color: 'var(--brand-700)' }}>
                            {item.rate}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            {/* Auto update toggle card */}
            <Card className="spaced">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h3 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 700 }}>
                    Actualización automática de Tasa BCV
                  </h3>
                  <span className="muted small">
                    Comprueba periódicamente el sitio del BCV y aplica ajustes automáticos si la tasa oficial se incrementa.
                  </span>
                </div>

                {/* Switched toggle */}
                <div className="switch-container" onClick={() => handleToggleAutoUpdate(!autoUpdateBcv)}>
                  <div className={`switch-track ${autoUpdateBcv ? 'active' : ''}`}>
                    <div className="switch-thumb" />
                  </div>
                </div>
              </div>
            </Card>
          </div>

          {/* Section 3: Parámetros del sistema (Image 3) */}
          <Card>
            <div style={{ marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>
                Parámetros del sistema
              </h3>
              <span className="muted small">
                Moneda, alertas de inventario y plantilla de ticket
              </span>
            </div>

            <div className="form-grid">
              <div className="field">
                <label>Moneda principal</label>
                <select
                  className="input"
                  value={mainCurrency}
                  onChange={(e) => setMainCurrency(e.target.value)}
                >
                  <option value="VES">Bolívares (VES)</option>
                  <option value="USD">Dólar (USD)</option>
                </select>
              </div>

              <div className="field">
                <label>Alerta de stock global</label>
                <input
                  type="number"
                  className="input"
                  value={stockAlert}
                  onChange={(e) => setStockAlert(parseInt(e.target.value) || 0)}
                />
              </div>

            </div>
          </Card>

          {/* Section 4: Impresion, tickets y perifericos */}
          <Card>
            <div style={{ marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Printer size={18} /> IMPRESIÓN, TICKETS Y PERIFÉRICOS
              </h3>
              <span className="muted small">
                Defina el formato por defecto de los comprobantes y administre las impresoras de tickets conectadas.
              </span>
            </div>

            <div className="form-grid">
              <div className="field">
                <label>FORMATO DE COMPROBANTE POR DEFECTO</label>
                <select
                  className="input"
                  value={defaultPrintFormat}
                  onChange={(e) => setDefaultPrintFormat(e.target.value)}
                >
                  <option value="ticket58">Ticket Térmico (58mm - Compacto)</option>
                  <option value="ticket80">Ticket Térmico (80mm - Estándar)</option>
                  <option value="carta">Documento Carta (Para cotizaciones)</option>
                  <option value="pdf">Descargar PDF Automatizado</option>
                </select>
              </div>

              <div className="field" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <label style={{ margin: 0 }}>Disparo de Cajón Monedero</label>
                  <span className="muted small" style={{ display: 'block', marginTop: 2 }}>
                    Envía la señal de apertura de gaveta automáticamente al imprimir comprobante.
                  </span>
                </div>
                <div className="switch-container" onClick={() => setCashDrawerTrigger(!cashDrawerTrigger)}>
                  <div className={`switch-track ${cashDrawerTrigger ? 'active' : ''}`}>
                    <div className="switch-thumb" />
                  </div>
                </div>
              </div>

              <div className="field">
                <label>MENSAJE DE ENCABEZADO / BIENVENIDA</label>
                <input
                  className="input"
                  value={headerMessage}
                  onChange={(e) => setHeaderMessage(e.target.value)}
                  placeholder="¡Gracias por su compra en Bella Vista!"
                />
              </div>

              <div className="field">
                <label>GARANTÍA / TÉRMINOS DE COMPRA (PIE)</label>
                <input
                  className="input"
                  value={ticketFooter}
                  onChange={(e) => setTicketFooter(e.target.value)}
                  placeholder="Conserve su ticket para cambios dentro de las 48 horas."
                />
              </div>
            </div>

            <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
              <div style={{ marginBottom: 10 }}>
                <h4 style={{ margin: 0, fontSize: 14, fontWeight: 700 }}>HARDWARE E IMPRESORAS TÉRMICAS</h4>
                <span className="muted small">
                  Haga clic en "Buscar Impresoras" para escanear dispositivos térmicos USB, LAN o Bluetooth en la red local.
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button type="button" variant="primary" style={{ display: 'flex', alignItems: 'center', gap: 6, height: 36, padding: '0 16px' }}>
                  <Printer size={14} /> Buscar Impresoras
                </Button>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
              <Button type="button" variant="primary" style={{ display: 'flex', alignItems: 'center', gap: 6, height: 40, padding: '0 20px' }} onClick={async () => {
                const updated = savePrintSettings({
                  defaultFormat: defaultPrintFormat as any,
                  cashDrawerTrigger,
                  headerMessage,
                  footerMessage: ticketFooter
                });
                try {
                  await authenticatedFetch('/api/print-settings', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(updated)
                  });
                } catch {}
                alert('Configuración de impresión guardada.');
              }}>
                <Save size={16} /> Guardar configuración de impresión
              </Button>
            </div>
          </Card>

        </div>
      )}

      {/* Tab: Almacén y Sedes (Matching Image 2) */}
      {activeTab === 'almacen' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Métodos de entrega habilitados */}
          <Card>
            <div style={{ marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700 }}>Métodos de entrega</h3>
              <span className="muted small">Habilita los métodos disponibles en la tienda y en los pedidos.</span>
            </div>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={deliveryRetiroEnabled}
                  onChange={(e) => setDeliveryRetiroEnabled(e.target.checked)}
                />
                Retiro en tienda
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={deliveryDomicilioEnabled}
                  onChange={(e) => setDeliveryDomicilioEnabled(e.target.checked)}
                />
                Entrega a Domicilio
              </label>
            </div>
          </Card>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
              <div style={{ color: '#0066f5', marginTop: 2 }}>
                <MapPin size={22} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a', letterSpacing: '-0.01em' }}>
                    SEDES Y TERMINALES (PUNTOS DE VENTA)
                  </h2>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={loadBranches}
                disabled={isBranchesLoading}
                style={{
                  background: '#f8fafc',
                  color: '#475569',
                  border: '1px solid #cbd5e1',
                  borderRadius: 8,
                  padding: '8px 14px',
                  fontSize: 12,
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  cursor: 'pointer'
                }}
                title="Sincronizar sedes en tiempo real desde Supabase"
              >
                <RefreshCw size={14} className={isBranchesLoading ? 'animate-spin' : ''} /> Sincronizar
              </button>

              <button
                onClick={handleOpenNewBranch}
                style={{
                  background: 'var(--brand-500)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: 8,
                  padding: '8px 18px',
                  fontSize: 13,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  cursor: 'pointer',
                  boxShadow: '0 1px 2px rgba(0,0,0,0.05)'
                }}
              >
                <Plus size={16} strokeWidth={2.5} /> Agregar Sede
              </button>
            </div>
          </div>

          {/* Cards Grid matching Image 2 */}
          {isBranchesLoading ? (
            <div style={{ padding: '60px 20px', textAlign: 'center', color: '#64748b' }}>
              <RefreshCw size={24} style={{ animation: 'spin 1s linear infinite', margin: '0 auto 8px auto' }} />
              <span>Cargando sedes y almacenes...</span>
            </div>
          ) : branches.length === 0 ? (
            <Card>
              <div style={{ textAlign: 'center', padding: '40px 20px', color: '#64748b' }}>
                <MapPin size={36} style={{ color: '#94a3b8', margin: '0 auto 12px auto' }} />
                <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700, color: '#1e293b' }}>
                  No hay sedes o almacenes registrados
                </h3>
                <p style={{ margin: '6px 0 16px 0', fontSize: 13, color: '#64748b' }}>
                  Comienza agregando tu primera sucursal física o almacén de inventario.
                </p>
                <button
                  onClick={handleOpenNewBranch}
                  style={{
                    background: 'var(--brand-500)',
                    color: '#fff',
                    border: 'none',
                    borderRadius: 8,
                    padding: '8px 18px',
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  + Agregar Sede
                </button>
              </div>
            </Card>
          ) : (
            <div
              className="cfg-branches-grid"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(440px, 1fr))',
                gap: 16
              }}
            >
              {branches.map((b) => (
                <div
                  key={b.id || b.code}
                  style={{
                    background: '#fff',
                    borderRadius: 12,
                    border: '1px solid #e2e8f0',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
                    padding: '16px 18px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: 12,
                    transition: 'all 0.15s ease'
                  }}
                >
                  {/* Top: Code & Badge */}
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <span style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                        {b.code}
                      </span>
                      <span
                        style={{
                          background: b.status === 'Deshabilitada' ? '#f1f5f9' : '#e0f2fe',
                          color: b.status === 'Deshabilitada' ? '#64748b' : '#0284c7',
                          padding: '3px 10px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 700
                        }}
                      >
                        {b.status || 'Habilitada'}
                      </span>
                    </div>

                    {/* Sede Name */}
                    <h3 style={{ margin: '2px 0 6px 0', fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                      {b.name}
                    </h3>

                    {/* Address */}
                    {b.address && (
                      <p style={{ margin: '0 0 6px 0', fontSize: 12, color: '#64748b', lineHeight: 1.4 }}>
                        {b.address}
                      </p>
                    )}

                    {/* Phone */}
                    {b.phone && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#475569' }}>
                        <span style={{ color: '#DC2626', display: 'flex', alignItems: 'center' }}>
                          <Phone size={13} fill="#DC2626" />
                        </span>
                        <span style={{ fontWeight: 500 }}>{b.phone}</span>
                      </div>
                    )}
                  </div>

                  {/* Divider and Footer */}
                  <div
                    style={{
                      borderTop: '1px solid #f1f5f9',
                      paddingTop: 12,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}
                  >
                    {/* Gestionar Cajas */}
                    <button
                      type="button"
                      onClick={() => {
                        setManagingBranchCajas(b);
                        setNewCajasCount(b.cash_registers || 0);
                      }}
                      style={{
                        background: '#f8fafc',
                        border: '1px solid #e2e8f0',
                        borderRadius: 6,
                        padding: '6px 12px',
                        fontSize: 12,
                        fontWeight: 700,
                        color: '#0284c7',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        cursor: 'pointer'
                      }}
                    >
                      <Monitor size={14} style={{ color: '#0284c7' }} />
                      Gestionar Cajas ({b.cash_registers || 0})
                    </button>

                    {/* Action icons */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => handleOpenEditBranch(b)}
                        title="Editar Sede"
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#64748b',
                          cursor: 'pointer',
                          padding: 5,
                          borderRadius: 6,
                          display: 'grid',
                          placeItems: 'center'
                        }}
                      >
                        <Edit2 size={16} />
                      </button>

                      <Button
                        type="button"
                        variant="danger"
                        className="btn-icon danger-subtle"
                        onClick={() => setBranchToDelete(b)}
                        title="Eliminar Sede"
                        aria-label={`Eliminar sede ${b.name}`}
                      >
                        <Trash2 size={16} />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Modal Crear / Editar Sede (Image 1) */}
          {isBranchModalOpen && (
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
                zIndex: 1100,
                padding: 16
              }}
            >
              <div
                className="card"
                style={{
                  width: '100%',
                  maxWidth: 480,
                  padding: 0,
                  background: '#fff',
                  borderRadius: 12,
                  overflow: 'hidden',
                  boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
                  border: '1px solid #e2e8f0'
                }}
              >
                {/* Header */}
                <div
                  style={{
                    padding: '18px 24px',
                    borderBottom: '1px solid #e2e8f0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    background: '#f8fafc'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 8,
                        background: '#eff6ff',
                        color: '#0066f5',
                        display: 'grid',
                        placeItems: 'center'
                      }}
                    >
                      <MapPin size={18} />
                    </div>
                    <div>
                      <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a' }}>
                        {editingBranch ? 'Editar Sede o Almacén' : 'Nueva Sede'}
                      </h3>
                      <span style={{ fontSize: 12, color: '#64748b' }}>
                        Complete la información de la sede física o almacén
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => setIsBranchModalOpen(false)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#64748b',
                      cursor: 'pointer',
                      padding: 4
                    }}
                  >
                    <X size={20} />
                  </button>
                </div>

                {/* Form */}
                <form onSubmit={handleSaveBranch} style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 6 }}>
                        Código de la Sede
                      </label>
                      <input
                        className="input"
                        value={branchCode}
                        onChange={(e) => setBranchCode(e.target.value)}
                        placeholder="Ej. SUC-05"
                        style={{ fontWeight: 600 }}
                        required
                      />
                    </div>

                    <div>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 6 }}>
                        Estado
                      </label>
                      <select
                        className="input"
                        value={branchStatus}
                        onChange={(e) => setBranchStatus(e.target.value as 'Habilitada' | 'Deshabilitada')}
                        style={{ fontWeight: 600 }}
                      >
                        <option value="Habilitada">Habilitada</option>
                        <option value="Deshabilitada">Deshabilitada</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 6 }}>
                      Nombre de la Sede o Almacén *
                    </label>
                    <input
                      className="input"
                      value={branchName}
                      onChange={(e) => setBranchName(e.target.value)}
                      placeholder="Ej: Sede Principal, Almacén Central..."
                      autoFocus
                      required
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 6 }}>
                      Dirección física
                    </label>
                    <input
                      className="input"
                      value={branchAddress}
                      onChange={(e) => setBranchAddress(e.target.value)}
                      placeholder="Ej: Carrera 7, Calle 20, Local 3..."
                    />
                  </div>

                  <div>
                    <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 6 }}>
                      Teléfono de contacto
                    </label>
                    <input
                      className="input"
                      value={branchPhone}
                      onChange={(e) => setBranchPhone(e.target.value)}
                      placeholder="Ej: 0412-5000101"
                    />
                  </div>

                  {/* Buttons */}
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 12, paddingTop: 16, borderTop: '1px solid #e2e8f0' }}>
                    <button
                      type="button"
                      onClick={() => setIsBranchModalOpen(false)}
                      style={{
                        height: 38,
                        padding: '0 16px',
                        borderRadius: 8,
                        border: '1px solid #cbd5e1',
                        background: '#fff',
                        fontSize: 13,
                        fontWeight: 600,
                        color: '#475569',
                        cursor: 'pointer'
                      }}
                    >
                      Cancelar
                    </button>

                    <button
                      type="submit"
                      disabled={isSavingBranch}
                      style={{
                        height: 38,
                        padding: '0 20px',
                        borderRadius: 8,
                        border: 'none',
                        background: 'var(--brand-500)',
                        color: '#fff',
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: isSavingBranch ? 'wait' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        boxShadow: '0 1px 2px rgba(0,0,0,0.1)'
                      }}
                    >
                      {isSavingBranch ? (
                        <>
                          <RefreshCw size={14} className="animate-spin" /> Guardando...
                        </>
                      ) : (
                        <>
                          <Check size={16} /> {editingBranch ? 'Actualizar Sede' : 'Guardar Sede'}
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Modal Confirmar Eliminación de Sede */}
          {branchToDelete && (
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
                zIndex: 1100,
                padding: 16
              }}
            >
              <div
                className="card"
                style={{
                  width: '100%',
                  maxWidth: 420,
                  padding: 0,
                  background: '#fff',
                  borderRadius: 12,
                  overflow: 'hidden',
                  boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)'
                }}
              >
                <div style={{ padding: '16px 20px', background: '#dc2626', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <AlertTriangle size={18} />
                    <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: '#fff' }}>
                      Eliminar Sede / Almacén
                    </h3>
                  </div>
                  <button
                    onClick={() => setBranchToDelete(null)}
                    style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer' }}
                  >
                    <X size={18} />
                  </button>
                </div>
                <div style={{ padding: 20 }}>
                  <p style={{ margin: 0, fontSize: 14, color: '#334155', lineHeight: 1.5 }}>
                    ¿Está seguro de que desea eliminar la sede <b>{branchToDelete.name}</b> ({branchToDelete.code})? Esta acción no se puede deshacer.
                  </p>
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
                    <button
                      type="button"
                      onClick={() => setBranchToDelete(null)}
                      style={{ height: 36, padding: '0 14px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                    >
                      Cancelar
                    </button>
                    <Button
                      type="button"
                      variant="danger"
                      onClick={handleDeleteBranchConfirm}
                      style={{ height: 36, padding: '0 16px', fontSize: 12, fontWeight: 700 }}
                    >
                      Sí, Eliminar
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Modal Gestionar Cajas */}
          {managingBranchCajas && (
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
                zIndex: 1100,
                padding: 16
              }}
            >
              <div
                className="card"
                style={{
                  width: '100%',
                  maxWidth: 420,
                  padding: 0,
                  background: '#fff',
                  borderRadius: 12,
                  overflow: 'hidden',
                  boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)'
                }}
              >
                <div style={{ padding: '16px 20px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Monitor size={18} style={{ color: '#0284c7' }} />
                    <h3 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: '#0f172a' }}>
                      Gestionar Cajas / Terminales POS
                    </h3>
                  </div>
                  <button
                    onClick={() => setManagingBranchCajas(null)}
                    style={{ background: 'transparent', border: 'none', color: '#64748b', cursor: 'pointer' }}
                  >
                    <X size={18} />
                  </button>
                </div>
                <div style={{ padding: 20 }}>
                  <p style={{ margin: '0 0 16px 0', fontSize: 13, color: '#64748b' }}>
                    Defina la cantidad de cajas de cobro o terminales autorizados para <b>{managingBranchCajas.name}</b>:
                  </p>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'center', margin: '16px 0' }}>
                    <button
                      type="button"
                      onClick={() => setNewCajasCount(Math.max(0, newCajasCount - 1))}
                      style={{ width: 36, height: 36, borderRadius: 8, border: '1px solid #cbd5e1', background: '#f8fafc', fontSize: 18, fontWeight: 700, cursor: 'pointer' }}
                    >
                      -
                    </button>
                    <input
                      type="number"
                      className="input"
                      style={{ width: 100, textAlign: 'center', fontSize: 18, fontWeight: 800 }}
                      value={newCajasCount}
                      onChange={(e) => setNewCajasCount(Math.max(0, parseInt(e.target.value) || 0))}
                      min={0}
                    />
                    <button
                      type="button"
                      onClick={() => setNewCajasCount(newCajasCount + 1)}
                      style={{ width: 36, height: 36, borderRadius: 8, border: '1px solid #cbd5e1', background: '#f8fafc', fontSize: 18, fontWeight: 700, cursor: 'pointer' }}
                    >
                      +
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20, paddingTop: 14, borderTop: '1px solid #e2e8f0' }}>
                    <button
                      type="button"
                      onClick={() => setManagingBranchCajas(null)}
                      style={{ height: 36, padding: '0 14px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={handleUpdateCajas}
                      style={{ height: 36, padding: '0 16px', borderRadius: 6, background: '#0066f5', color: '#fff', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}
                    >
                      Guardar Terminales
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Modal Permisos SQL Supabase (RLS para Sedes y Almacenes) */}
          {isBranchSqlModalOpen && (
            <div
              style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                background: 'rgba(15,23,42,0.6)',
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
                  maxWidth: 680,
                  maxHeight: '90vh',
                  display: 'flex',
                  flexDirection: 'column',
                  padding: 0,
                  background: '#fff',
                  borderRadius: 14,
                  overflow: 'hidden',
                  boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
                  border: '1px solid #e2e8f0'
                }}
              >
                <div
                  style={{
                    padding: '18px 24px',
                    borderBottom: '1px solid #e2e8f0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    background: '#f8fafc'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div
                      style={{
                        width: 36,
                        height: 36,
                        borderRadius: 8,
                        background: '#eff6ff',
                        color: '#0066f5',
                        display: 'grid',
                        placeItems: 'center'
                      }}
                    >
                      <Database size={18} />
                    </div>
                    <div>
                      <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a' }}>
                        Permisos SQL de Sedes y Almacenes (Supabase RLS)
                      </h3>
                      <span style={{ fontSize: 12, color: '#64748b' }}>
                        Script de base de datos para habilitar lectura y escritura en la tabla <code>public.branches</code>
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => setIsBranchSqlModalOpen(false)}
                    style={{ background: 'transparent', border: 'none', color: '#64748b', cursor: 'pointer', padding: 4 }}
                  >
                    <X size={20} />
                  </button>
                </div>

                <div style={{ padding: 20, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div style={{ background: '#f8fafc', padding: 12, borderRadius: 8, border: '1px solid var(--border)', fontSize: 12, color: '#475569', lineHeight: 1.5 }}>
                    <b>Instrucciones:</b> Copia el siguiente código y ejecútalo en el <b>SQL Editor</b> de tu consola de Supabase. Este script asegura la tabla <code>branches</code>, hace opcional el <code>organization_id</code> y otorga permisos de lectura/escritura en tiempo real.
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="button"
                      onClick={() => {
                        const sqlScript = `-- ==============================================================================
-- FRENYER ERP — HABILITAR PERSISTENCIA DE SEDES EN SUPABASE (public.branches)
-- ==============================================================================
-- Ejecuta este script en el SQL Editor de tu consola de Supabase:
-- https://knyqrwpaksawuxoqcayu.supabase.co

-- 1. Asegurar tabla y columnas de sedes y almacenes
CREATE TABLE IF NOT EXISTS public.branches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID DEFAULT '00000000-0000-0000-0000-000000000001',
    code TEXT NOT NULL DEFAULT 'SUC-01',
    name TEXT NOT NULL,
    address TEXT,
    phone TEXT,
    status TEXT NOT NULL DEFAULT 'Habilitada',
    is_active BOOLEAN NOT NULL DEFAULT true,
    cash_registers INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS code TEXT;
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'Habilitada';
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS cash_registers INTEGER DEFAULT 0;
ALTER TABLE public.branches ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();

ALTER TABLE public.branches ALTER COLUMN organization_id DROP NOT NULL;
ALTER TABLE public.branches ALTER COLUMN organization_id SET DEFAULT '00000000-0000-0000-0000-000000000001';

-- 2. Habilitar y actualizar políticas de Row Level Security (RLS)
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "org_member_branches" ON public.branches;
DROP POLICY IF EXISTS "members read branches" ON public.branches;
DROP POLICY IF EXISTS "allow_all_branches" ON public.branches;
DROP POLICY IF EXISTS "authenticated_manage_branches" ON public.branches;
DROP POLICY IF EXISTS "authenticated_read_branches" ON public.branches;

CREATE POLICY "allow_all_branches"
    ON public.branches FOR ALL TO anon, authenticated
    USING (true)
    WITH CHECK (true);

GRANT ALL ON TABLE public.branches TO authenticated;
GRANT ALL ON TABLE public.branches TO anon;`;

                        navigator.clipboard.writeText(sqlScript);
                        setIsCopiedBranchSql(true);
                        setTimeout(() => setIsCopiedBranchSql(false), 2500);
                        showNotification('Script SQL copiado al portapapeles.');
                      }}
                      style={{
                        background: isCopiedBranchSql ? '#15803D' : 'var(--brand-500)',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 8,
                        padding: '8px 16px',
                        fontSize: 12,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        cursor: 'pointer'
                      }}
                    >
                      {isCopiedBranchSql ? <Check size={14} /> : <Copy size={14} />}
                      {isCopiedBranchSql ? '¡Copiado!' : 'Copiar Código SQL'}
                    </button>
                  </div>

                  <pre
                    style={{
                      background: '#0f172a',
                      color: '#e2e8f0',
                      padding: 16,
                      borderRadius: 10,
                      fontSize: 11,
                      fontFamily: 'monospace',
                      lineHeight: 1.5,
                      overflowX: 'auto',
                      maxHeight: 260,
                      margin: 0
                    }}
                  >{`-- 1. Asegurar tabla y columnas de sedes y almacenes
CREATE TABLE IF NOT EXISTS public.branches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID DEFAULT '00000000-0000-0000-0000-000000000001',
    code TEXT NOT NULL DEFAULT 'SUC-01',
    name TEXT NOT NULL,
    address TEXT,
    phone TEXT,
    status TEXT NOT NULL DEFAULT 'Habilitada',
    is_active BOOLEAN NOT NULL DEFAULT true,
    cash_registers INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.branches ALTER COLUMN organization_id DROP NOT NULL;
ALTER TABLE public.branches ALTER COLUMN organization_id SET DEFAULT '00000000-0000-0000-0000-000000000001';

-- 2. Habilitar y actualizar políticas de Row Level Security (RLS)
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "org_member_branches" ON public.branches;
DROP POLICY IF EXISTS "members read branches" ON public.branches;
DROP POLICY IF EXISTS "allow_all_branches" ON public.branches;
DROP POLICY IF EXISTS "authenticated_manage_branches" ON public.branches;
DROP POLICY IF EXISTS "authenticated_read_branches" ON public.branches;

CREATE POLICY "allow_all_branches"
    ON public.branches FOR ALL TO anon, authenticated
    USING (true)
    WITH CHECK (true);

GRANT ALL ON TABLE public.branches TO authenticated;
GRANT ALL ON TABLE public.branches TO anon;`}</pre>
                </div>

                <div
                  style={{
                    padding: '12px 20px',
                    borderTop: '1px solid #e2e8f0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    background: '#f8fafc'
                  }}
                >
                  <span style={{ fontSize: 11, color: '#64748b' }}>
                    Tras ejecutar el script, haz clic en "Sincronizar" en la pestaña de Almacén.
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsBranchSqlModalOpen(false)}
                    style={{
                      height: 34,
                      padding: '0 16px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      background: '#fff',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    Cerrar
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Usuarios asociados (Image 4) — solo Gerente */}
      {canManageUsers && activeTab === 'usuarios' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          
          {/* Action Toolbar */}
          <Card>
            <div className="cfg-toolbar" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
              <div className="cfg-toolbar-actions" style={{ display: 'flex', gap: 8, flex: 1, minWidth: 280 }}>
                <Button
                  variant="primary"
                  style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: 11, letterSpacing: '0.04em', background: 'var(--brand-accent)', color: '#111827', borderColor: '#FDF06F' }}
                  onClick={handleOpenAddUser}
                >
                  <Plus size={15} /> Agregar Usuario
                </Button>
                
                <Button
                  style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, background: '#fff', color: '#5f6572', borderColor: '#d1d5db', cursor: 'pointer' }}
                  onClick={fetchUsers}
                  disabled={isLoadingUsers}
                  title="Sincronizar lista de usuarios"
                >
                  <RefreshCw size={13} className={isLoadingUsers ? 'animate-spin' : ''} />
                  {isLoadingUsers ? 'Sincronizando...' : 'Sincronizar'}
                </Button>
              </div>

              <div className="cfg-toolbar-meta" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <div className="search cfg-search" style={{ width: 260, marginBottom: 0 }}>
                  <Search size={14} />
                  <input
                    className="input"
                    style={{ height: 36, fontSize: 12 }}
                    placeholder="Buscar usuario asociado o correo..."
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                  />
                </div>

                <Badge tone="brand">
                  Total usuarios asociados: {users.length}
                </Badge>
              </div>
            </div>
          </Card>

          {/* Associated Users Roster List */}
          {filteredUsers.length === 0 ? (
            <Card className="empty">
              {isLoadingUsers ? 'Cargando usuarios asociados...' : 'No se encontraron usuarios asociados registrados con esos criterios.'}
            </Card>
          ) : (
            <div className="cfg-users-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: 16 }}>
              {filteredUsers
                .filter(u => u.role.toLowerCase() !== 'cliente')
                .map((item) => {
                const roleColors: Record<string, { bg: string; border: string; text: string }> = {
                  Admin: { bg: '#FFFDEB', border: '#FDF06F', text: '#111827' },
                  Manager: { bg: '#eff6ff', border: '#bfdbfe', text: '#1d4ed8' },
                  Cashier: { bg: '#ecfdf5', border: '#a7f3d0', text: '#047857' },
                  Viewer: { bg: '#f8fafc', border: '#cbd5e1', text: '#475569' }
                };
                const currentTone = roleColors[normalizeRoleForUi(item.role)] || roleColors.Viewer;
                const displayRole = normalizeRoleForUi(item.role);
                const perms = item.permissions || ['ventas'];

                return (
                  <div
                    key={item.id}
                    style={{
                      background: '#ffffff',
                      border: '1px solid var(--border)',
                      borderRadius: 'var(--radius-lg)',
                      padding: '16px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 12,
                      boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                      transition: 'border-color 0.15s ease'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                        {/* User Profile Avatar */}
                        <div
                          className="avatar"
                          style={{
                            width: 44,
                            height: 44,
                            fontSize: 14,
                            fontWeight: 700,
                            background: '#FFFDEB',
                            color: '#111827',
                            border: '1px solid #FDF06F',
                            flexShrink: 0
                          }}
                        >
                          {item.initials}
                        </div>

                        {/* Roster detail */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                            <b style={{ textTransform: 'capitalize', fontSize: 14, color: 'var(--text)' }}>
                              {item.name}
                            </b>
                            <span
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                padding: '2px 8px',
                                borderRadius: 12,
                                background: currentTone.bg,
                                border: `1px solid ${currentTone.border}`,
                                color: currentTone.text
                              }}
                            >
                              {displayRole}
                            </span>
                          </div>

                          <span className="muted small" style={{ fontSize: 11, color: '#64748b' }}>
                            {item.title || displayRole}
                          </span>

                          <span className="muted small" style={{ fontSize: 11, color: '#9298a5' }}>
                            {item.email}
                          </span>
                        </div>
                      </div>

                      {/* Active switch inside card */}
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                        <div className="switch-container" onClick={() => toggleUserStatus(item.id)} title="Alternar estatus">
                          <div className={`switch-track ${item.active ? 'active' : ''}`} style={{ width: 30, height: 16 }}>
                            <div className="switch-thumb" style={{ width: 10, height: 10, top: 3, left: 3 }} />
                          </div>
                        </div>
                        <span style={{ fontSize: 10, fontWeight: 700, color: item.active ? '#15803d' : '#94a3b8' }}>
                          {item.active ? 'Activo' : 'Inactivo'}
                        </span>
                      </div>
                    </div>

                    {/* Permissions tags preview */}
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', paddingTop: 6, borderTop: '1px solid #f1f5f9' }}>
                      {perms.includes('ventas') && (
                        <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 4, background: '#f8fafc', border: '1px solid #e2e8f0', color: '#475569' }}>
                          Ventas/POS
                        </span>
                      )}
                      {perms.includes('inventario') && (
                        <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 4, background: '#f8fafc', border: '1px solid #e2e8f0', color: '#475569' }}>
                          Inventario
                        </span>
                      )}
                      {perms.includes('finanzas') && (
                        <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 4, background: '#f8fafc', border: '1px solid #e2e8f0', color: '#475569' }}>
                          Finanzas
                        </span>
                      )}
                      {perms.includes('reportes') && (
                        <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 4, background: '#f8fafc', border: '1px solid #e2e8f0', color: '#475569' }}>
                          Informes
                        </span>
                      )}
                      {perms.includes('usuarios') && (
                        <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 6px', borderRadius: 4, background: '#FFFDEB', border: '1px solid #FDF06F', color: '#111827' }}>
                          Usuarios
                        </span>
                      )}
                    </div>

                    {/* Actions bar at bottom */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, borderTop: '1px solid #f8fafc' }}>
                      <button
                        type="button"
                        style={{
                          background: '#f8fafc',
                          border: '1px solid #e2e8f0',
                          color: '#475569',
                          cursor: 'pointer',
                          padding: '3px 8px',
                          borderRadius: 6,
                          fontSize: 10,
                          fontWeight: 700,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4
                        }}
                        onClick={() => {
                          const activeConfig = { ...item, role: displayRole };
                          localStorage.setItem('frenyer_active_user', JSON.stringify(activeConfig));
                          localStorage.setItem('frenyer_user_role', displayRole);
                          window.dispatchEvent(new CustomEvent('frenyer:active-user-changed'));
                          showNotification(`Sesión activa cambiada a: ${item.name} (${displayRole}). Los menús reflejarán sus permisos.`);
                        }}
                        title="Simular o activar sesión con este usuario para verificar sus permisos"
                      >
                        <Users size={12} /> Activar perfil
                      </button>

                      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <button
                          title="Ver permisos asignados"
                          style={{ background: 'transparent', border: 'none', color: '#9298a5', cursor: 'pointer', padding: 6, borderRadius: 6 }}
                          onClick={() => showNotification(`Permisos de ${item.name}: ${perms.join(', ')}`, 'info')}
                        >
                          <Shield size={16} />
                        </button>
                        <button
                          title="Editar usuario"
                          style={{ background: 'transparent', border: 'none', color: '#111827', cursor: 'pointer', padding: 6, borderRadius: 6 }}
                          onClick={() => handleOpenEditUser(item)}
                        >
                          <Edit2 size={15} />
                        </button>
                        <Button
                          type="button"
                          variant="danger"
                          className="btn-icon danger-subtle"
                          title="Eliminar asociado"
                          onClick={() => handleDeleteUser(item.id)}
                          aria-label={`Eliminar usuario ${item.name}`}
                        >
                          <Trash2 size={15} />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Add / Edit User Modal Dialog (RBAC) */}
          {isAddUserModalOpen && (
            <div
              style={{
                position: 'fixed',
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                background: 'rgba(0,0,0,0.45)',
                backdropFilter: 'blur(4px)',
                display: 'grid',
                placeItems: 'center',
                zIndex: 1000,
                padding: 16
              }}
            >
              <div
                className="card"
                style={{
                  width: '100%',
                  maxWidth: 480,
                  maxHeight: '90vh',
                  overflowY: 'auto',
                  padding: 24,
                  borderRadius: 'var(--radius-lg)',
                  boxShadow: '0 20px 40px rgba(0,0,0,0.15)',
                  background: '#ffffff'
                }}
              >
                <div style={{ marginBottom: 18, borderBottom: '1px solid #f1f5f9', paddingBottom: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800, color: '#0f172a' }}>
                      {editingUserId ? 'Editar Usuario Asociado' : 'Agregar Usuario Asociado'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setIsAddUserModalOpen(false)}
                      style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: 4 }}
                    >
                      <X size={18} />
                    </button>
                  </div>
                  <span className="muted small" style={{ fontSize: 12, marginTop: 4, display: 'block' }}>
                    Configura las credenciales, rol y módulos accesibles en el sistema (RBAC).
                  </span>
                </div>

                <form onSubmit={handleSaveUser} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Nombre Completo *</label>
                    <input
                      className="input"
                      value={newUserName}
                      onChange={(e) => setNewUserName(e.target.value)}
                      placeholder="Ej: Carlos Pérez"
                      required
                    />
                  </div>

                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Correo Electrónico *</label>
                    <input
                      type="email"
                      className="input"
                      value={newUserEmail}
                      onChange={(e) => setNewUserEmail(e.target.value)}
                      placeholder="usuario@empresa.com"
                      required
                    />
                  </div>

                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                      {editingUserId ? 'Nueva contraseña (dejar en blanco para no cambiar)' : 'Contraseña *'}
                    </label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                      <input
                        type={showUserPassword ? 'text' : 'password'}
                        className="input"
                        value={newUserPassword}
                        onChange={(e) => setNewUserPassword(e.target.value)}
                        placeholder={editingUserId ? '******' : 'Contraseña segura'}
                        required={!editingUserId}
                        style={{ paddingRight: 40 }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowUserPassword(!showUserPassword)}
                        style={{
                          position: 'absolute',
                          right: 10,
                          background: 'transparent',
                          border: 'none',
                          color: '#64748b',
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: 4
                        }}
                        title={showUserPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                        aria-label={showUserPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                      >
                        {showUserPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div className="field">
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Rol en el Sistema *</label>
                      <select
                        className="input"
                        value={newUserRole}
                        onChange={(e) => handleRoleChange(e.target.value as any)}
                        style={{ fontWeight: 600 }}
                      >
                        <option value="Admin">Administrador</option>
                        <option value="Manager">Gerente</option>
                        <option value="Cashier">Cajero / POS</option>
                      </select>
                    </div>

                    <div className="field">
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>Cargo / Puesto</label>
                      <input
                        className="input"
                        value={newUserTitle}
                        onChange={(e) => setNewUserTitle(e.target.value)}
                        placeholder="Ej: Cajero Principal"
                      />
                    </div>
                  </div>

                  {/* Permisos de Módulos (RBAC Granular) */}
                  <div
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: 10,
                      padding: '12px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: '#1e293b' }}>
                        Permisos de Módulos
                      </span>
                      <span style={{ fontSize: 10, color: '#64748b' }}>
                        Selecciona los accesos permitidos
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                      {[
                        { key: 'ventas', label: 'Acceso a Ventas/POS', desc: 'Punto de venta, pedidos y cotizaciones' },
                        { key: 'inventario', label: 'Acceso a Inventario', desc: 'Catálogo de productos, compras y movimientos' },
                        { key: 'finanzas', label: 'Acceso a Finanzas/Bancos', desc: 'Caja, cuentas bancarias, CxC, CxP y gastos' },
                        { key: 'reportes', label: 'Acceso a Informes de Gestión', desc: 'Salud de empresa y ganancias/pérdidas' },
                        { key: 'usuarios', label: 'Gestión de usuarios y permisos', desc: 'Configuración de asociados y parámetros' }
                      ].map((p) => {
                        const isChecked = newUserPermissions.includes(p.key);
                        return (
                          <label
                            key={p.key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              cursor: 'pointer',
                              padding: '6px 8px',
                              borderRadius: 6,
                              background: isChecked ? '#FFFDEB' : '#ffffff',
                              border: isChecked ? '1px solid #FDF06F' : '1px solid #e2e8f0',
                              transition: 'all 0.15s ease'
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => togglePermission(p.key)}
                              style={{ width: 16, height: 16, accentColor: '#111827', cursor: 'pointer' }}
                            />
                            <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.2 }}>
                              <span style={{ fontSize: 12, fontWeight: 700, color: isChecked ? '#581c87' : '#334155' }}>
                                {p.label}
                              </span>
                              <span style={{ fontSize: 10, color: isChecked ? '#111827' : '#64748b' }}>
                                {p.desc}
                              </span>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  {/* Switch Activo */}
                  <div className="field" style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: 12, margin: '4px 0' }}>
                    <div className="switch-container" onClick={() => setNewUserActive(!newUserActive)}>
                      <div className={`switch-track ${newUserActive ? 'active' : ''}`}>
                        <div className="switch-thumb" />
                      </div>
                    </div>
                    <span style={{ fontSize: 13, fontWeight: 600, color: '#334155' }}>
                      Estatus de cuenta: <b>{newUserActive ? 'Activo' : 'Inactivo'}</b>
                    </span>
                  </div>

                  <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 }}>
                    <Button
                      type="button"
                      style={{ background: '#fff', color: '#5f6572', borderColor: '#d1d5db' }}
                      onClick={() => setIsAddUserModalOpen(false)}
                      disabled={isSavingUser}
                    >
                      Cancelar
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={isSavingUser}
                      style={{ background: '#111827', borderColor: '#6b21a8' }}
                    >
                      {isSavingUser ? 'Guardando...' : (editingUserId ? 'Actualizar Usuario' : 'Guardar Usuario')}
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Auditoría (Auditoría y Control de Cuentas Bancarias) */}
      {activeTab === 'auditoria' && (() => {
        const activeList = auditAccounts.filter(a => a.status !== 'Inactivo' && a.status !== 'Papelera');
        const inactiveList = auditAccounts.filter(a => a.status === 'Inactivo' || a.status === 'Papelera');
        const displayedList = (auditFolder === 'activas' ? activeList : inactiveList).filter(a => {
          if (!auditSearch.trim()) return true;
          const q = auditSearch.toLowerCase();
          return a.bank_name.toLowerCase().includes(q) || a.account_number.toLowerCase().includes(q) || a.currency.toLowerCase().includes(q);
        });

        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Header Card */}
            <Card>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Building size={18} style={{ color: '#2D2E32' }} /> Auditoría de Cuentas Bancarias
                  </h3>
                  <span className="muted small" style={{ fontSize: 12 }}>
                    Supervisión y control del estado operativo de cuentas activas e inactivas.
                  </span>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  {/* Selector Cuentas Activas / Inactivas */}
                  <button
                    onClick={() => setAuditFolder('activas')}
                    style={{
                      padding: '8px 18px',
                      borderRadius: 8,
                      border: auditFolder === 'activas' ? '1px solid #FDF06F' : '1px solid #2D2E32',
                      background: auditFolder === 'activas' ? 'var(--brand-accent)' : '#fff',
                      color: auditFolder === 'activas' ? '#111827' : '#2D2E32',
                      fontSize: 12,
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer',
                      boxShadow: auditFolder === 'activas' ? '0 2px 8px rgba(161, 132, 0, 0.28)' : 'none',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <Building size={15} />
                    <span>Cuentas activas ({activeList.length})</span>
                  </button>

                  <button
                    onClick={() => setAuditFolder('inactivas')}
                    style={{
                      padding: '8px 18px',
                      borderRadius: 8,
                      border: '1px solid #2D2E32',
                      background: auditFolder === 'inactivas' ? '#2D2E32' : '#fff',
                      color: auditFolder === 'inactivas' ? '#fff' : '#2D2E32',
                      fontSize: 12,
                      fontWeight: 800,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer',
                      boxShadow: auditFolder === 'inactivas' ? '0 2px 8px rgba(45, 46, 50,0.3)' : 'none',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <FolderArchive size={15} />
                    <span>Cuentas inactivas ({inactiveList.length})</span>
                  </button>

                  <button
                    onClick={() => setIsCreateAccountModalOpen(true)}
                    style={{
                      height: 36,
                      padding: '0 14px',
                      borderRadius: 8,
                      border: 'none',
                      background: '#2D2E32',
                      color: '#fff',
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer',
                      boxShadow: '0 2px 8px rgba(45, 46, 50,0.3)'
                    }}
                  >
                    <Plus size={14} />
                    <span>Incluir cuenta</span>
                  </button>

                  <button
                    onClick={() => { loadPaymentMethods(); setIsPaymentMethodsModalOpen(true); }}
                    style={{
                      height: 36,
                      padding: '0 14px',
                      borderRadius: 8,
                      border: '1px solid #2D2E32',
                      background: '#fff',
                      color: '#2D2E32',
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer'
                    }}
                  >
                    <CreditCard size={14} />
                    <span>Incluir método de pago</span>
                  </button>

                  <button
                    onClick={async () => {
                      try {
                        const status = await refreshSupabaseStatus();
                        if (status.supabaseConnected) {
                          showNotification('Conexión con la base de datos verificada.', 'success');
                        } else {
                          showNotification('La base de datos no responde en este momento.', 'info');
                        }
                      } catch {
                        showNotification('No se pudo verificar la conexión.', 'info');
                      }
                    }}
                    title="Sincronizar el estado de la conexión con la base de datos"
                    style={{
                      height: 36,
                      padding: '0 14px',
                      borderRadius: 8,
                      border: '1px solid #2D2E32',
                      background: '#fff',
                      color: '#2D2E32',
                      fontSize: 12,
                      fontWeight: 700,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      cursor: 'pointer'
                    }}
                  >
                    <Database size={14} />
                    <span>Conexión</span>
                  </button>
                </div>
              </div>
            </Card>

            {/* Search toolbar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div className="cfg-audit-search" style={{ display: 'flex', alignItems: 'center', gap: 8, background: '#fff', padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', width: 280 }}>
                <Search size={14} style={{ color: '#94a3b8' }} />
                <input
                  placeholder={`Buscar en ${auditFolder === 'activas' ? 'activas' : 'inactivas'}...`}
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  style={{ border: 'none', background: 'transparent', outline: 'none', fontSize: 12, width: '100%' }}
                />
                {auditSearch && (
                  <button onClick={() => setAuditSearch('')} style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, color: '#94a3b8' }}>
                    <X size={12} />
                  </button>
                )}
              </div>

              <span style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>
                Mostrando <b>{displayedList.length}</b> {auditFolder === 'activas' ? 'cuentas activas' : 'cuentas inactivas'}
              </span>
            </div>

            {/* List / Table of Accounts */}
            {displayedList.length === 0 ? (
              <Card>
                <div style={{ textAlign: 'center', padding: '40px 20px', color: '#94a3b8' }}>
                  {auditFolder === 'activas' ? (
                    <Building size={36} strokeWidth={1.5} style={{ marginBottom: 10, opacity: 0.5 }} />
                  ) : (
                    <FolderArchive size={36} strokeWidth={1.5} style={{ marginBottom: 10, opacity: 0.5 }} />
                  )}
                  <p style={{ margin: 0, fontWeight: 700, color: '#334155' }}>
                    {auditFolder === 'activas' ? 'No hay cuentas activas registradas.' : 'No hay cuentas inactivas.'}
                  </p>
                </div>
              </Card>
            ) : (
              <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                <div className="table-wrap" style={{ margin: 0, border: 'none', borderRadius: 0 }}>
                  <table className="table" style={{ fontSize: 12 }}>
                    <thead>
                      <tr style={{ background: '#0a2540', color: '#fff' }}>
                        <th style={{ color: '#fff', fontSize: 11 }}>BANCO / NOMBRE</th>
                        <th style={{ color: '#fff', fontSize: 11 }}>NÚMERO DE CUENTA</th>
                        <th style={{ color: '#fff', fontSize: 11 }}>TIPO</th>
                        <th style={{ color: '#fff', fontSize: 11 }}>MONEDA</th>
                        <th style={{ color: '#fff', fontSize: 11, textAlign: 'right' }}>SALDO</th>
                        <th style={{ color: '#fff', fontSize: 11, textAlign: 'center' }}>ESTADO</th>
                        <th style={{ color: '#fff', fontSize: 11, textAlign: 'right' }}>ACCIONES DE AUDITORÍA</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedList.map(acc => {
                        const isVES = acc.currency === 'VES';
                        const isInactive = acc.status === 'Inactivo' || acc.status === 'Papelera';
                        return (
                          <tr key={acc.id}>
                            <td>
                              <div style={{ fontWeight: 800, color: '#0f172a' }}>{acc.bank_name}</div>
                            </td>
                            <td>
                              <span className="muted small" style={{ fontFamily: 'monospace', fontSize: 12 }}>{acc.account_number}</span>
                            </td>
                            <td>{acc.account_type}</td>
                            <td>
                              <Badge tone="brand">{acc.currency}</Badge>
                            </td>
                            <td style={{ textAlign: 'right', fontWeight: 800, color: '#0f172a' }}>
                              {isVES ? formatVES(acc.balance) : formatUSD(acc.balance, '$ ')}
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <span
                                style={{
                                  padding: '3px 8px',
                                  borderRadius: 4,
                                  fontSize: 10,
                                  fontWeight: 800,
                                  background: isInactive ? '#f1f5f9' : '#ecfdf5',
                                  color: isInactive ? '#64748b' : '#047857',
                                  border: isInactive ? '1px solid #cbd5e1' : '1px solid #a7f3d0'
                                }}
                              >
                                {isInactive ? 'Inactiva' : 'Activa'}
                              </span>
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              {isInactive ? (
                                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                                  <button
                                    onClick={() => handleOpenEditBankAccount(acc)}
                                    style={{
                                      background: '#fff',
                                      color: '#2D2E32',
                                      border: '1px solid #2D2E32',
                                      borderRadius: 6,
                                      padding: '5px 10px',
                                      fontSize: 11,
                                      fontWeight: 700,
                                      cursor: 'pointer',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 4
                                    }}
                                  >
                                    <Edit2 size={12} /> Modificar
                                  </button>
                                  <button
                                    onClick={() => setAuditConfirmModal({ isOpen: true, account: acc, action: 'reactivar' })}
                                    style={{
                                      background: '#2D2E32',
                                      color: '#fff',
                                      border: 'none',
                                      borderRadius: 6,
                                      padding: '5px 12px',
                                      fontSize: 11,
                                      fontWeight: 700,
                                      cursor: 'pointer',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 4
                                    }}
                                  >
                                    <Check size={12} /> Reactivar
                                  </button>

                                  <Button
                                    type="button"
                                    variant="danger"
                                    className="btn-compact danger-subtle"
                                    onClick={() => setAuditConfirmModal({ isOpen: true, account: acc, action: 'eliminar_permanente' })}
                                  >
                                    <Trash2 size={12} /> Eliminar
                                  </Button>
                                </div>
                              ) : (
                                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                                  <button
                                    onClick={() => handleOpenEditBankAccount(acc)}
                                    style={{
                                      background: '#fff',
                                      color: '#2D2E32',
                                      border: '1px solid #2D2E32',
                                      borderRadius: 6,
                                      padding: '5px 10px',
                                      fontSize: 11,
                                      fontWeight: 700,
                                      cursor: 'pointer',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 4
                                    }}
                                  >
                                    <Edit2 size={12} /> Modificar
                                  </button>
                                  <button
                                    onClick={() => setAuditConfirmModal({ isOpen: true, account: acc, action: 'inactivar' })}
                                    style={{
                                      background: '#fff',
                                      color: '#64748b',
                                      border: '1px solid #cbd5e1',
                                      borderRadius: 6,
                                      padding: '5px 12px',
                                      fontSize: 11,
                                      fontWeight: 700,
                                      cursor: 'pointer'
                                    }}
                                  >
                                    Inactivar
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Modal de confirmación de Auditoría */}
            {auditConfirmModal.isOpen && auditConfirmModal.account && (
              <div
                style={{
                  position: 'fixed',
                  top: 0,
                  left: 0,
                  right: 0,
                  bottom: 0,
                  background: 'rgba(15,23,42,0.6)',
                  backdropFilter: 'blur(4px)',
                  display: 'grid',
                  placeItems: 'center',
                  zIndex: 1200,
                  padding: 16
                }}
              >
                <div className="card" style={{ width: '100%', maxWidth: 440, padding: 0, background: '#fff', borderRadius: 12, overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' }}>
                  <div
                    style={{
                      padding: '16px 20px',
                      background: auditConfirmModal.action === 'eliminar_permanente' ? '#dc2626' : '#2D2E32',
                      color: '#fff',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <AlertTriangle size={18} style={{ color: '#fff' }} />
                      <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, textTransform: 'uppercase', color: 'white' }}>
                        {auditConfirmModal.action === 'inactivar' && 'Inactivar Cuenta'}
                        {auditConfirmModal.action === 'reactivar' && 'Reactivar Cuenta'}
                        {auditConfirmModal.action === 'eliminar_permanente' && 'Eliminar Definitivamente'}
                      </h3>
                    </div>
                    <button
                      onClick={() => setAuditConfirmModal({ isOpen: false, account: null, action: 'inactivar' })}
                      style={{ background: 'transparent', border: 'none', color: 'white', cursor: 'pointer' }}
                    >
                      <X size={20} />
                    </button>
                  </div>

                  <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div>
                      <h4 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: '#0f172a' }}>
                        {auditConfirmModal.account.bank_name}
                      </h4>
                      <span className="muted small" style={{ fontSize: 12, display: 'block', marginTop: 2 }}>
                        {auditConfirmModal.account.currency} • {auditConfirmModal.account.account_number}
                      </span>
                    </div>

                    <p style={{ margin: 0, fontSize: 13, color: '#475569', lineHeight: 1.5 }}>
                      {auditConfirmModal.action === 'inactivar' &&
                        '¿Deseas inactivar esta cuenta? Se ocultará del módulo de operaciones de finanzas y ventas.'}
                      {auditConfirmModal.action === 'reactivar' &&
                        '¿Deseas reactivar esta cuenta para que vuelva a estar disponible en operaciones?'}
                      {auditConfirmModal.action === 'eliminar_permanente' &&
                        '¿Estás seguro de eliminar permanentemente esta cuenta de Supabase? Esta operación es irreversible.'}
                    </p>

                    <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                      <button
                        type="button"
                        onClick={() => setAuditConfirmModal({ isOpen: false, account: null, action: 'inactivar' })}
                        style={{ height: 36, padding: '0 14px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                      >
                        Cancelar
                      </button>

                      <Button
                        type="button"
                        variant={auditConfirmModal.action === 'eliminar_permanente' ? 'danger' : 'primary'}
                        onClick={handleExecuteAuditAction}
                        style={{
                          height: 36,
                          padding: '0 16px',
                          fontSize: 12,
                          fontWeight: 700
                        }}
                      >
                        {auditConfirmModal.action === 'inactivar' && 'Sí, Inactivar'}
                        {auditConfirmModal.action === 'reactivar' && 'Sí, Reactivar'}
                        {auditConfirmModal.action === 'eliminar_permanente' && 'Sí, Eliminar de Supabase'}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Modal Crear Cuenta Bancaria */}
            {isCreateAccountModalOpen && (
              <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(15,23,42,0.6)', backdropFilter: 'blur(4px)', display: 'grid', placeItems: 'center', zIndex: 1200, padding: 16 }}>
                <div className="card" style={{ width: '100%', maxWidth: 480, padding: 0, background: '#fff', borderRadius: 12, overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' }}>
                  <div style={{ padding: '16px 20px', background: '#2D2E32', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: '#fff' }}>Incluir Nueva Cuenta Bancaria</h3>
                    <button onClick={() => setIsCreateAccountModalOpen(false)} style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer' }}><X size={20} /></button>
                  </div>
                  <form onSubmit={handleSaveBankAccount} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Banco / Institución *</label>
                      <input
                        required
                        placeholder="Ej: Banesco, Mercantil, Zelle, Chase"
                        value={newAccName}
                        onChange={e => { setNewAccountName(e.target.value); if (!newAccBank) setNewAccountBank(e.target.value); }}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13 }}
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div>
                        <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Moneda *</label>
                        <select
                          value={newAccCurrency}
                          onChange={e => setNewAccountCurrency(e.target.value)}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: '#fff' }}
                        >
                          <option value="VES">Bolívares (VES)</option>
                          <option value="USD">Dólares (USD)</option>
                          <option value="EUR">Euros (EUR)</option>
                        </select>
                      </div>
                      <div>
                        <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Tipo de Cuenta</label>
                        <select
                          value={newAccType}
                          onChange={e => setNewAccountType(e.target.value)}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: '#fff' }}
                        >
                          <option value="Corriente">Corriente</option>
                          <option value="Ahorros">Ahorros</option>
                          <option value="Divisas">Divisas</option>
                          <option value="Zelle / Digital">Zelle / Digital</option>
                          <option value="Efectivo Cta">Efectivo Cta</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Número de Cuenta / Referencia</label>
                      <input
                        placeholder="Ej: 0134-XXXX-..."
                        value={newAccNum}
                        onChange={e => setNewAccountNumber(e.target.value)}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13 }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Saldo Inicial</label>
                      <input
                        type="number"
                        step="0.01"
                        placeholder="0.00"
                        value={newAccInitialBalance}
                        onChange={e => setNewAccountInitialBalance(e.target.value)}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13 }}
                      />
                    </div>
                    <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                      <button type="button" onClick={() => setIsCreateAccountModalOpen(false)} style={{ height: 36, padding: '0 14px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                        Cancelar
                      </button>
                      <button type="submit" disabled={isSubmittingAccount} style={{ height: 36, padding: '0 16px', borderRadius: 6, background: '#2D2E32', color: '#fff', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                        {isSubmittingAccount ? 'Guardando...' : 'Registrar Cuenta'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Modal Modificar Cuenta Bancaria (Auditoría) */}
            {isEditAccountModalOpen && (
              <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(15,23,42,0.6)', backdropFilter: 'blur(4px)', display: 'grid', placeItems: 'center', zIndex: 1200, padding: 16 }}>
                <div className="card" style={{ width: '100%', maxWidth: 480, padding: 0, background: '#fff', borderRadius: 12, overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' }}>
                  <div style={{ padding: '16px 20px', background: '#2D2E32', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: '#fff' }}>Modificar Cuenta Bancaria</h3>
                    <button onClick={() => setIsEditAccountModalOpen(false)} style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer' }}><X size={20} /></button>
                  </div>
                  <form onSubmit={handleUpdateAuditBankAccount} style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Banco / Institución *</label>
                      <input
                        required
                        value={editAccName}
                        onChange={e => setEditAccName(e.target.value)}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13 }}
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div>
                        <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Moneda *</label>
                        <select
                          value={editAccCurrency}
                          onChange={e => setEditAccCurrency(e.target.value)}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: '#fff' }}
                        >
                          <option value="VES">Bolívares (VES)</option>
                          <option value="USD">Dólares (USD)</option>
                          <option value="EUR">Euros (EUR)</option>
                        </select>
                      </div>
                      <div>
                        <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Tipo de Cuenta</label>
                        <select
                          value={editAccType}
                          onChange={e => setEditAccType(e.target.value)}
                          style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: '#fff' }}
                        >
                          <option value="Corriente">Corriente</option>
                          <option value="Ahorros">Ahorros</option>
                          <option value="Divisas">Divisas</option>
                          <option value="Zelle / Digital">Zelle / Digital</option>
                          <option value="Efectivo Cta">Efectivo Cta</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Número de Cuenta / Referencia</label>
                      <input
                        value={editAccNum}
                        onChange={e => setEditAccNum(e.target.value)}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13 }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 4 }}>Estado</label>
                      <select
                        value={editAccStatus}
                        onChange={e => setEditAccStatus(e.target.value)}
                        style={{ width: '100%', padding: '8px 12px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 13, background: '#fff' }}
                      >
                        <option value="Activo">Activo</option>
                        <option value="Inactivo">Inactivo</option>
                      </select>
                    </div>
                    <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 8, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
                      <button type="button" onClick={() => setIsEditAccountModalOpen(false)} style={{ height: 36, padding: '0 14px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>
                        Cancelar
                      </button>
                      <button type="submit" disabled={isSubmittingEditAccount} style={{ height: 36, padding: '0 16px', borderRadius: 6, background: '#2D2E32', color: '#fff', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                        {isSubmittingEditAccount ? 'Guardando...' : 'Guardar Cambios'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Modal Gestión Métodos de Pago */}
            {isPaymentMethodsModalOpen && (
              <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(15,23,42,0.6)', backdropFilter: 'blur(4px)', display: 'grid', placeItems: 'center', zIndex: 1200, padding: 16 }}>
                <div className="card" style={{ width: '100%', maxWidth: 560, padding: 0, background: '#fff', borderRadius: 12, overflow: 'hidden', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)' }}>
                  <div style={{ padding: '16px 20px', background: '#2D2E32', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <CreditCard size={18} />
                      <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: '#fff' }}>Gestión de Métodos de Pago</h3>
                    </div>
                    <button onClick={() => setIsPaymentMethodsModalOpen(false)} style={{ background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer' }}><X size={20} /></button>
                  </div>
                  <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16, maxHeight: '80vh', overflowY: 'auto' }}>
                    <form onSubmit={handleSavePaymentMethod} style={{ background: '#f8fafc', padding: 14, borderRadius: 8, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <h4 style={{ margin: 0, fontSize: 13, fontWeight: 800, color: '#0f172a' }}>Incluir Nuevo Método de Pago</h4>
                      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 2 }}>Nombre *</label>
                          <input
                            required
                            placeholder="Ej: Pago Móvil Banesco, Zelle, Efectivo USD"
                            value={newPmName}
                            onChange={e => setNewPmName(e.target.value)}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', fontSize: 12 }}
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 2 }}>Moneda</label>
                          <select
                            value={newPmCurrency}
                            onChange={e => setNewPmCurrency(e.target.value)}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', fontSize: 12, background: '#fff' }}
                          >
                            <option value="VES">VES</option>
                            <option value="USD">USD</option>
                            <option value="EUR">EUR</option>
                          </select>
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 2 }}>Tipo</label>
                          <select
                            value={newPmType}
                            onChange={e => setNewPmType(e.target.value)}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', fontSize: 12, background: '#fff' }}
                          >
                            <option value="Pago Móvil">Pago Móvil</option>
                            <option value="Transferencia">Transferencia</option>
                            <option value="Efectivo">Efectivo</option>
                            <option value="Punto de Venta">Punto de Venta</option>
                            <option value="Zelle">Zelle</option>
                            <option value="Otro">Otro</option>
                          </select>
                        </div>
                        <div>
                          <label style={{ fontSize: 11, fontWeight: 700, color: '#334155', display: 'block', marginBottom: 2 }}>Cuenta Bancaria Asociada</label>
                          <select
                            value={newPmAccountId}
                            onChange={e => setNewPmAccountId(e.target.value)}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', fontSize: 12, background: '#fff' }}
                          >
                            <option value="">(Ninguna)</option>
                            {auditAccounts.map(acc => (
                              <option key={acc.id} value={acc.id}>
                                {acc.bank_name} ({acc.currency})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                        <button type="submit" disabled={isSubmittingPm} style={{ height: 32, padding: '0 14px', borderRadius: 6, background: '#2D2E32', color: '#fff', border: 'none', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                          {isSubmittingPm ? 'Guardando...' : 'Guardar Método'}
                        </button>
                      </div>
                    </form>

                    <div>
                      <h4 style={{ margin: '0 0 8px 0', fontSize: 13, fontWeight: 800, color: '#0f172a' }}>Métodos de Pago Existentes ({auditPaymentMethods.length})</h4>
                      {auditPaymentMethods.length === 0 ? (
                        <p style={{ fontSize: 12, color: '#94a3b8', margin: 0 }}>No hay métodos de pago configurados.</p>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {auditPaymentMethods.map(pm => (
                            <div key={pm.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#fff', padding: '8px 12px', borderRadius: 6, border: '1px solid var(--border)' }}>
                              <div>
                                <span style={{ fontSize: 12, fontWeight: 700, color: '#0f172a', display: 'block' }}>{pm.name}</span>
                                <span style={{ fontSize: 11, color: '#64748b' }}>{pm.type} • {pm.currency}</span>
                              </div>
                              <Button
                                type="button"
                                variant="danger"
                                className="btn-compact danger-subtle"
                                onClick={() => handleDeletePaymentMethod(pm.id)}
                              >
                                <Trash2 size={11} /> Eliminar
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        );
      })()}

      {/* Tab 4: Respaldo (descarga de datos del negocio) */}
      {activeTab === 'respaldo' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <FolderArchive size={20} style={{ color: '#2D2E32' }} />
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a' }}>Respaldo de datos</h3>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: '#475569' }}>
              Descarga una copia completa de la información del negocio: movimientos de ventas,
              facturas, notas, pedidos, cotizaciones, movimientos bancarios, cuentas por cobrar y
              pagar, clientes, proveedores, inventarios y gastos. El archivo se genera con los datos
              del momento en que presionas el botón.
            </p>
          </Card>

          <Card>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
              <Button
                variant="primary"
                onClick={() => downloadBackup('excel')}
                disabled={isBackupLoading !== null}
                style={{ minWidth: 170, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                title="Descargar respaldo en Excel (una hoja por sección)"
              >
                <Save size={16} /> {isBackupLoading === 'excel' ? 'Generando Excel...' : 'Excel'}
              </Button>
              <Button
                variant="secondary"
                onClick={() => downloadBackup('json')}
                disabled={isBackupLoading !== null}
                style={{ minWidth: 170, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                title="Descargar respaldo en JSON (datos completos)"
              >
                <Database size={16} /> {isBackupLoading === 'json' ? 'Generando JSON...' : 'JSON'}
              </Button>
            </div>
            <p style={{ margin: '12px 0 0', fontSize: 12, color: '#64748b' }}>
              Excel abre cada sección en su propia hoja (Ventas, Pedidos, Bancos, Clientes...).
              JSON contiene los mismos datos en texto estructurado, ideal para copias de seguridad.
            </p>
            {backupMessage && (
              <div
                style={{
                  marginTop: 14,
                  padding: '10px 14px',
                  borderRadius: 8,
                  fontSize: 12.5,
                  fontWeight: 600,
                  border: backupMessage.tone === 'ok' ? '1px solid #bbf7d0' : '1px solid #fecaca',
                  background: backupMessage.tone === 'ok' ? '#f0fdf4' : '#fef2f2',
                  color: backupMessage.tone === 'ok' ? '#15803D' : '#DC2626'
                }}
              >
                {backupMessage.text}
              </div>
            )}
          </Card>

          <Card>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <Shield size={20} style={{ color: '#2D2E32' }} />
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#0f172a' }}>Sesión</h3>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: '#475569' }}>
              Si perdiste un dispositivo o dudas de una conexión, cierra TODAS tus sesiones activas
              (computadoras y móviles) de una sola vez. Este equipo también debe iniciar sesión de nuevo.
            </p>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 14 }}>
              <Button
                variant="primary"
                onClick={handleCloseAllSessions}
                disabled={isClosingAllSessions}
                style={{ minWidth: 260, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}
                title="Revoca todas las sesiones activas de tu usuario"
              >
                <Shield size={16} /> {isClosingAllSessions ? 'Cerrando sesiones...' : 'Cerrar sesión en todos los dispositivos'}
              </Button>
            </div>
            {logoutAllMessage && (
              <div
                style={{
                  marginTop: 14,
                  padding: '10px 14px',
                  borderRadius: 8,
                  fontSize: 12.5,
                  fontWeight: 600,
                  border: logoutAllMessage.tone === 'ok' ? '1px solid #bbf7d0' : '1px solid #fecaca',
                  background: logoutAllMessage.tone === 'ok' ? '#f0fdf4' : '#fef2f2',
                  color: logoutAllMessage.tone === 'ok' ? '#15803D' : '#DC2626'
                }}
              >
                {logoutAllMessage.text}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
