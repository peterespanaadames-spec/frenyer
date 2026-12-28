import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  House,
  Mail,
  MapPin,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Truck,
  UserPlus,
  Users
} from 'lucide-react';
import {
  createCustomer,
  createSupplier,
  loadCustomers,
  loadSuppliers,
  type M2Customer,
  type M2Supplier
} from '../../data';
import { M2Empty, M2Error, M2Loading, M2Sheet, M2Toast, formatUsd, useToast } from '../../ui';
import { applyAtmInput, formatAtmNumber, parseDecimalInput } from '../../../../lib/input/atmInput';

const CUSTOMER_DOC_TYPES = [
  'Natural (V / E)',
  'Jurídico (J)',
  'Gubernamental (G)',
  'Pasaporte (P)'
];

const SUPPLIER_DOC_TYPES = ['RIF (J / G / V)', 'Cédula (V / E)', 'Pasaporte'];

/* ------------------------------ Marco común ------------------------------- */

function ContactsFrame({
  title,
  backTo,
  children
}: {
  title: string;
  backTo: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <div className="m2-accounts">
      <header className="m2-accounts__head">
        <button
          type="button"
          className="m2-editor__back"
          onClick={() => navigate(backTo)}
          aria-label="Volver"
        >
          <ArrowLeft size={22} strokeWidth={2.5} />
        </button>
        <h1 className="m2-editor__title">{title}</h1>
        <button
          type="button"
          className="m2-editor__back"
          onClick={() => navigate('/movil2')}
          aria-label="Ir al inicio"
          title="Inicio"
        >
          <House size={20} strokeWidth={2.2} />
        </button>
      </header>
      <div className="m2-accounts__body">{children}</div>
    </div>
  );
}

/* ------------------------------ Formularios -------------------------------- */

/** Formulario de cliente compartido entre Contactos y Ventas. */
export function CustomerForm({
  onSaved,
  onCancel
}: {
  onSaved: (customer: M2Customer) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState('');
  const [docType, setDocType] = useState(CUSTOMER_DOC_TYPES[0]);
  const [docNumber, setDocNumber] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [creditLimit, setCreditLimit] = useState(formatAtmNumber(0, 2));
  const [address, setAddress] = useState('');
  const [status, setStatus] = useState<'Activo' | 'Inactivo'>('Activo');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const submit = async () => {
    if (!name.trim()) {
      setError('Escribe el nombre del cliente.');
      return;
    }
    setError(null);
    setIsSaving(true);
    const result = await createCustomer({
      name,
      docType,
      docNumber,
      phone,
      email,
      creditLimit: parseDecimalInput(creditLimit),
      address,
      status
    });
    setIsSaving(false);
    if (!result.ok || !result.data) {
      setError(result.error || 'No se pudo guardar el cliente.');
      return;
    }
    onSaved(result.data);
  };

  return (
    <div className="m2-stack">
      {error ? (
        <div className="m2-error" role="alert">
          <span>{error}</span>
        </div>
      ) : null}

      <label className="m2-field">
        <span className="m2-field__label">Nombre completo / razón social *</span>
        <input
          className="m2-input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Ej. María Pérez"
          autoFocus
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Tipo de identificación</span>
        <select
          className="m2-select"
          value={docType}
          onChange={(event) => setDocType(event.target.value)}
        >
          {CUSTOMER_DOC_TYPES.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Cédula o RIF</span>
        <input
          className="m2-input"
          value={docNumber}
          onChange={(event) => setDocNumber(event.target.value)}
          placeholder="Ej. V-12345678"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Teléfono / WhatsApp</span>
        <input
          className="m2-input"
          type="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          placeholder="Ej. 04141234567"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Correo electrónico</span>
        <input
          className="m2-input"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="Ej. cliente@ejemplo.com"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Límite de crédito (USD)</span>
        <input
          className="m2-input"
          inputMode="decimal"
          value={creditLimit}
          onChange={(event) => setCreditLimit(applyAtmInput(event.target.value, 2).display)}
          placeholder="0,00"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Dirección</span>
        <textarea
          className="m2-input m2-textarea"
          rows={2}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          placeholder="Dirección del cliente"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Estado</span>
        <select
          className="m2-select"
          value={status}
          onChange={(event) => setStatus(event.target.value as 'Activo' | 'Inactivo')}
        >
          <option value="Activo">Activo</option>
          <option value="Inactivo">Inactivo</option>
        </select>
      </label>

      <div className="m2-actions-pair">
        {onCancel ? (
          <button
            type="button"
            className="m2-btn m2-btn--quiet"
            onClick={onCancel}
            disabled={isSaving}
          >
            Cancelar
          </button>
        ) : null}
        <button
          type="button"
          className="m2-btn m2-btn--green"
          onClick={() => void submit()}
          disabled={isSaving}
        >
          {isSaving ? 'Guardando…' : 'Guardar cliente'}
        </button>
      </div>
    </div>
  );
}

/** Formulario de proveedor compartido con la pantalla de Contactos. */
export function SupplierForm({
  onSaved,
  onCancel
}: {
  onSaved: (supplier: M2Supplier) => void;
  onCancel?: () => void;
}) {
  const [name, setName] = useState('');
  const [docType, setDocType] = useState(SUPPLIER_DOC_TYPES[0]);
  const [docNumber, setDocNumber] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState<'Activo' | 'Inactivo'>('Activo');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const submit = async () => {
    if (!name.trim()) {
      setError('Escribe la razón social o nombre del proveedor.');
      return;
    }
    if (!docNumber.trim()) {
      setError('Escribe el RIF o documento del proveedor.');
      return;
    }
    setError(null);
    setIsSaving(true);
    const result = await createSupplier({
      name,
      docType,
      docNumber,
      contactPerson,
      phone,
      email,
      address,
      category: category.trim() || 'General',
      status
    });
    setIsSaving(false);
    if (!result.ok || !result.data) {
      setError(result.error || 'No se pudo guardar el proveedor.');
      return;
    }
    onSaved(result.data);
  };

  return (
    <div className="m2-stack">
      {error ? (
        <div className="m2-error" role="alert">
          <span>{error}</span>
        </div>
      ) : null}

      <label className="m2-field">
        <span className="m2-field__label">Razón social / nombre comercial *</span>
        <input
          className="m2-input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Ej. Distribuidora Polar"
          autoFocus
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Tipo de identificación</span>
        <select
          className="m2-select"
          value={docType}
          onChange={(event) => setDocType(event.target.value)}
        >
          {SUPPLIER_DOC_TYPES.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Número de documento / RIF *</span>
        <input
          className="m2-input"
          value={docNumber}
          onChange={(event) => setDocNumber(event.target.value)}
          placeholder="Ej. J-12345678-9"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Persona de contacto</span>
        <input
          className="m2-input"
          value={contactPerson}
          onChange={(event) => setContactPerson(event.target.value)}
          placeholder="Ej. Lic. Roberto Gómez"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Categoría / rubro</span>
        <input
          className="m2-input"
          value={category}
          onChange={(event) => setCategory(event.target.value)}
          placeholder="Ej. Alimentos, Repuestos"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Teléfono</span>
        <input
          className="m2-input"
          type="tel"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
          placeholder="Ej. 04141234567"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Correo electrónico</span>
        <input
          className="m2-input"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="Ej. ventas@proveedor.com"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Dirección fiscal / despacho</span>
        <textarea
          className="m2-input m2-textarea"
          rows={2}
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          placeholder="Ubicación física o comercial del proveedor"
        />
      </label>

      <label className="m2-field">
        <span className="m2-field__label">Estado</span>
        <select
          className="m2-select"
          value={status}
          onChange={(event) => setStatus(event.target.value as 'Activo' | 'Inactivo')}
        >
          <option value="Activo">Activo</option>
          <option value="Inactivo">Inactivo</option>
        </select>
      </label>

      <div className="m2-actions-pair">
        {onCancel ? (
          <button
            type="button"
            className="m2-btn m2-btn--quiet"
            onClick={onCancel}
            disabled={isSaving}
          >
            Cancelar
          </button>
        ) : null}
        <button
          type="button"
          className="m2-btn m2-btn--green"
          onClick={() => void submit()}
          disabled={isSaving}
        >
          {isSaving ? 'Guardando…' : 'Guardar proveedor'}
        </button>
      </div>
    </div>
  );
}

/* --------------------------------- Hub ------------------------------------ */

export function Mobile2ContactsHub() {
  const navigate = useNavigate();
  return (
    <ContactsFrame title="Gestión de contacto" backTo="/movil2">
      <div className="m2-hubgrid">
        <button
          type="button"
          className="m2-hubcard m2-hubcard--green"
          onClick={() => navigate('/movil2/contactos/clientes')}
        >
          <span className="m2-hubcard__icon">
            <Users size={32} strokeWidth={2.1} aria-hidden="true" />
          </span>
          <span className="m2-hubcard__label">Clientes</span>
          <span className="m2-hubcard__sub">Consulta y registra clientes</span>
        </button>

        <button
          type="button"
          className="m2-hubcard m2-hubcard--yellow"
          onClick={() => navigate('/movil2/contactos/proveedores')}
        >
          <span className="m2-hubcard__icon">
            <Truck size={32} strokeWidth={2.1} aria-hidden="true" />
          </span>
          <span className="m2-hubcard__label">Proveedores</span>
          <span className="m2-hubcard__sub">Consulta y registra proveedores</span>
        </button>
      </div>
    </ContactsFrame>
  );
}

/* ------------------------------- Clientes --------------------------------- */

function ContactRow({
  icon,
  label,
  value
}: {
  icon: ReactNode;
  label: string;
  value: string;
}) {
  if (!value) return null;
  return (
    <div className="m2-contact-row">
      <span className="m2-contact-row__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="m2-contact-row__label">{label}</span>
      <span className="m2-contact-row__value">{value}</span>
    </div>
  );
}

export function Mobile2CustomersScreen() {
  const { message, show } = useToast();
  const [customers, setCustomers] = useState<M2Customer[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    const run = async () => {
      setIsLoading(true);
      const result = await loadCustomers();
      if (!active) return;
      if (result.ok) {
        setCustomers(result.data || []);
        setError(null);
      } else {
        setError(result.error || 'No se pudieron cargar los clientes.');
      }
      setIsLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return customers;
    return customers.filter((customer) =>
      [customer.name, customer.docNumber, customer.phone, customer.email, customer.address]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term))
    );
  }, [customers, search]);

  return (
    <ContactsFrame title="Clientes" backTo="/movil2/contactos">
      <div className="m2-search">
        <span className="m2-search__icon" aria-hidden="true">
          <Search size={20} />
        </span>
        <input
          className="m2-input"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Buscar clientes"
          aria-label="Buscar clientes"
        />
      </div>

      <button
        type="button"
        className="m2-btn m2-btn--primary m2-btn--block"
        onClick={() => setIsFormOpen(true)}
      >
        <UserPlus size={18} strokeWidth={2.4} aria-hidden="true" />
        Nuevo cliente
      </button>

      <button
        type="button"
        className="m2-btn m2-btn--quiet m2-btn--block"
        onClick={() => setReloadKey((value) => value + 1)}
        disabled={isLoading}
      >
        <RefreshCw size={16} aria-hidden="true" />
        Actualizar lista
      </button>

      {error ? <M2Error message={error} /> : null}
      {isLoading ? <M2Loading label="Cargando clientes…" /> : null}

      {!isLoading && !error && filtered.length === 0 ? (
        <M2Empty
          title="Sin clientes"
          hint="Pulsa Nuevo cliente para registrar el primero."
        />
      ) : null}

      {!isLoading && !error && filtered.length > 0 ? (
        <div className="m2-stack">
          {filtered.map((customer) => (
            <article key={customer.id} className="m2-card m2-contact-card">
              <div className="m2-contact-card__head">
                <div className="m2-contact-card__name">{customer.name}</div>
                <span
                  className={`m2-badge ${
                    (customer.status || 'Activo') === 'Activo'
                      ? 'm2-badge--ok'
                      : 'm2-badge--bad'
                  }`}
                >
                  {customer.status || 'Activo'}
                </span>
              </div>
              <ContactRow
                icon={<Users size={15} />}
                label="Documento"
                value={[customer.docType, customer.docNumber].filter(Boolean).join(' · ')}
              />
              <ContactRow icon={<Phone size={15} />} label="Teléfono" value={customer.phone} />
              <ContactRow icon={<Mail size={15} />} label="Correo" value={customer.email || ''} />
              <ContactRow
                icon={<MapPin size={15} />}
                label="Dirección"
                value={customer.address || ''}
              />
              {Number(customer.creditLimit) > 0 ? (
                <ContactRow
                  icon={<Plus size={15} />}
                  label="Límite crédito"
                  value={formatUsd(Number(customer.creditLimit))}
                />
              ) : null}
            </article>
          ))}
        </div>
      ) : null}

      {isFormOpen ? (
        <M2Sheet title="Nuevo cliente" onClose={() => setIsFormOpen(false)}>
          <CustomerForm
            onCancel={() => setIsFormOpen(false)}
            onSaved={(created) => {
              setCustomers((prev) => [created, ...prev]);
              setIsFormOpen(false);
              show(`Cliente "${created.name}" guardado.`);
            }}
          />
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </ContactsFrame>
  );
}

/* ------------------------------ Proveedores ------------------------------- */

export function Mobile2SuppliersScreen() {
  const { message, show } = useToast();
  const [suppliers, setSuppliers] = useState<M2Supplier[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    const run = async () => {
      setIsLoading(true);
      const result = await loadSuppliers();
      if (!active) return;
      if (result.ok) {
        setSuppliers(result.data || []);
        setError(null);
      } else {
        setError(result.error || 'No se pudieron cargar los proveedores.');
      }
      setIsLoading(false);
    };
    void run();
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return suppliers;
    return suppliers.filter((supplier) =>
      [
        supplier.name,
        supplier.docNumber,
        supplier.contactPerson,
        supplier.phone,
        supplier.email,
        supplier.category,
        supplier.address
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term))
    );
  }, [suppliers, search]);

  return (
    <ContactsFrame title="Proveedores" backTo="/movil2/contactos">
      <div className="m2-search">
        <span className="m2-search__icon" aria-hidden="true">
          <Search size={20} />
        </span>
        <input
          className="m2-input"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Buscar proveedores"
          aria-label="Buscar proveedores"
        />
      </div>

      <button
        type="button"
        className="m2-btn m2-btn--primary m2-btn--block"
        onClick={() => setIsFormOpen(true)}
      >
        <Plus size={18} strokeWidth={2.4} aria-hidden="true" />
        Nuevo proveedor
      </button>

      <button
        type="button"
        className="m2-btn m2-btn--quiet m2-btn--block"
        onClick={() => setReloadKey((value) => value + 1)}
        disabled={isLoading}
      >
        <RefreshCw size={16} aria-hidden="true" />
        Actualizar lista
      </button>

      {error ? <M2Error message={error} /> : null}
      {isLoading ? <M2Loading label="Cargando proveedores…" /> : null}

      {!isLoading && !error && filtered.length === 0 ? (
        <M2Empty
          title="Sin proveedores"
          hint="Pulsa Nuevo proveedor para registrar el primero."
        />
      ) : null}

      {!isLoading && !error && filtered.length > 0 ? (
        <div className="m2-stack">
          {filtered.map((supplier) => (
            <article key={supplier.id} className="m2-card m2-contact-card">
              <div className="m2-contact-card__head">
                <div className="m2-contact-card__name">{supplier.name}</div>
                <span
                  className={`m2-badge ${
                    (supplier.status || 'Activo') === 'Activo'
                      ? 'm2-badge--ok'
                      : 'm2-badge--bad'
                  }`}
                >
                  {supplier.status || 'Activo'}
                </span>
              </div>
              {supplier.code ? (
                <ContactRow
                  icon={<Truck size={15} />}
                  label="Código"
                  value={supplier.code}
                />
              ) : null}
              <ContactRow
                icon={<Users size={15} />}
                label="Documento"
                value={[supplier.docType, supplier.docNumber].filter(Boolean).join(' · ')}
              />
              <ContactRow
                icon={<UserPlus size={15} />}
                label="Contacto"
                value={supplier.contactPerson}
              />
              <ContactRow icon={<Phone size={15} />} label="Teléfono" value={supplier.phone} />
              <ContactRow icon={<Mail size={15} />} label="Correo" value={supplier.email} />
              <ContactRow
                icon={<Plus size={15} />}
                label="Categoría"
                value={supplier.category || 'General'}
              />
              <ContactRow
                icon={<MapPin size={15} />}
                label="Dirección"
                value={supplier.address || ''}
              />
            </article>
          ))}
        </div>
      ) : null}

      {isFormOpen ? (
        <M2Sheet title="Nuevo proveedor" onClose={() => setIsFormOpen(false)}>
          <SupplierForm
            onCancel={() => setIsFormOpen(false)}
            onSaved={(created) => {
              setSuppliers((prev) => [created, ...prev]);
              setIsFormOpen(false);
              show(`Proveedor "${created.name}" guardado.`);
            }}
          />
        </M2Sheet>
      ) : null}

      <M2Toast message={message} />
    </ContactsFrame>
  );
}
