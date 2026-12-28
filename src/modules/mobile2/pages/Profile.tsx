import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import {
  ChevronRight,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  Landmark,
  MapPin,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Save,
  Store,
  Trash2,
  Users
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { getBusinessProfile, saveBusinessProfile } from '../../../lib/businessProfile';
import { canManageUsersRole } from '../../../lib/auth/roles';
import {
  M2_PERMISSION_OPTIONS,
  M2_ROLE_LIMIT,
  M2_USER_ROLES,
  changePassword,
  createBankAccount,
  createBranch,
  createUser,
  defaultPermissionsForM2Role,
  deleteBankAccount,
  deleteBranch,
  exportTenantBackup,
  loadBankAccounts,
  loadBranches,
  loadBusinessProfileFromServer,
  loadUsers,
  saveBusinessProfileToServer,
  updateBankAccount,
  updateBranch,
  updateUser,
  type M2Account,
  type M2BackupResult,
  type M2Branch,
  type M2BranchInput,
  type M2BusinessProfileInput,
  type M2User,
  type M2UserInput,
  type M2UserRole
} from '../data';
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

const PROFILE_HUB = '/movil2/perfil';
const ACCOUNT_TYPES = ['Corriente', 'Ahorro', 'Custodia', 'Efectivo'];
// Total real de usuarios del negocio compartido entre el hub y la subpantalla
// de usuarios: se conserva al navegar para que la tarjeta no parpadee en '—'.
let cachedUserCount: number | null = null;

const ROLE_LABELS: Record<string, string> = {
  gerente: 'Gerente',
  administrador: 'Administrador',
  admin: 'Administrador',
  cajero: 'Cajero',
  cashier: 'Cajero',
  manager: 'Gerente',
  propietario: 'Gerente',
  cliente: 'Cliente'
};

function roleLabel(role?: string | null): string {
  return ROLE_LABELS[(role || '').trim().toLowerCase()] || 'Usuario';
}

function isInactiveAccount(account: M2Account): boolean {
  const status = String(account.status || '').trim().toLowerCase();
  return (
    status === 'inactivo' ||
    status === 'inactiva' ||
    status === 'deshabilitada' ||
    status === 'papelera'
  );
}

function accountDetail(account: M2Account): string {
  return [account.type, account.currency, account.number].filter(Boolean).join(' · ');
}

/** Pantalla hija del perfil: cabecera con flecha de retorno. */
function ProfileScreen({
  title,
  children,
  backTo = PROFILE_HUB
}: {
  title: string;
  children: ReactNode;
  backTo?: string;
}) {
  const navigate = useNavigate();
  return (
    <div className="m2-screen">
      <M2PageHead title={title} onBack={() => navigate(backTo)} />
      {children}
    </div>
  );
}

/* ------------------------------ Hub: Perfil ------------------------------- */

interface HubCounts {
  branches: number | null;
  accounts: number | null;
  users: number | null;
}

/** Entrada de Perfil: cabecera del usuario y 5 accesos a subpantallas. */
export function Mobile2ProfileHub() {
  const navigate = useNavigate();
  const { session, profile, user, role } = useAuth();
  const business = getBusinessProfile();
  const { message, show } = useToast();
  const canManageUsers = canManageUsersRole(profile?.role || role, session?.mode);

  const [counts, setCounts] = useState<HubCounts>({
    branches: null,
    accounts: null,
    users: cachedUserCount
  });

  const [isPasswordOpen, setIsPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [isSavingPassword, setIsSavingPassword] = useState(false);

  useEffect(() => {
    let active = true;

    const refreshUserCount = () => {
      if (!canManageUsers) return;
      loadUsers().then((result) => {
        if (!active || !result.ok) return;
        const count = (result.data || []).length;
        cachedUserCount = count;
        setCounts((current) => ({ ...current, users: count }));
      });
    };

    Promise.allSettled([loadBranches(), loadBankAccounts()]).then(([branches, accounts]) => {
      if (!active) return;
      setCounts((current) => ({
        ...current,
        branches:
          branches.status === 'fulfilled' && branches.value.ok
            ? (branches.value.data || []).length
            : null,
        accounts:
          accounts.status === 'fulfilled' && accounts.value.ok
            ? (accounts.value.data || []).length
            : null
      }));
    });

    refreshUserCount();

    const handleFocus = () => refreshUserCount();
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);

    return () => {
      active = false;
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [canManageUsers]);

  const countText = (value: number | null, suffix = '') => {
    if (value === null) return '—';
    return `${value}${suffix}`;
  };

  const displayName = profile?.name || user?.email || 'Usuario';
  const initials =
    profile?.initials ||
    displayName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join('')
      .toUpperCase() ||
    'US';
  const email = profile?.email || user?.email || '';
  const isLocalSession = session?.mode === 'local';

  const cards: Array<{
    to: string;
    label: string;
    sub: string;
    meta: string;
    tone: string;
    icon: typeof Store;
  }> = [
    {
      to: `${PROFILE_HUB}/negocio`,
      label: 'Negocio',
      sub: 'Identificación y datos fiscales',
      meta: business.rif || 'Sin RIF',
      tone: 'yellow',
      icon: Store
    },
    {
      to: `${PROFILE_HUB}/sedes`,
      label: 'Sedes',
      sub: 'Sucursales y almacenes',
      meta: countText(counts.branches, counts.branches === 1 ? ' sede' : ' sedes'),
      tone: 'dark',
      icon: MapPin
    },
    {
      to: `${PROFILE_HUB}/cuentas`,
      label: 'Incluir cuenta',
      sub: 'Cuentas bancarias',
      meta: countText(counts.accounts, counts.accounts === 1 ? ' activa' : ' activas'),
      tone: 'green',
      icon: Landmark
    },
    ...(canManageUsers
      ? [
          {
            to: `${PROFILE_HUB}/usuarios`,
            label: 'Usuarios registrados',
            sub: 'Permisos por rol',
            meta: countText(counts.users, counts.users === 1 ? ' usuario' : ' usuarios'),
            tone: 'red',
            icon: Users
          }
        ]
      : []),
    {
      to: `${PROFILE_HUB}/respaldo`,
      label: 'Respaldo',
      sub: 'Descargar la base del negocio',
      meta: 'JSON',
      tone: 'white',
      icon: Database
    }
  ];

  const openPasswordSheet = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowPasswords(false);
    setPasswordError(null);
    setIsPasswordOpen(true);
  };

  const closePasswordSheet = () => {
    if (isSavingPassword) return;
    setIsPasswordOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError(null);
  };

  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    if (isSavingPassword) return;
    setPasswordError(null);

    if (!currentPassword || !newPassword) {
      setPasswordError('Completa tu contraseña actual y la nueva contraseña.');
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError('La nueva contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('La nueva contraseña y su confirmación no coinciden.');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError('La nueva contraseña debe ser distinta a la actual.');
      return;
    }

    setIsSavingPassword(true);
    const result = await changePassword(currentPassword, newPassword);
    setIsSavingPassword(false);
    if (!result.ok) {
      setPasswordError(result.error || 'No se pudo cambiar la contraseña.');
      return;
    }
    setIsPasswordOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    show(result.data?.message || 'Contraseña actualizada correctamente.');
  };

  return (
    <div className="m2-screen">
      <M2PageHead title="Perfil" onBack={() => navigate('/movil2')} />

      <header className="m2-profilehub">
        <span className="m2-profilehub__avatar" aria-hidden="true">
          {initials}
        </span>
        <div className="m2-profilehub__main">
          <span className="m2-profilehub__name">{displayName}</span>
          <span className="m2-profilehub__role">
            {roleLabel(profile?.role)} · {business.businessName}
          </span>
          {email ? <span className="m2-profilehub__email">{email}</span> : null}
        </div>
      </header>

      <nav className="m2-hubgrid m2-hubgrid--compact" aria-label="Ajustes del perfil">
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.to}
              type="button"
              className={`m2-hubcard m2-hubcard--${card.tone}`}
              onClick={() => navigate(card.to)}
            >
              <span className="m2-hubcard__icon">
                <Icon size={30} strokeWidth={2.1} aria-hidden="true" />
              </span>
              <span className="m2-hubcard__label">{card.label}</span>
              <span className="m2-hubcard__sub">{card.sub}</span>
              <span className="m2-hubcard__meta">{card.meta}</span>
            </button>
          );
        })}
      </nav>

      <section className="m2-profile__section" aria-labelledby="m2-profile-security-title">
        <div className="m2-profile__section-head">
          <h2 id="m2-profile-security-title" className="m2-profile__section-title">
            Seguridad
          </h2>
        </div>
        <div className="m2-profile__card">
          {isLocalSession ? (
            <p className="m2-profile__hint">
              Estás en modo local con clave de acceso; el cambio de contraseña solo aplica a
              usuarios que inician sesión con correo y contraseña.
            </p>
          ) : (
            <>
              <p className="m2-profile__hint">
                Cambia la contraseña de tu usuario. Te pediremos la contraseña actual para
                confirmarlo.
              </p>
              <button
                type="button"
                className="m2-btn m2-btn--primary m2-btn--block"
                onClick={openPasswordSheet}
              >
                <KeyRound size={18} strokeWidth={2.4} aria-hidden="true" />
                Cambiar contraseña
              </button>
            </>
          )}
        </div>
      </section>

      {isPasswordOpen ? (
        <M2Sheet title="Cambiar contraseña" onClose={closePasswordSheet}>
          <form className="m2-stack" onSubmit={handleChangePassword} noValidate>
            <label className="m2-field">
              <span className="m2-field__label">Contraseña actual</span>
              <input
                className="m2-input"
                type={showPasswords ? 'text' : 'password'}
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                disabled={isSavingPassword}
              />
            </label>

            <label className="m2-field">
              <span className="m2-field__label">Nueva contraseña</span>
              <input
                className="m2-input"
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                disabled={isSavingPassword}
              />
            </label>

            <label className="m2-field">
              <span className="m2-field__label">Confirmar nueva contraseña</span>
              <input
                className="m2-input"
                type={showPasswords ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                disabled={isSavingPassword}
              />
            </label>

            <button
              type="button"
              className="m2-linkbtn m2-linkbtn--row"
              onClick={() => setShowPasswords((current) => !current)}
            >
              {showPasswords ? (
                <EyeOff size={15} strokeWidth={2.4} aria-hidden="true" />
              ) : (
                <Eye size={15} strokeWidth={2.4} aria-hidden="true" />
              )}
              {showPasswords ? 'Ocultar contraseñas' : 'Mostrar contraseñas'}
            </button>

            <p className="m2-meta">
              Mínimo 6 caracteres. La nueva contraseña debe ser distinta a la actual.
            </p>

            {passwordError ? <M2Error message={passwordError} /> : null}

            <div className="m2-sheet__actions">
              <button
                type="submit"
                className="m2-btn m2-btn--primary m2-btn--block"
                disabled={isSavingPassword}
              >
                {isSavingPassword ? 'Guardando…' : 'Guardar contraseña'}
              </button>
              <button
                type="button"
                className="m2-btn m2-btn--quiet m2-btn--block"
                onClick={closePasswordSheet}
                disabled={isSavingPassword}
              >
                Cancelar
              </button>
            </div>
          </form>
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </div>
  );
}

/* --------------------------- Subpantalla: Negocio ------------------------- */

const EMPTY_BUSINESS_FORM: M2BusinessProfileInput = {
  businessName: '',
  rif: '',
  email: '',
  address: '',
  phone: '',
  whatsapp: ''
};

function validateBusinessForm(form: M2BusinessProfileInput): string | null {
  if (form.businessName.trim().length < 2) return 'El nombre de la empresa es obligatorio.';
  if (!/^[JVGPE]-?\d{7,9}(-\d)?$/i.test(form.rif.trim())) {
    return 'El RIF debe tener formato fiscal válido (ej. J-00000000-1).';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
    return 'Ingresa un correo electrónico válido.';
  }
  if (form.address.trim().length < 3) return 'La dirección fiscal es obligatoria.';
  if (form.phone.replace(/\D/g, '').length < 7) return 'Ingresa un número de teléfono válido.';
  if (form.whatsapp.trim() && form.whatsapp.replace(/\D/g, '').length < 7) {
    return 'El número de WhatsApp no es válido.';
  }
  return null;
}

/** Edición exclusiva de los 6 datos fiscales del negocio. */
export function Mobile2ProfileBusiness() {
  const { message, show } = useToast();
  const [form, setForm] = useState<M2BusinessProfileInput>(EMPTY_BUSINESS_FORM);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    loadBusinessProfileFromServer().then((result) => {
      if (!active) return;
      const local = getBusinessProfile();
      const fallback: M2BusinessProfileInput = {
        businessName: local.businessName,
        rif: local.rif,
        email: local.email,
        address: local.address,
        phone: local.phone,
        whatsapp: local.whatsapp
      };
      if (result.ok && result.data) {
        setForm({
          businessName: result.data.businessName || fallback.businessName,
          rif: result.data.rif || fallback.rif,
          email: result.data.email || fallback.email,
          address: result.data.address || fallback.address,
          phone: result.data.phone || fallback.phone,
          whatsapp: result.data.whatsapp || fallback.whatsapp
        });
        setLoadError(null);
      } else {
        setForm(fallback);
        setLoadError(result.error || 'No se pudieron cargar los datos del servidor.');
      }
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [attempt]);

  const setField = (key: keyof M2BusinessProfileInput, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    setFormError(null);

    const problem = validateBusinessForm(form);
    if (problem) {
      setFormError(problem);
      return;
    }

    const clean: M2BusinessProfileInput = {
      businessName: form.businessName.trim(),
      rif: form.rif.trim().toUpperCase(),
      email: form.email.trim(),
      address: form.address.trim(),
      phone: form.phone.trim(),
      whatsapp: form.whatsapp.trim()
    };

    setIsSaving(true);
    const result = await saveBusinessProfileToServer(clean);
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo guardar el perfil del negocio.');
      return;
    }
    // La misma copia local alimenta la marca, la tienda y el resto de Móvil 2.
    saveBusinessProfile(clean);
    const warnings = result.data?.warnings || [];
    show(warnings.length > 0 ? `Guardado con avisos: ${warnings[0]}` : 'Datos del negocio guardados.');
  };

  return (
    <ProfileScreen title="Negocio">
      {isLoading ? <M2Loading label="Cargando datos del negocio…" /> : null}

      {!isLoading ? (
        <>
          {loadError ? (
            <div className="m2-stack">
              <M2Error message={loadError} />
              <button
                type="button"
                className="m2-btn m2-btn--quiet m2-btn--block"
                onClick={() => setAttempt((value) => value + 1)}
              >
                <RefreshCw size={16} strokeWidth={2.4} aria-hidden="true" />
                Reintentar
              </button>
            </div>
          ) : null}

          <form className="m2-stack" onSubmit={submit} noValidate>
            <label className="m2-field">
              <span className="m2-field__label">Nombre de la empresa</span>
              <input
                className="m2-input"
                value={form.businessName}
                onChange={(event) => setField('businessName', event.target.value)}
                maxLength={120}
                disabled={isSaving}
              />
            </label>

            <label className="m2-field">
              <span className="m2-field__label">RIF</span>
              <input
                className="m2-input"
                value={form.rif}
                onChange={(event) => setField('rif', event.target.value.toUpperCase())}
                placeholder="J-00000000-1"
                maxLength={15}
                disabled={isSaving}
              />
              <span className="m2-meta">Ejemplo: J-12345678-9.</span>
            </label>

            <label className="m2-field">
              <span className="m2-field__label">Correo</span>
              <input
                className="m2-input"
                type="email"
                inputMode="email"
                value={form.email}
                onChange={(event) => setField('email', event.target.value)}
                placeholder="contacto@tunegocio.com"
                disabled={isSaving}
              />
            </label>

            <label className="m2-field">
              <span className="m2-field__label">Dirección fiscal</span>
              <input
                className="m2-input"
                value={form.address}
                onChange={(event) => setField('address', event.target.value)}
                maxLength={180}
                disabled={isSaving}
              />
            </label>

            <div className="m2-grid-2">
              <label className="m2-field">
                <span className="m2-field__label">Teléfono</span>
                <input
                  className="m2-input"
                  inputMode="tel"
                  value={form.phone}
                  onChange={(event) => setField('phone', event.target.value)}
                  placeholder="+58 412-0000000"
                  disabled={isSaving}
                />
              </label>
              <label className="m2-field">
                <span className="m2-field__label">WhatsApp</span>
                <input
                  className="m2-input"
                  inputMode="tel"
                  value={form.whatsapp}
                  onChange={(event) => setField('whatsapp', event.target.value)}
                  placeholder="+58 412-0000000"
                  disabled={isSaving}
                />
              </label>
            </div>

            {formError ? <M2Error message={formError} /> : null}

            <button
              type="submit"
              className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
              disabled={isSaving}
            >
              <Save size={18} strokeWidth={2.4} aria-hidden="true" />
              {isSaving ? 'Guardando…' : 'Guardar'}
            </button>
          </form>
        </>
      ) : null}

      <M2Toast message={message} />
    </ProfileScreen>
  );
}

/* --------------------------- Subpantalla: Sedes --------------------------- */

export function Mobile2ProfileBranches() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<M2Branch[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    loadBranches().then((result) => {
      if (!active) return;
      if (result.ok) {
        setRows(result.data || []);
        setError(null);
      } else {
        setError(result.error || 'No se pudieron cargar las sedes.');
      }
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [attempt]);

  return (
    <ProfileScreen title="Sedes">
      <button
        type="button"
        className="m2-btn m2-btn--primary m2-btn--block"
        onClick={() => navigate(`${PROFILE_HUB}/sedes/nueva`)}
      >
        <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
        Agregar sede
      </button>

      {error ? (
        <div className="m2-stack">
          <M2Error message={error} />
          <button
            type="button"
            className="m2-btn m2-btn--quiet m2-btn--block"
            onClick={() => setAttempt((value) => value + 1)}
          >
            <RefreshCw size={16} strokeWidth={2.4} aria-hidden="true" />
            Reintentar
          </button>
        </div>
      ) : isLoading ? (
        <M2Loading label="Cargando sedes…" />
      ) : rows.length === 0 ? (
        <div className="m2-profile__card">
          <M2Empty
            icon={<MapPin size={26} strokeWidth={2} aria-hidden="true" />}
            title="Sin sedes registradas"
            hint="Agrega la primera sede o almacén del negocio."
          />
        </div>
      ) : (
        <div className="m2-list">
          {rows.map((branch) => (
            <button
              key={branch.id}
              type="button"
              className="m2-accountrow"
              onClick={() => navigate(`${PROFILE_HUB}/sedes/${encodeURIComponent(branch.id)}`)}
              aria-label={`Editar la sede ${branch.name}`}
            >
              <span className="m2-accountrow__main">
                <span className="m2-accountrow__name">{branch.name}</span>
                <span className="m2-accountrow__sub">
                  {[branch.code, branch.address].filter(Boolean).join(' · ') || 'Sede del negocio'}
                </span>
              </span>
              <span className="m2-accountrow__side">
                <span className={`m2-badge ${branch.status === 'Habilitada' ? 'm2-badge--ok' : 'm2-badge--warn'}`}>
                  {branch.status}
                </span>
              </span>
              <ChevronRight
                size={18}
                strokeWidth={2.4}
                className="m2-accountrow__chevron"
                aria-hidden="true"
              />
            </button>
          ))}
        </div>
      )}
    </ProfileScreen>
  );
}

const EMPTY_BRANCH_FORM: M2BranchInput = {
  code: '',
  name: '',
  address: '',
  phone: '',
  status: 'Habilitada'
};

/** Alta y edición de una sede, con retorno a la lista de sedes. */
export function Mobile2BranchForm() {
  const navigate = useNavigate();
  const { branchId } = useParams();
  const isEdit = Boolean(branchId);
  const { message, show } = useToast();

  const [form, setForm] = useState<M2BranchInput>(EMPTY_BRANCH_FORM);
  const [isLoading, setIsLoading] = useState(isEdit);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [branchName, setBranchName] = useState('');

  useEffect(() => {
    if (!isEdit) {
      setForm({ ...EMPTY_BRANCH_FORM, code: 'SUC-01' });
      return;
    }
    let active = true;
    loadBranches().then((result) => {
      if (!active) return;
      if (result.ok) {
        const found = (result.data || []).find((row) => row.id === branchId);
        if (found) {
          setBranchName(found.name);
          setForm({
            code: found.code,
            name: found.name,
            address: found.address,
            phone: found.phone,
            status: found.status
          });
        } else {
          setLoadError('La sede ya no existe o fue eliminada.');
        }
      } else {
        setLoadError(result.error || 'No se pudo cargar la sede.');
      }
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [branchId, isEdit]);

  const setField = (key: keyof M2BranchInput, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    setFormError(null);
    if (!form.name.trim()) {
      setFormError('Escribe el nombre de la sede o almacén.');
      return;
    }
    const clean: M2BranchInput = {
      code: form.code.trim() || 'SUC-01',
      name: form.name.trim(),
      address: form.address.trim(),
      phone: form.phone.trim(),
      status: form.status
    };
    setIsSaving(true);
    const result =
      isEdit && branchId ? await updateBranch(branchId, clean) : await createBranch(clean);
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo guardar la sede.');
      return;
    }
    show(isEdit ? 'Sede actualizada.' : 'Sede guardada.');
    navigate(`${PROFILE_HUB}/sedes`);
  };

  const remove = async () => {
    if (!branchId || isSaving) return;
    setIsSaving(true);
    const result = await deleteBranch(branchId);
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo eliminar la sede.');
      return;
    }
    show('Sede eliminada.');
    navigate(`${PROFILE_HUB}/sedes`);
  };

  return (
    <ProfileScreen
      title={isEdit ? 'Editar sede' : 'Nueva sede'}
      backTo={`${PROFILE_HUB}/sedes`}
    >
      {isLoading ? <M2Loading label="Cargando sede…" /> : null}
      {loadError ? <M2Error message={loadError} /> : null}

      {!isLoading && !loadError ? (
        <form className="m2-stack" onSubmit={submit} noValidate>
          <label className="m2-field">
            <span className="m2-field__label">Código</span>
            <input
              className="m2-input"
              value={form.code}
              onChange={(event) => setField('code', event.target.value.toUpperCase())}
              placeholder="SUC-01"
              maxLength={12}
              disabled={isSaving}
            />
          </label>

          <label className="m2-field">
            <span className="m2-field__label">Nombre de la sede</span>
            <input
              className="m2-input"
              value={form.name}
              onChange={(event) => setField('name', event.target.value)}
              placeholder="Sucursal Principal"
              maxLength={80}
              disabled={isSaving}
            />
          </label>

          <label className="m2-field">
            <span className="m2-field__label">Dirección</span>
            <input
              className="m2-input"
              value={form.address}
              onChange={(event) => setField('address', event.target.value)}
              maxLength={180}
              disabled={isSaving}
            />
          </label>

          <label className="m2-field">
            <span className="m2-field__label">Teléfono</span>
            <input
              className="m2-input"
              inputMode="tel"
              value={form.phone}
              onChange={(event) => setField('phone', event.target.value)}
              placeholder="+58 412-0000000"
              disabled={isSaving}
            />
          </label>

          <label className="m2-field">
            <span className="m2-field__label">Estado</span>
            <select
              className="m2-select"
              value={form.status}
              onChange={(event) =>
                setField('status', event.target.value === 'Deshabilitada' ? 'Deshabilitada' : 'Habilitada')
              }
              disabled={isSaving}
            >
              <option value="Habilitada">Habilitada</option>
              <option value="Deshabilitada">Deshabilitada</option>
            </select>
          </label>

          {formError ? <M2Error message={formError} /> : null}

          {isConfirmingDelete ? (
            <div className="m2-confirm" role="alert">
              <p className="m2-confirm__text">
                ¿Eliminar la sede «{branchName}»? Esta acción no se puede deshacer.
              </p>
              <div className="m2-sheet__actions-row">
                <button
                  type="button"
                  className="m2-btn m2-btn--quiet"
                  onClick={() => setIsConfirmingDelete(false)}
                  disabled={isSaving}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  className="m2-btn m2-btn--danger"
                  onClick={() => void remove()}
                  disabled={isSaving}
                >
                  {isSaving ? 'Eliminando…' : 'Sí, eliminar'}
                </button>
              </div>
            </div>
          ) : (
            <div className="m2-sheet__actions">
              <button
                type="submit"
                className="m2-btn m2-btn--primary m2-btn--block"
                disabled={isSaving}
              >
                {isSaving ? 'Guardando…' : isEdit ? 'Guardar cambios' : 'Crear sede'}
              </button>
              {isEdit ? (
                <button
                  type="button"
                  className="m2-btn m2-btn--quiet m2-btn--block"
                  onClick={() => setIsConfirmingDelete(true)}
                  disabled={isSaving}
                >
                  <Trash2 size={17} strokeWidth={2.4} aria-hidden="true" />
                  Eliminar sede
                </button>
              ) : null}
            </div>
          )}
        </form>
      ) : null}

      <M2Toast message={message} />
    </ProfileScreen>
  );
}

/* ----------------------- Subpantalla: Cuentas bancarias ------------------- */

/** Cuentas bancarias del negocio: crear, modificar e inactivar (baja lógica). */
export function Mobile2ProfileAccounts() {
  const navigate = useNavigate();
  const { message, show } = useToast();

  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [sheetMode, setSheetMode] = useState<'new' | 'edit' | null>(null);
  const [editingAccount, setEditingAccount] = useState<M2Account | null>(null);
  const [accName, setAccName] = useState('');
  const [accNumber, setAccNumber] = useState('');
  const [accType, setAccType] = useState('Corriente');
  const [accCurrency, setAccCurrency] = useState<'USD' | 'VES'>('VES');
  const [accBalance, setAccBalance] = useState('0');
  const [accError, setAccError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirmingDeactivate, setIsConfirmingDeactivate] = useState(false);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(null);
    loadBankAccounts(true).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setError(result.error || 'No se pudieron cargar las cuentas bancarias.');
      } else {
        setAccounts(result.data || []);
      }
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const reload = () => setReloadKey((key) => key + 1);

  const openNew = () => {
    setEditingAccount(null);
    setAccName('');
    setAccNumber('');
    setAccType('Corriente');
    setAccCurrency('VES');
    setAccBalance('0');
    setAccError(null);
    setIsConfirmingDeactivate(false);
    setSheetMode('new');
  };

  const openEdit = (account: M2Account) => {
    setEditingAccount(account);
    setAccName(account.name);
    setAccNumber(account.number || '');
    setAccType(account.type || 'Corriente');
    setAccCurrency(account.currency);
    setAccBalance(String(account.balance ?? 0));
    setAccError(null);
    setIsConfirmingDeactivate(false);
    setSheetMode('edit');
  };

  const closeSheet = () => {
    if (isSaving) return;
    setSheetMode(null);
    setEditingAccount(null);
    setAccError(null);
    setIsConfirmingDeactivate(false);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    const name = accName.trim();
    if (!name) {
      setAccError('Escribe un nombre para la cuenta (por ejemplo, Banesco o Caja).');
      return;
    }
    setIsSaving(true);
    setAccError(null);

    if (sheetMode === 'edit' && editingAccount) {
      const result = await updateBankAccount(editingAccount.id, {
        bank_name: name,
        account_number: accNumber.trim() || '-',
        account_type: accType
      });
      setIsSaving(false);
      if (!result.ok) {
        setAccError(result.error || 'No se pudo actualizar la cuenta bancaria.');
        return;
      }
      setSheetMode(null);
      setEditingAccount(null);
      show('Cuenta bancaria actualizada.');
      reload();
      return;
    }

    const parsedBalance = parseFloat(accBalance.replace(',', '.'));
    const result = await createBankAccount({
      bank_name: name,
      account_number: accNumber.trim() || '-',
      account_type: accType,
      currency: accCurrency,
      balance: Number.isFinite(parsedBalance) ? parsedBalance : 0,
      status: 'Activo'
    });
    setIsSaving(false);
    if (!result.ok) {
      setAccError(result.error || 'No se pudo crear la cuenta bancaria.');
      return;
    }
    setSheetMode(null);
    show('Cuenta bancaria creada.');
    reload();
  };

  const deactivate = async () => {
    if (!editingAccount || isSaving) return;
    setIsSaving(true);
    setAccError(null);
    const name = editingAccount.name;
    const result = await deleteBankAccount(editingAccount.id, false);
    setIsSaving(false);
    if (!result.ok) {
      setAccError(result.error || 'No se pudo inactivar la cuenta bancaria.');
      return;
    }
    setSheetMode(null);
    setEditingAccount(null);
    setIsConfirmingDeactivate(false);
    show(`Cuenta "${name}" inactivada. Su historial se conserva.`);
    reload();
  };

  const reactivate = async () => {
    if (!editingAccount || isSaving) return;
    setIsSaving(true);
    setAccError(null);
    const name = editingAccount.name;
    const result = await updateBankAccount(editingAccount.id, { status: 'Activo' });
    setIsSaving(false);
    if (!result.ok) {
      setAccError(result.error || 'No se pudo reactivar la cuenta bancaria.');
      return;
    }
    setSheetMode(null);
    setEditingAccount(null);
    show(`Cuenta "${name}" reactivada.`);
    reload();
  };

  const activeAccounts = accounts.filter((account) => !isInactiveAccount(account));
  const inactiveAccounts = accounts.filter(isInactiveAccount);
  const accountTypeOptions =
    editingAccount?.type && !ACCOUNT_TYPES.includes(editingAccount.type)
      ? [...ACCOUNT_TYPES, editingAccount.type]
      : ACCOUNT_TYPES;

  return (
    <ProfileScreen title="Incluir cuenta">
      <div className="m2-card m2-accounts-total">
        <span className="m2-meta">Cuentas activas</span>
        <span className="m2-amount m2-amount--xl">{activeAccounts.length}</span>
        <span className="m2-meta">
          {inactiveAccounts.length > 0
            ? `${inactiveAccounts.length} inactiva${inactiveAccounts.length === 1 ? '' : 's'} con historial conservado`
            : 'Todas las cuentas están activas'}
        </span>
      </div>

      <button type="button" className="m2-btn m2-btn--primary m2-btn--block" onClick={openNew}>
        <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
        Nueva cuenta
      </button>

      {error ? (
        <div className="m2-stack">
          <M2Error message={error} />
          <button type="button" className="m2-btn m2-btn--quiet m2-btn--block" onClick={reload}>
            <RefreshCw size={16} strokeWidth={2.4} aria-hidden="true" />
            Reintentar
          </button>
        </div>
      ) : isLoading ? (
        <M2Loading label="Cargando cuentas…" />
      ) : accounts.length === 0 ? (
        <div className="m2-profile__card">
          <M2Empty
            icon={<Landmark size={26} strokeWidth={2} aria-hidden="true" />}
            title="Sin cuentas bancarias"
            hint="Crea tu primera cuenta para usarla en cobros y pagos."
          />
        </div>
      ) : (
        <div className="m2-stack">
          {activeAccounts.map((account) => (
            <div key={account.id} className="m2-accountitem">
              <div className="m2-accountitem__info">
                <span className="m2-accountrow__name">{account.name}</span>
                <span className="m2-accountrow__sub">{accountDetail(account)}</span>
                <span className="m2-accountrow__amount">
                  {account.currency === 'VES'
                    ? formatBs(account.balance || 0)
                    : formatUsd(account.balance || 0)}
                </span>
              </div>
              <div className="m2-accountitem__actions">
                <button
                  type="button"
                  className="m2-btn m2-btn--quiet m2-btn--sm"
                  onClick={() => openEdit(account)}
                >
                  <Pencil size={15} strokeWidth={2.4} aria-hidden="true" />
                  Modificar
                </button>
                <button
                  type="button"
                  className="m2-btn m2-btn--sm"
                  onClick={() => {
                    openEdit(account);
                    setIsConfirmingDeactivate(true);
                  }}
                >
                  <Power size={15} strokeWidth={2.4} aria-hidden="true" />
                  Inactivar
                </button>
              </div>
            </div>
          ))}

          {inactiveAccounts.length > 0 ? (
            <>
              <span className="m2-profile__subhead">Inactivas</span>
              {inactiveAccounts.map((account) => (
                <div key={account.id} className="m2-accountitem m2-accountitem--inactive">
                  <div className="m2-accountitem__info">
                    <span className="m2-accountrow__name">{account.name}</span>
                    <span className="m2-accountrow__sub">{accountDetail(account)}</span>
                  </div>
                  <div className="m2-accountitem__actions">
                    <button
                      type="button"
                      className="m2-btn m2-btn--green m2-btn--sm"
                      onClick={() => openEdit(account)}
                    >
                      <RotateCcw size={15} strokeWidth={2.4} aria-hidden="true" />
                      Reactivar
                    </button>
                  </div>
                </div>
              ))}
            </>
          ) : null}
        </div>
      )}

      {sheetMode ? (
        <M2Sheet
          title={sheetMode === 'new' ? 'Nueva cuenta bancaria' : 'Editar cuenta bancaria'}
          onClose={closeSheet}
        >
          <form className="m2-stack" onSubmit={save} noValidate>
            <label className="m2-field">
              <span className="m2-field__label">Nombre de la cuenta</span>
              <input
                className="m2-input"
                value={accName}
                onChange={(event) => setAccName(event.target.value)}
                placeholder="Ej. Banesco Principal o Caja"
                maxLength={80}
                disabled={isSaving}
              />
            </label>

            <label className="m2-field">
              <span className="m2-field__label">Número de cuenta</span>
              <input
                className="m2-input"
                value={accNumber}
                onChange={(event) => setAccNumber(event.target.value)}
                placeholder="Opcional"
                maxLength={40}
                disabled={isSaving}
              />
            </label>

            <div className="m2-grid-2">
              <label className="m2-field">
                <span className="m2-field__label">Tipo</span>
                <select
                  className="m2-select"
                  value={accType}
                  onChange={(event) => setAccType(event.target.value)}
                  disabled={isSaving}
                >
                  {accountTypeOptions.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </label>
              <label className="m2-field">
                <span className="m2-field__label">Moneda</span>
                <select
                  className="m2-select"
                  value={accCurrency}
                  onChange={(event) => setAccCurrency(event.target.value === 'USD' ? 'USD' : 'VES')}
                  disabled={isSaving || sheetMode === 'edit'}
                >
                  <option value="VES">Bolívares (VES)</option>
                  <option value="USD">Dólares (USD)</option>
                </select>
              </label>
            </div>

            {sheetMode === 'new' ? (
              <label className="m2-field">
                <span className="m2-field__label">Saldo inicial</span>
                <input
                  className="m2-input"
                  inputMode="decimal"
                  value={accBalance}
                  onChange={(event) => setAccBalance(event.target.value)}
                  placeholder="0,00"
                  disabled={isSaving}
                />
                <span className="m2-meta">En la moneda de la cuenta. Puedes dejarlo en cero.</span>
              </label>
            ) : (
              <p className="m2-meta">
                La moneda no se modifica después de crear la cuenta. El saldo actual es{' '}
                {editingAccount?.currency === 'VES'
                  ? formatBs(editingAccount?.balance || 0)
                  : formatUsd(editingAccount?.balance || 0)}.
              </p>
            )}

            {sheetMode === 'edit' && editingAccount ? (
              <button
                type="button"
                className="m2-linkbtn m2-linkbtn--row"
                onClick={() => {
                  const id = editingAccount.id;
                  setSheetMode(null);
                  setEditingAccount(null);
                  navigate(`/movil2/cuentas/bancos/${encodeURIComponent(id)}`);
                }}
                disabled={isSaving}
              >
                Ver movimientos de la cuenta
                <ChevronRight size={15} strokeWidth={2.6} aria-hidden="true" />
              </button>
            ) : null}

            {accError ? <M2Error message={accError} /> : null}

            {isConfirmingDeactivate && editingAccount ? (
              <div className="m2-confirm" role="alert">
                <p className="m2-confirm__text">
                  ¿Inactivar «{editingAccount.name}»? Dejará de aparecer para cobros y pagos, pero
                  su historial se conserva.
                </p>
                <div className="m2-sheet__actions-row">
                  <button
                    type="button"
                    className="m2-btn m2-btn--quiet"
                    onClick={() => setIsConfirmingDeactivate(false)}
                    disabled={isSaving}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="m2-btn m2-btn--danger"
                    onClick={() => void deactivate()}
                    disabled={isSaving}
                  >
                    {isSaving ? 'Inactivando…' : 'Sí, inactivar'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="m2-sheet__actions">
                <button
                  type="submit"
                  className="m2-btn m2-btn--primary m2-btn--block"
                  disabled={isSaving}
                >
                  {isSaving
                    ? 'Guardando…'
                    : sheetMode === 'new'
                      ? 'Crear cuenta'
                      : 'Guardar cambios'}
                </button>

                {sheetMode === 'edit' && editingAccount ? (
                  isInactiveAccount(editingAccount) ? (
                    <button
                      type="button"
                      className="m2-btn m2-btn--green m2-btn--block"
                      onClick={() => void reactivate()}
                      disabled={isSaving}
                    >
                      <RotateCcw size={17} strokeWidth={2.4} aria-hidden="true" />
                      Reactivar cuenta
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="m2-btn m2-btn--quiet m2-btn--block"
                      onClick={() => setIsConfirmingDeactivate(true)}
                      disabled={isSaving}
                    >
                      <Trash2 size={17} strokeWidth={2.4} aria-hidden="true" />
                      Inactivar cuenta
                    </button>
                  )
                ) : null}
              </div>
            )}
          </form>
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </ProfileScreen>
  );
}

/* ----------------------- Subpantalla: Usuarios registrados ---------------- */

const EMPTY_USER_FORM: M2UserInput = {
  name: '',
  email: '',
  password: '',
  role: 'Cajero',
  title: '',
  active: true,
  permissions: defaultPermissionsForM2Role('Cajero')
};

/** Altas y permisos de los 3 usuarios del negocio (Gerente, Administrador, Cajero). */
export function Mobile2ProfileUsers() {
  const { profile, role, session } = useAuth();
  const canManageUsers = canManageUsersRole(profile?.role || role, session?.mode);
  const { message, show } = useToast();

  const [users, setUsers] = useState<M2User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<M2User | null>(null);
  const [form, setForm] = useState<M2UserInput>(EMPTY_USER_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let active = true;
    if (!canManageUsers) {
      setIsLoading(false);
      return () => {
        active = false;
      };
    }
    setIsLoading(true);
    loadUsers().then((result) => {
      if (!active) return;
      if (result.ok) {
        const rows = result.data || [];
        cachedUserCount = rows.length;
        setUsers(rows);
        setError(null);
      } else {
        setError(result.error || 'No se pudieron cargar los usuarios.');
      }
      setIsLoading(false);
    });
    return () => {
      active = false;
    };
  }, [reloadKey, canManageUsers]);

  const reload = () => setReloadKey((key) => key + 1);

  const slots = useMemo(
    () =>
      M2_USER_ROLES.map((option) => ({
        ...option,
        user: users.find((row) => row.role === option.role) || null
      })),
    [users]
  );
  const occupiedSlots = slots.filter((slot) => slot.user).length;
  const limitReached = occupiedSlots >= M2_ROLE_LIMIT;
  const extraUsers = Math.max(0, users.length - occupiedSlots);

  const takenBy = (role: M2UserRole, exceptId?: string) =>
    users.find((row) => row.role === role && row.id !== exceptId) || null;

  const openNew = (preferredRole?: M2UserRole) => {
    const freeRole =
      preferredRole && !takenBy(preferredRole)
        ? preferredRole
        : M2_USER_ROLES.map((option) => option.role).find((role) => !takenBy(role)) || 'Cajero';
    setEditing(null);
    setForm({
      ...EMPTY_USER_FORM,
      role: freeRole,
      title: freeRole,
      permissions: defaultPermissionsForM2Role(freeRole)
    });
    setFormError(null);
    setSheetOpen(true);
  };

  const openEdit = (user: M2User) => {
    setEditing(user);
    setForm({
      name: user.name,
      email: user.email,
      password: '',
      role: user.role,
      title: user.title,
      active: user.active,
      permissions:
        user.permissions.length > 0
          ? user.permissions
          : defaultPermissionsForM2Role(user.role)
    });
    setFormError(null);
    setSheetOpen(true);
  };

  const closeSheet = () => {
    if (isSaving) return;
    setSheetOpen(false);
    setEditing(null);
    setFormError(null);
  };

  const setRole = (role: M2UserRole) => {
    setForm((current) => ({
      ...current,
      role,
      permissions: defaultPermissionsForM2Role(role)
    }));
  };

  const togglePermission = (key: string) => {
    setForm((current) => ({
      ...current,
      permissions: current.permissions.includes(key)
        ? current.permissions.filter((perm) => perm !== key)
        : [...current.permissions, key]
    }));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (isSaving) return;
    setFormError(null);

    const name = form.name.trim();
    const email = form.email.trim().toLowerCase();
    if (!name) {
      setFormError('Escribe el nombre del usuario.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFormError('Ingresa un correo electrónico válido.');
      return;
    }
    if (!editing && (form.password || '').length < 6) {
      setFormError('La contraseña inicial debe tener al menos 6 caracteres.');
      return;
    }
    if (editing && (form.password || '').trim() && (form.password || '').trim().length < 6) {
      setFormError('La nueva contraseña debe tener al menos 6 caracteres.');
      return;
    }
    if (!editing && limitReached) {
      setFormError('Límite alcanzado: solo se permiten 3 usuarios por negocio.');
      return;
    }
    if (form.permissions.length === 0) {
      setFormError('Marca al menos un permiso para el usuario.');
      return;
    }
    // En altas se delega al servidor: primero verifica si el correo ya
    // pertenece a otro usuario y solo después los cupos/roles del negocio.
    if (editing) {
      const occupied = takenBy(form.role, editing.id);
      if (occupied) {
        setFormError(
          `Ya existe un ${form.role} (${occupied.name}). Solo se permite uno por negocio.`
        );
        return;
      }
    }

    const payload: M2UserInput = {
      name,
      email,
      role: form.role,
      title: form.title.trim() || form.role,
      active: form.active,
      permissions: form.permissions
    };
    const password = (form.password || '').trim();
    if (password) payload.password = password;

    setIsSaving(true);
    const result = editing ? await updateUser(editing.id, payload) : await createUser(payload);
    setIsSaving(false);
    if (!result.ok) {
      setFormError(result.error || 'No se pudo guardar el usuario.');
      return;
    }
    show(editing ? 'Usuario actualizado.' : 'Usuario registrado.');
    setSheetOpen(false);
    setEditing(null);
    reload();
  };

  const roleTone = (role: M2UserRole) =>
    role === 'Gerente' ? 'dark' : role === 'Administrador' ? 'yellow' : 'green';

  // El listado de usuarios es exclusivo del Gerente del negocio.
  if (!canManageUsers) {
    return <Navigate to={PROFILE_HUB} replace />;
  }

  return (
    <ProfileScreen title="Usuarios registrados">
      <div className="m2-card m2-accounts-total">
        <span className="m2-meta">Usuarios del negocio</span>
        <span className="m2-amount m2-amount--xl">
          {occupiedSlots}/{M2_ROLE_LIMIT}
        </span>
        <span className="m2-meta">
          Gerente 1 · Administrador 1 · Cajero 1. Los 3 pueden iniciar sesión.
        </span>
      </div>

      <button
        type="button"
        className="m2-btn m2-btn--primary m2-btn--block"
        onClick={() => openNew()}
        disabled={limitReached}
      >
        <Plus size={18} strokeWidth={2.5} aria-hidden="true" />
        Agregar usuario
      </button>

      {limitReached ? (
        <p className="m2-profile__hint">
          Límite alcanzado: este negocio ya tiene 3 usuarios (Gerente, Administrador y Cajero).
          Edita uno existente para cambiar sus permisos.
        </p>
      ) : null}

      {error ? (
        <div className="m2-stack">
          <M2Error message={error} />
          <button type="button" className="m2-btn m2-btn--quiet m2-btn--block" onClick={reload}>
            <RefreshCw size={16} strokeWidth={2.4} aria-hidden="true" />
            Reintentar
          </button>
        </div>
      ) : isLoading ? (
        <M2Loading label="Cargando usuarios…" />
      ) : (
        <div className="m2-stack">
          {slots.map((slot) => (
            <article
              key={slot.role}
              className={`m2-usercard${slot.user ? '' : ' m2-usercard--free'}`}
            >
              <div className="m2-usercard__head">
                <span className={`m2-usercard__role m2-usercard__role--${roleTone(slot.role)}`}>
                  {slot.role}
                </span>
                {slot.user ? (
                  !slot.user.active ? (
                    <span className="m2-badge m2-badge--warn">Inactivo</span>
                  ) : null
                ) : (
                  <span className="m2-badge m2-badge--ok">Libre</span>
                )}
                {slot.user && profile?.email && profile.email === slot.user.email ? (
                  <span className="m2-badge">Tú</span>
                ) : null}
              </div>

              {slot.user ? (
                <>
                  <span className="m2-usercard__name">{slot.user.name}</span>
                  <span className="m2-usercard__email">{slot.user.email}</span>
                  {slot.user.permissions.length > 0 ? (
                    <div className="m2-usercard__perms">
                      {slot.user.permissions.map((perm) => (
                        <span key={perm} className="m2-permchip">
                          {M2_PERMISSION_OPTIONS.find((option) => option.key === perm)?.label ||
                            perm}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <button
                    type="button"
                    className="m2-btn m2-btn--quiet m2-btn--sm"
                    onClick={() => openEdit(slot.user!)}
                  >
                    <Pencil size={15} strokeWidth={2.4} aria-hidden="true" />
                    Modificar
                  </button>
                </>
              ) : (
                <>
                  <span className="m2-usercard__email">{slot.description}</span>
                  <button
                    type="button"
                    className="m2-btn m2-btn--primary m2-btn--sm"
                    onClick={() => openNew(slot.role)}
                  >
                    <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
                    Asignar {slot.role}
                  </button>
                </>
              )}
            </article>
          ))}

          {extraUsers > 0 ? (
            <p className="m2-profile__hint">
              Hay {extraUsers} usuario{extraUsers === 1 ? '' : 's'} adicional
              {extraUsers === 1 ? '' : 'es'} fuera del esquema de 3 roles. Desactívalos desde la
              configuración de usuarios del escritorio.
            </p>
          ) : null}
        </div>
      )}

      {sheetOpen ? (
        <M2Sheet
          title={editing ? 'Editar usuario' : 'Nuevo usuario'}
          onClose={closeSheet}
        >
          <form className="m2-stack" onSubmit={submit} noValidate>
            <label className="m2-field">
              <span className="m2-field__label">Nombre</span>
              <input
                className="m2-input"
                value={form.name}
                onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                maxLength={80}
                disabled={isSaving}
              />
            </label>

            <label className="m2-field">
              <span className="m2-field__label">Correo</span>
              <input
                className="m2-input"
                type="email"
                inputMode="email"
                value={form.email}
                onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))}
                disabled={isSaving}
              />
            </label>

            {!editing ? (
              <label className="m2-field">
                <span className="m2-field__label">Contraseña inicial</span>
                <input
                  className="m2-input"
                  type="password"
                  autoComplete="new-password"
                  value={form.password || ''}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, password: event.target.value }))
                  }
                  disabled={isSaving}
                />
                <span className="m2-meta">Mínimo 6 caracteres. Con ella inicia sesión el usuario.</span>
              </label>
            ) : (
              <label className="m2-field">
                <span className="m2-field__label">Nueva contraseña (opcional)</span>
                <input
                  className="m2-input"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Dejar en blanco para conservar la actual"
                  value={form.password || ''}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, password: event.target.value }))
                  }
                  disabled={isSaving}
                />
                <span className="m2-meta">
                  Si la escribes, el usuario deberá usarla en su próximo inicio de sesión (mínimo 6
                  caracteres).
                </span>
              </label>
            )}

            <label className="m2-field">
              <span className="m2-field__label">Rol</span>
              <select
                className="m2-select"
                value={form.role}
                onChange={(event) => setRole(event.target.value as M2UserRole)}
                disabled={isSaving || editing?.role === 'Gerente'}
              >
                {M2_USER_ROLES.map((option) => {
                  const occupied = takenBy(option.role, editing?.id);
                  return (
                    <option key={option.role} value={option.role}>
                      {option.role}
                      {occupied ? ` (ocupado por ${occupied.name})` : ''}
                    </option>
                  );
                })}
              </select>
              {editing?.role === 'Gerente' ? (
                <span className="m2-meta">
                  El Gerente es quien registró el negocio: su rol no se cambia.
                </span>
              ) : (
                <span className="m2-meta">
                  {M2_USER_ROLES.find((option) => option.role === form.role)?.description}
                </span>
              )}
            </label>

            <label className="m2-field">
              <span className="m2-field__label">Cargo</span>
              <input
                className="m2-input"
                value={form.title}
                onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
                placeholder={form.role}
                maxLength={60}
                disabled={isSaving}
              />
            </label>

            <div className="m2-field">
              <span className="m2-field__label">Permisos</span>
              <div className="m2-perms">
                {M2_PERMISSION_OPTIONS.map((option) => {
                  const checked = form.permissions.includes(option.key);
                  return (
                    <label
                      key={option.key}
                      className={`m2-perm${checked ? ' is-checked' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => togglePermission(option.key)}
                        disabled={isSaving}
                      />
                      <span className="m2-perm__text">
                        <span className="m2-perm__label">{option.label}</span>
                        <span className="m2-perm__desc">{option.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <label className="m2-switchrow">
              <span>Usuario activo</span>
              <input
                type="checkbox"
                checked={form.active}
                onChange={(event) =>
                  setForm((current) => ({ ...current, active: event.target.checked }))
                }
                disabled={isSaving || editing?.role === 'Gerente'}
              />
            </label>

            {formError ? <M2Error message={formError} /> : null}

            <div className="m2-sheet__actions">
              <button
                type="submit"
                className="m2-btn m2-btn--primary m2-btn--block"
                disabled={isSaving}
              >
                {isSaving ? 'Guardando…' : editing ? 'Guardar cambios' : 'Registrar usuario'}
              </button>
              <button
                type="button"
                className="m2-btn m2-btn--quiet m2-btn--block"
                onClick={closeSheet}
                disabled={isSaving}
              >
                Cancelar
              </button>
            </div>
          </form>
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </ProfileScreen>
  );
}

/* --------------------------- Subpantalla: Respaldo ------------------------ */

/** Descarga del respaldo JSON del negocio con progreso y confirmación. */
export function Mobile2ProfileBackup() {
  const [state, setState] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
  const [result, setResult] = useState<M2BackupResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (state === 'working') return;
    setState('working');
    setError(null);
    const response = await exportTenantBackup();
    if (response.ok && response.data) {
      setResult(response.data);
      setState('done');
    } else {
      setError(response.error || 'No se pudo generar el respaldo.');
      setState('error');
    }
  };

  return (
    <ProfileScreen title="Respaldo">
      <div className="m2-card m2-stack">
        <span className="m2-section-title">Respaldo de la base del negocio</span>
        <p className="m2-profile__hint">
          Descarga un archivo JSON con las tablas del negocio para poder recuperar la
          información: ventas, pagos, inventario, clientes, cuentas, gastos y más.
        </p>
        <ul className="m2-backup__list">
          <li>exported_at: fecha y hora de la exportación</li>
          <li>tenant_id: organización del negocio</li>
          <li>version: versión del formato</li>
          <li>tables: todas las tablas exportadas</li>
        </ul>
        <p className="m2-meta">
          El servidor autoriza la descarga con tu sesión: solo se exporta tu negocio.
        </p>
      </div>

      {state === 'working' ? (
        <div className="m2-backup__progress" role="status">
          <span className="m2-spinner" aria-hidden="true" />
          <span>Recopilando tablas del negocio…</span>
        </div>
      ) : null}

      {state === 'done' && result ? (
        <div className="m2-card m2-backup__done" role="status">
          <span className="m2-backup__check" aria-hidden="true">
            ✓
          </span>
          <span className="m2-section-title">Respaldo descargado</span>
          <span className="m2-meta">{result.fileName}</span>
          <span className="m2-meta">
            {result.tableCount} tablas · {result.rowCount} filas ·{' '}
            {new Date(result.exportedAt).toLocaleString('es-VE')}
          </span>
        </div>
      ) : null}

      {state === 'error' && error ? <M2Error message={error} /> : null}

      <button
        type="button"
        className="m2-btn m2-btn--primary m2-btn--block m2-btn--cta"
        onClick={() => void run()}
        disabled={state === 'working'}
      >
        <Database size={18} strokeWidth={2.4} aria-hidden="true" />
        {state === 'working'
          ? 'Generando respaldo…'
          : state === 'done'
            ? 'Descargar de nuevo'
            : 'Generar y descargar respaldo'}
      </button>
    </ProfileScreen>
  );
}
