import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Landmark,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { getBusinessProfile } from '../../../lib/businessProfile';
import {
  changePassword,
  createBankAccount,
  deleteBankAccount,
  loadBankAccounts,
  updateBankAccount,
  type M2Account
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

const ACCOUNT_TYPES = ['Corriente', 'Ahorro', 'Custodia', 'Efectivo'];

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

/** Perfil de la bodega: datos del negocio, cuentas bancarias y contraseña. */
export function Mobile2Profile() {
  const navigate = useNavigate();
  const { session, profile, user } = useAuth();
  const business = getBusinessProfile();
  const { message, show } = useToast();

  const [accounts, setAccounts] = useState<M2Account[]>([]);
  const [isLoadingAccounts, setIsLoadingAccounts] = useState(true);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [sheetMode, setSheetMode] = useState<'new' | 'edit' | null>(null);
  const [editingAccount, setEditingAccount] = useState<M2Account | null>(null);
  const [accName, setAccName] = useState('');
  const [accNumber, setAccNumber] = useState('');
  const [accType, setAccType] = useState('Corriente');
  const [accCurrency, setAccCurrency] = useState<'USD' | 'VES'>('VES');
  const [accBalance, setAccBalance] = useState('0');
  const [accError, setAccError] = useState<string | null>(null);
  const [isSavingAcc, setIsSavingAcc] = useState(false);
  const [isConfirmingDeactivate, setIsConfirmingDeactivate] = useState(false);

  const [isPasswordOpen, setIsPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [isSavingPassword, setIsSavingPassword] = useState(false);

  useEffect(() => {
    let active = true;
    setIsLoadingAccounts(true);
    setAccountsError(null);
    loadBankAccounts(true).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setAccountsError(result.error || 'No se pudieron cargar las cuentas bancarias.');
      } else {
        setAccounts(result.data || []);
      }
      setIsLoadingAccounts(false);
    });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const reloadAccounts = () => setReloadKey((key) => key + 1);

  const goBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/movil2');
    }
  };

  const openNewAccount = () => {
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

  const openEditAccount = (account: M2Account) => {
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

  const closeAccountSheet = () => {
    if (isSavingAcc) return;
    setSheetMode(null);
    setEditingAccount(null);
    setAccError(null);
    setIsConfirmingDeactivate(false);
  };

  const handleSaveAccount = async (event: FormEvent) => {
    event.preventDefault();
    if (isSavingAcc) return;

    const name = accName.trim();
    if (!name) {
      setAccError('Escribe un nombre para la cuenta (por ejemplo, Banesco o Caja).');
      return;
    }

    setIsSavingAcc(true);
    setAccError(null);

    if (sheetMode === 'edit' && editingAccount) {
      const result = await updateBankAccount(editingAccount.id, {
        bank_name: name,
        account_number: accNumber.trim() || '-',
        account_type: accType
      });
      setIsSavingAcc(false);
      if (!result.ok) {
        setAccError(result.error || 'No se pudo actualizar la cuenta bancaria.');
        return;
      }
      setSheetMode(null);
      setEditingAccount(null);
      show('Cuenta bancaria actualizada.');
      reloadAccounts();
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
    setIsSavingAcc(false);
    if (!result.ok) {
      setAccError(result.error || 'No se pudo crear la cuenta bancaria.');
      return;
    }
    setSheetMode(null);
    show('Cuenta bancaria creada.');
    reloadAccounts();
  };

  const handleDeactivateAccount = async () => {
    if (!editingAccount || isSavingAcc) return;
    setIsSavingAcc(true);
    setAccError(null);
    const name = editingAccount.name;
    const result = await deleteBankAccount(editingAccount.id, false);
    setIsSavingAcc(false);
    if (!result.ok) {
      setAccError(result.error || 'No se pudo desactivar la cuenta bancaria.');
      return;
    }
    setSheetMode(null);
    setEditingAccount(null);
    setIsConfirmingDeactivate(false);
    show(`Cuenta "${name}" desactivada.`);
    reloadAccounts();
  };

  const handleReactivateAccount = async () => {
    if (!editingAccount || isSavingAcc) return;
    setIsSavingAcc(true);
    setAccError(null);
    const name = editingAccount.name;
    const result = await updateBankAccount(editingAccount.id, { status: 'Activo' });
    setIsSavingAcc(false);
    if (!result.ok) {
      setAccError(result.error || 'No se pudo reactivar la cuenta bancaria.');
      return;
    }
    setSheetMode(null);
    setEditingAccount(null);
    show(`Cuenta "${name}" reactivada.`);
    reloadAccounts();
  };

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

  const activeAccounts = accounts.filter((account) => !isInactiveAccount(account));
  const inactiveAccounts = accounts.filter(isInactiveAccount);
  const isLocalSession = session?.mode === 'local';
  const userEmail = profile?.email || user?.email || '';
  const accountTypeOptions =
    editingAccount?.type && !ACCOUNT_TYPES.includes(editingAccount.type)
      ? [...ACCOUNT_TYPES, editingAccount.type]
      : ACCOUNT_TYPES;

  return (
    <div className="m2-screen">
      <M2PageHead title="Perfil" onBack={goBack} />

      <div className="m2-profile">
        <h2 className="m2-profile__name">{business.businessName}</h2>

        <dl className="m2-profile__list">
          <div className="m2-profile__row">
            <dt>RIF</dt>
            <dd>{business.rif || 'Sin registrar'}</dd>
          </div>
          <div className="m2-profile__row">
            <dt>WhatsApp</dt>
            <dd>{business.whatsapp || 'Sin registrar'}</dd>
          </div>
          {userEmail ? (
            <div className="m2-profile__row">
              <dt>Cuenta</dt>
              <dd>{userEmail}</dd>
            </div>
          ) : null}
        </dl>
      </div>

      <section className="m2-profile__section" aria-labelledby="m2-profile-banks-title">
        <div className="m2-profile__section-head">
          <h2 id="m2-profile-banks-title" className="m2-profile__section-title">
            Cuentas bancarias
          </h2>
          <button
            type="button"
            className="m2-btn m2-btn--yellow m2-profile__add"
            onClick={openNewAccount}
          >
            <Plus size={16} strokeWidth={2.6} aria-hidden="true" />
            Nueva cuenta
          </button>
        </div>

        {accountsError ? (
          <div className="m2-stack">
            <M2Error message={accountsError} />
            <button
              type="button"
              className="m2-btn m2-btn--quiet m2-btn--block"
              onClick={reloadAccounts}
            >
              <RefreshCw size={16} strokeWidth={2.4} aria-hidden="true" />
              Reintentar
            </button>
          </div>
        ) : isLoadingAccounts ? (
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
          <div className="m2-profile__card">
            {activeAccounts.length > 0 ? (
              <div className="m2-list">
                {activeAccounts.map((account) => (
                  <button
                    key={account.id}
                    type="button"
                    className="m2-accountrow"
                    onClick={() => openEditAccount(account)}
                    aria-label={`Editar la cuenta ${account.name}`}
                  >
                    <span className="m2-accountrow__main">
                      <span className="m2-accountrow__name">{account.name}</span>
                      <span className="m2-accountrow__sub">{accountDetail(account)}</span>
                    </span>
                    <span className="m2-accountrow__side">
                      <span className="m2-accountrow__amount">
                        {account.currency === 'VES'
                          ? formatBs(account.balance || 0)
                          : formatUsd(account.balance || 0)}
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
            ) : (
              <p className="m2-profile__hint">
                No tienes cuentas activas. Crea una nueva o reactiva una cuenta inactiva.
              </p>
            )}

            {inactiveAccounts.length > 0 ? (
              <>
                <span className="m2-profile__subhead">Inactivas</span>
                <div className="m2-list">
                  {inactiveAccounts.map((account) => (
                    <button
                      key={account.id}
                      type="button"
                      className="m2-accountrow m2-accountrow--inactive"
                      onClick={() => openEditAccount(account)}
                      aria-label={`Revisar la cuenta inactiva ${account.name}`}
                    >
                      <span className="m2-accountrow__main">
                        <span className="m2-accountrow__name">{account.name}</span>
                        <span className="m2-accountrow__sub">{accountDetail(account)}</span>
                      </span>
                      <span className="m2-badge m2-badge--warn">Inactiva</span>
                      <ChevronRight
                        size={18}
                        strokeWidth={2.4}
                        className="m2-accountrow__chevron"
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </div>
        )}
      </section>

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

      {sheetMode ? (
        <M2Sheet
          title={sheetMode === 'new' ? 'Nueva cuenta bancaria' : 'Editar cuenta bancaria'}
          onClose={closeAccountSheet}
        >
          <form className="m2-stack" onSubmit={handleSaveAccount} noValidate>
            <label className="m2-field">
              <span className="m2-field__label">Nombre de la cuenta</span>
              <input
                className="m2-input"
                value={accName}
                onChange={(event) => setAccName(event.target.value)}
                placeholder="Ej. Banesco Principal o Caja"
                maxLength={80}
                disabled={isSavingAcc}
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
                disabled={isSavingAcc}
              />
            </label>

            <div className="m2-grid-2">
              <label className="m2-field">
                <span className="m2-field__label">Tipo</span>
                <select
                  className="m2-select"
                  value={accType}
                  onChange={(event) => setAccType(event.target.value)}
                  disabled={isSavingAcc}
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
                  disabled={isSavingAcc || sheetMode === 'edit'}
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
                  disabled={isSavingAcc}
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
                disabled={isSavingAcc}
              >
                Ver movimientos de la cuenta
                <ChevronRight size={15} strokeWidth={2.6} aria-hidden="true" />
              </button>
            ) : null}

            {accError ? <M2Error message={accError} /> : null}

            {isConfirmingDeactivate && editingAccount ? (
              <div className="m2-confirm" role="alert">
                <p className="m2-confirm__text">
                  ¿Desactivar «{editingAccount.name}»? Dejará de aparecer para cobros y pagos y
                  pasará a cuentas inactivas.
                </p>
                <div className="m2-sheet__actions-row">
                  <button
                    type="button"
                    className="m2-btn m2-btn--quiet"
                    onClick={() => setIsConfirmingDeactivate(false)}
                    disabled={isSavingAcc}
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="m2-btn m2-btn--danger"
                    onClick={() => void handleDeactivateAccount()}
                    disabled={isSavingAcc}
                  >
                    {isSavingAcc ? 'Desactivando…' : 'Sí, desactivar'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="m2-sheet__actions">
                <button
                  type="submit"
                  className="m2-btn m2-btn--primary m2-btn--block"
                  disabled={isSavingAcc}
                >
                  {isSavingAcc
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
                      onClick={() => void handleReactivateAccount()}
                      disabled={isSavingAcc}
                    >
                      <RotateCcw size={17} strokeWidth={2.4} aria-hidden="true" />
                      Reactivar cuenta
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="m2-btn m2-btn--quiet m2-btn--block"
                      onClick={() => setIsConfirmingDeactivate(true)}
                      disabled={isSavingAcc}
                    >
                      <Trash2 size={17} strokeWidth={2.4} aria-hidden="true" />
                      Desactivar cuenta
                    </button>
                  )
                ) : null}
              </div>
            )}
          </form>
        </M2Sheet>
      ) : null}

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
