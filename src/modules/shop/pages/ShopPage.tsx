import React, { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Search,
  ShoppingCart,
  Menu,
  X,
  Plus,
  Minus,
  Trash2,
  CheckCircle,
  Truck,
  Store,
  DollarSign,
  ArrowRight,
  Package,
  Layers,
  Phone,
  FileText,
  ChevronRight,
  ChevronLeft,
  MessageCircle,
  Home,
  User,
  Building,
  Mail,
  LockKeyhole,
  LogIn,
  Eye,
  EyeOff,
  UserPlus,
  LayoutDashboard,
  ShieldCheck,
  LogOut,
  UserCheck,
  ChevronDown,
  Heart,
  SlidersHorizontal,
  ArrowDownWideNarrow,
  Share2
} from 'lucide-react';
import { setSessionHandle, withSessionInit } from '../../../lib/supabase/api';
import { getProductThumbnailUrl, handleProductImageError } from '../../../lib/productImages';
import { canManageUsersRole, defaultPermissionsForRole, isInternalRole } from '../../../lib/auth/roles';
import { requestPasswordRecovery } from '../../../lib/auth/recovery';
import {
  getActiveExchangeRate,
  convertUSDtoVES,
  formatUSD,
  formatVES
} from '../../../lib/currency';
import {
  DEFAULT_BUSINESS_PROFILE,
  applyBrandingToDocument,
  getBusinessProfile,
  withBusinessDefaults
} from '../../../lib/businessProfile';
import {
  fetchProductsFromSupabase,
  fetchPublicConfigFromApi,
  fetchPublicProductsFromSupabase,
  createOrderInApi,
  fetchOrdersFromApi
} from '../../../lib/supabase/db';
import {
  Currency,
  Product,
  CartItem,
  DeliveryMethod,
  PaymentMethod,
  PublicBusinessConfig
} from '../../../types/domain';
import { CustomerPortal, type PortalTab } from '../components/CustomerPortal';
import { lookupCedula, parseCedulaDoc, useCedulaAutofill } from '../../../lib/cedulaLookup';
import { OrderTrackerModal } from '../components/OrderTrackerModal';
import { Button } from '../../../components/ui/Button';
import { MobileFilterSheet } from '../../../components/mobile/MobileFilterSheet';

/** Logotipo dinámico de la tienda: muestra la imagen cargada por el negocio o un monograma limpio. */
function StoreBrandLogo({
  logo,
  businessName,
  size = 44,
  className = ''
}: {
  logo?: string | null;
  businessName: string;
  size?: number;
  className?: string;
}) {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [logo]);

  const initials = (businessName || 'SF')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() || '')
    .join('') || 'SF';

  if (logo && !imgError) {
    return (
      <div
        className={`store-brand-logo-box ${className}`}
        style={{
          width: size,
          height: size,
          borderRadius: Math.max(8, Math.round(size * 0.22)),
          border: '1px solid #e2e8f0',
          background: '#ffffff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          padding: 3,
          flexShrink: 0
        }}
      >
        <img
          src={logo}
          alt={businessName}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      </div>
    );
  }

  return (
    <div
      className={`store-brand-logo-box ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: Math.max(8, Math.round(size * 0.22)),
        background: '#0f172a',
        color: '#ffffff',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: 800,
        fontSize: Math.max(12, Math.round(size * 0.36)),
        letterSpacing: '-0.02em',
        flexShrink: 0
      }}
    >
      {initials}
    </div>
  );
}

/**
 * La sesion vive en el servidor (cookie httpOnly): se consulta por HTTP.
 * El navegador nunca maneja la credencial de Supabase.
 */
async function fetchServerSession(): Promise<any | null> {
  try {
    const res = await fetch('/api/auth/session', withSessionInit());
    if (!res.ok) return null;
    const json = await res.json();
    if (json?.data?.sessionId) {
      setSessionHandle(json.data.sessionId);
    }
    if (!json?.data?.user) return null;
    return {
      ...json.data.user,
      role: json.data.role || json.data.user?.user_metadata?.role,
      permissions: Array.isArray(json.data.permissions) ? json.data.permissions : undefined,
      sessionMode: json.data.mode
    };
  } catch {
    return null;
  }
}

export function ShopPage() {
  const navigate = useNavigate();
  const { slug: urlSlug } = useParams<{ slug?: string }>();
  const cartStorageKey = urlSlug ? `frenyer_shop_cart_${urlSlug}` : 'frenyer_shop_cart';

  // --- STATE: CATALOG & CONFIG ---
  const [products, setProducts] = useState<Product[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [storeNotFound, setStoreNotFound] = useState(false);
  const [businessConfig, setBusinessConfig] = useState<PublicBusinessConfig>(() => {
    const baseProfile = urlSlug ? DEFAULT_BUSINESS_PROFILE : withBusinessDefaults(getBusinessProfile());
    return {
      slug: urlSlug || baseProfile.slug,
      businessName: baseProfile.businessName,
      rif: baseProfile.rif,
      phone: baseProfile.phone,
      email: baseProfile.email,
      address: baseProfile.address,
      slogan: baseProfile.slogan,
      logo: baseProfile.logo,
      favicon: baseProfile.favicon,
      whatsapp: baseProfile.whatsapp || baseProfile.phone,
      bcvRate: getActiveExchangeRate(),
      bcvRateDate: 'Actual',
      branches: [
        { id: 'suc-01', name: 'Sede Principal', address: baseProfile.address }
      ]
    };
  });

  // --- STATE: CURRENCY & RATE ---
  const [activeCurrency, setActiveCurrency] = useState<Currency>('USD');
  const [bcvRate, setBcvRate] = useState<number>(() => getActiveExchangeRate());

  // --- STATE: CATEGORY FILTERS ---
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [isSearchFocused, setIsSearchFocused] = useState(false);

  // --- STATE: FILTROS AVANZADOS DEL CATÁLOGO ---
  const [selectedBrands, setSelectedBrands] = useState<string[]>([]);
  const [priceMin, setPriceMin] = useState<string>('');
  const [priceMax, setPriceMax] = useState<string>('');
  const [inStockOnly, setInStockOnly] = useState(false);
  const [featuredOnly, setFeaturedOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'relevance' | 'price-asc' | 'price-desc' | 'name'>('relevance');
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);

  // Mobile drawer menu
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  // --- STATE: CART (aislado por tienda/slug) ---
  const [cart, setCart] = useState<CartItem[]>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem(urlSlug ? `frenyer_shop_cart_${urlSlug}` : 'frenyer_shop_cart');
        return saved ? JSON.parse(saved) : [];
      } catch {
        return [];
      }
    }
    return [];
  });
  const [isCartOpen, setIsCartOpen] = useState(false);

  // --- STATE: MODALS ---
  const [quickViewProduct, setQuickViewProduct] = useState<Product | null>(null);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState<1 | 2 | 3 | 4>(1);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [completedOrder, setCompletedOrder] = useState<any | null>(null);
  const [isTrackerOpen, setIsTrackerOpen] = useState(false);
  const [isCustomerPortalOpen, setIsCustomerPortalOpen] = useState(false);
  const [customerPortalTab, setCustomerPortalTab] = useState<PortalTab>('pedidos');
  const [isOrderTrackerOpen, setIsOrderTrackerOpen] = useState(false);
  const [selectedTrackingOrder, setSelectedTrackingOrder] = useState<any>(null);
  const [isAuthRegisterMode, setIsAuthRegisterMode] = useState(false);
  const [isAuthRecoveryMode, setIsAuthRecoveryMode] = useState(false);
  const [authRecoverySent, setAuthRecoverySent] = useState('');
  const [authFullName, setAuthFullName] = useState('');
  const [authCompany, setAuthCompany] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authConfirmPassword, setAuthConfirmPassword] = useState('');
  const [authShowPassword, setAuthShowPassword] = useState(false);
  const [authShowConfirmPassword, setAuthShowConfirmPassword] = useState(false);
  const [authIsLoading, setAuthIsLoading] = useState(false);
  const [authError, setAuthError] = useState('');
  const [trackerQuery, setTrackerQuery] = useState('');
  const [trackedOrders, setTrackedOrders] = useState<any[]>([]);
  const [isSearchingOrders, setIsSearchingOrders] = useState(false);

  // Menú desplegable multimoneda (solo móvil: botón compacto que expande opciones)
  const [isCurrencyMenuOpen, setIsCurrencyMenuOpen] = useState(false);

  // Sesión y Rol (Cliente vs Usuario Asociado)
  const [currentAuthUser, setCurrentAuthUser] = useState<any>(null);
  const [currentUserRole, setCurrentUserRole] = useState<'cliente' | 'asociado' | null>(() => {
    const r = localStorage.getItem('frenyer_user_role');
    if (r === 'cliente') return 'cliente';
    if (r && r !== 'cliente') return 'asociado';
    return null;
  });
  const [associatedUserData, setAssociatedUserData] = useState<any>(() => {
    try {
      const stored = localStorage.getItem('frenyer_active_user');
      if (stored) return JSON.parse(stored);
    } catch {}
    return null;
  });
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [wishlistSkus, setWishlistSkus] = useState<string[]>([]);

  const isProductInWishlist = useCallback(
    (sku: string) => wishlistSkus.includes(sku),
    [wishlistSkus]
  );

  const refreshWishlist = useCallback(async () => {
    try {
      const res = await fetch('/api/customer/portal', withSessionInit());
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && Array.isArray(json.data?.wishlist)) {
        setWishlistSkus(json.data.wishlist.map((item: any) => item.sku).filter(Boolean));
      }
    } catch {
      // Sin sesion activa no hay lista de deseo que sincronizar.
    }
  }, []);

  useEffect(() => {
    if (currentUserRole === 'cliente') {
      refreshWishlist();
    } else {
      setWishlistSkus([]);
    }
  }, [currentUserRole, refreshWishlist]);

  const toggleWishlistProduct = useCallback(
    async (product: Product) => {
      try {
        const res = await fetch(
          '/api/customer/wishlist',
          withSessionInit({
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              product_id: product.id || product.sku,
              sku: product.sku,
              name: product.name,
              price_usd: product.priceUsd,
              image_url: product.image_url
            })
          })
        );
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success && Array.isArray(json.data?.wishlist)) {
          setWishlistSkus(json.data.wishlist.map((item: any) => item.sku).filter(Boolean));
          showToast(json.data.saved ? `${product.name} guardado en tu lista de deseo.` : `${product.name} quitado de tu lista de deseo.`);
        }
      } catch {
        showToast('No se pudo actualizar tu lista de deseo.', 'info');
      }
    },
    []
  );

  const handleVerifyUserRoleAndConfigure = async (user: any, isExplicitLogin = false) => {
    if (!user || !user.email) return;

    try {
      const cleanEmail = user.email.trim().toLowerCase();
      const metadataRole = String(user.role || user.user_metadata?.role || '').trim().toLowerCase();
      const explicitCustomerRoles = ['cliente', 'customer', 'viewer', 'visitante'];
      const isExplicitCustomer = explicitCustomerRoles.includes(metadataRole);
      const isInternal = isInternalRole(metadataRole);

      // Solo el Gerente puede listar /api/users. A un Administrador o Cajero
      // el servidor le responde 403 y eso NO significa que sea cliente.
      let associatedUsers: any[] = [];
      const shouldFetchUsers =
        !isExplicitCustomer &&
        (isInternal ? canManageUsersRole(metadataRole, user.sessionMode) : true);
      if (shouldFetchUsers) {
        try {
          const res = await fetch('/api/users', withSessionInit());
          if (res.ok) {
            const json = await res.json();
            if (json.success && Array.isArray(json.data)) {
              associatedUsers = json.data;
            }
          }
        } catch (usersErr) {
          console.warn('No se pudo consultar /api/users:', usersErr);
        }
      }

      const matched = associatedUsers.find(
        (u: any) => u.email && u.email.trim().toLowerCase() === cleanEmail
      );

      // Es cliente si trae rol explícito de comprador o no tiene rol interno.
      const isCustomer = isExplicitCustomer || (!matched && !isInternal);

      if (!isCustomer) {
        // --- ES USUARIO ASOCIADO / ADMINISTRATIVO DEL ERP ---
        if (matched && matched.active === false) {
          await fetch('/api/auth/logout', withSessionInit({ method: 'POST' }));
          setSessionHandle(null);
          localStorage.removeItem('frenyer_active_user');
          localStorage.removeItem('frenyer_user_role');
          localStorage.removeItem('frenyer_user_permissions');
          setCurrentAuthUser(null);
          setCurrentUserRole(null);
          setAssociatedUserData(null);
          throw new Error('Este usuario asociado se encuentra inactivo en el sistema. Contacta al Administrador.');
        }

        const effectiveRole = matched?.role || user.role || user.user_metadata?.role || 'Administrador';
        const effectiveName =
          matched?.name ||
          user.name ||
          user.user_metadata?.full_name ||
          user.email.split('@')[0] ||
          'Usuario';
        const names = effectiveName.trim().split(/\s+/);
        const initials = names.length >= 2 ? `${names[0][0]}${names[1][0]}`.toUpperCase() : names[0].slice(0, 2).toUpperCase();

        const fallbackPermissions =
          Array.isArray(user.permissions) && user.permissions.length > 0
            ? user.permissions
            : defaultPermissionsForRole(effectiveRole);

        const activeConfig = {
          id: matched?.id || user.id,
          name: effectiveName,
          email: cleanEmail,
          role: effectiveRole,
          title: matched?.title || user.user_metadata?.title || 'Personal Asociado',
          active: true,
          initials,
          permissions: Array.isArray(matched?.permissions) && matched.permissions.length > 0
            ? matched.permissions
            : fallbackPermissions,
          created_at: matched?.created_at || new Date().toISOString()
        };

        localStorage.setItem('frenyer_active_user', JSON.stringify(activeConfig));
        localStorage.setItem('frenyer_user_permissions', JSON.stringify(activeConfig.permissions));
        localStorage.setItem('frenyer_user_role', activeConfig.role);
        window.dispatchEvent(new CustomEvent('frenyer:active-user-changed', { detail: activeConfig }));

        setCurrentUserRole('asociado');
        setAssociatedUserData(activeConfig);
        setCurrentAuthUser(user);

        // --- ACCESO AL PANEL ADMINISTRATIVO SI ES LOGIN EXPLÍCITO ---
        console.log('DEBUG: Is associated/admin, effectiveRole:', effectiveRole, 'isExplicitLogin:', isExplicitLogin);
        if (isExplicitLogin) {
          showToast(`¡Bienvenido(a), ${activeConfig.name}! Rol: ${activeConfig.role}. Accediendo al panel administrativo.`);
          setIsTrackerOpen(false);
          setTimeout(() => {
            navigate('/dashboard');
          }, 400);
        } else {
          // Regreso a la tienda sin aviso de bienvenida (el usuario ya está en sesión)
          setIsTrackerOpen(false);
        }

        return activeConfig;
      } else {
        // --- ES CLIENTE DE LA TIENDA E-COMMERCE ---
        localStorage.setItem('frenyer_user_role', 'cliente');
        localStorage.removeItem('frenyer_user_permissions');

        setCurrentUserRole('cliente');
        setAssociatedUserData(null);
        setCurrentAuthUser(user);

        if (isExplicitLogin) {
          showToast(`¡Bienvenido(a), ${user.user_metadata?.full_name || 'Cliente'}! Tu cuenta está lista para compras y pedidos.`);
          setIsTrackerOpen(false);
        }
        return null;
      }
    } catch (err: any) {
      console.error('Error verificando rol de usuario:', err);
      throw err;
    }
  };

  const handleSignOutUser = async (openLoginAfter = false) => {
    try {
      await fetch('/api/auth/logout', withSessionInit({ method: 'POST' }));
    } catch (err) {
      console.warn('Error en signOut:', err);
    } finally {
      setSessionHandle(null);
    }

    try {
      localStorage.removeItem('frenyer_active_user');
      localStorage.removeItem('frenyer_user_role');
      localStorage.removeItem('frenyer_user_permissions');
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('sb-') || key.includes('auth-token') || key.startsWith('frenyer_'))) {
          localStorage.removeItem(key);
        }
      }
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (key && (key.startsWith('sb-') || key.includes('auth-token') || key.startsWith('frenyer_'))) {
          sessionStorage.removeItem(key);
        }
      }
    } catch {}

    setCurrentAuthUser(null);
    setCurrentUserRole(null);
    setAssociatedUserData(null);
    setIsUserMenuOpen(false);
    window.dispatchEvent(new CustomEvent('frenyer:active-user-changed', { detail: null }));

    showToast('Sesión de usuario cerrada con éxito.');

    if (openLoginAfter) {
      setIsAuthRegisterMode(false);
      setIsTrackerOpen(true);
    }
  };

  useEffect(() => {
    const checkSession = async () => {
      try {
        // La sesion se consulta al servidor: la cookie httpOnly no es legible desde JS.
        const res = await fetch('/api/auth/session', withSessionInit());
        if (!res.ok) {
          if (res.status === 401) setSessionHandle(null);
          setCurrentAuthUser(null);
          const storedRole = localStorage.getItem('frenyer_user_role');
          const storedUser = localStorage.getItem('frenyer_active_user');
          if (!storedRole && !storedUser) {
            setCurrentUserRole(null);
            setAssociatedUserData(null);
          }
          return;
        }

        const json = await res.json();
        if (json?.data?.sessionId) {
          setSessionHandle(json.data.sessionId);
        }
        const sessionUser = json?.data?.user;
        if (!sessionUser) {
          setCurrentAuthUser(null);
          return;
        }

        setCurrentAuthUser(sessionUser);
        await handleVerifyUserRoleAndConfigure(sessionUser, false);
      } catch (err) {
        console.warn('Error verificando sesión:', err);
      }
    };

    checkSession();

    const handleAuthChanged = () => {
      void checkSession();
    };
    window.addEventListener('frenyer:auth-changed', handleAuthChanged);

    return () => {
      window.removeEventListener('frenyer:auth-changed', handleAuthChanged);
    };
  }, []);

  // Checkout Form fields
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerDoc, setCustomerDoc] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [deliveryMethod, setDeliveryMethod] = useState<DeliveryMethod>('RETIRO');
  const [deliveryDomicilioEnabled, setDeliveryDomicilioEnabled] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem('frenyer_delivery_methods');
      if (raw) return JSON.parse(raw)?.domicilio === true;
    } catch {}
    return false;
  });
  const [selectedBranchId, setSelectedBranchId] = useState('suc-01');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryInstructions, setDeliveryInstructions] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('PAGO_MOVIL');
  const [paymentReference, setPaymentReference] = useState('');
  const [orderNotes, setOrderNotes] = useState('');

  // Toast
  const [toast, setToast] = useState<{ message: string; type?: 'success' | 'info' } | null>(null);
  const showToast = (message: string, type: 'success' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  // Consulta automática por cédula al dejar el campo (los datos quedan editables).
  const [cedulaHint, setCedulaHint] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);
  const lastCedulaLookupRef = useRef('');
  const applyCheckoutCedula = useCedulaAutofill(showToast);

  const handleCedulaBlur = useCallback(() => {
    const parsed = parseCedulaDoc(customerDoc);
    if (!parsed || parsed.normalized === lastCedulaLookupRef.current) return;
    lastCedulaLookupRef.current = parsed.normalized;
    (async () => {
      const outcome = await lookupCedula(parsed.normalized);
      if (outcome.ok) {
        applyCheckoutCedula(outcome.data, {
          setDoc: setCustomerDoc,
          setName: setCustomerName
        }, { name: customerName });
        const loc = [
          outcome.data.location.estado,
          outcome.data.location.municipio,
          outcome.data.location.parroquia
        ].filter((part) => part.trim().length > 0).join(' · ');
        setCedulaHint(loc ? { text: `Registro: ${loc}`, tone: 'ok' } : null);
      } else if (outcome.reason === 'not-configured') {
        setCedulaHint(null); // Función dormida: sin credenciales no molesta al cliente
      } else if (outcome.reason === 'unavailable') {
        setCedulaHint({ text: 'No pudimos consultar el registro ahora; completa los datos.', tone: 'warn' });
      } else {
        setCedulaHint({ text: 'No se encontró la cédula en el registro; completa los datos.', tone: 'warn' });
      }
    })();
  }, [customerDoc, customerName, applyCheckoutCedula]);

  // Sync cart to storage (aislado por slug y notifica al guardia global de salida)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      localStorage.setItem(cartStorageKey, JSON.stringify(cart));
      window.dispatchEvent(new Event('frenyer:cart-changed'));
    }
  }, [cart, cartStorageKey]);

  // Recargar carrito si el usuario navega a otra tienda por slug
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const saved = localStorage.getItem(cartStorageKey);
      setCart(saved ? JSON.parse(saved) : []);
    } catch {
      setCart([]);
    }
  }, [cartStorageKey]);

  // Sincronizar título del navegador y favicon con la configuración de la tienda activa
  useEffect(() => {
    applyBrandingToDocument(
      { businessName: businessConfig.businessName, favicon: businessConfig.favicon },
      `${businessConfig.businessName} — Tienda Online`
    );
  }, [businessConfig.businessName, businessConfig.favicon]);

  // Escuchar cambios guardados desde Configuraciones -> Negocio para reflejo inmediato
  useEffect(() => {
    const handleProfileUpdated = (event: Event) => {
      const custom = event as CustomEvent<any>;
      const updated = custom?.detail;
      if (!updated) return;
      const sameOrg =
        !businessConfig.organizationId ||
        !updated.organizationId ||
        updated.organizationId === businessConfig.organizationId;
      if (!urlSlug || sameOrg) {
        setBusinessConfig(prev => ({
          ...prev,
          businessName: updated.businessName?.trim() || DEFAULT_BUSINESS_PROFILE.businessName,
          rif: updated.rif?.trim() || DEFAULT_BUSINESS_PROFILE.rif,
          email: updated.email?.trim() || DEFAULT_BUSINESS_PROFILE.email,
          address: updated.address?.trim() || DEFAULT_BUSINESS_PROFILE.address,
          phone: updated.phone?.trim() || DEFAULT_BUSINESS_PROFILE.phone,
          whatsapp: updated.whatsapp?.trim() || updated.phone?.trim() || DEFAULT_BUSINESS_PROFILE.whatsapp,
          slogan: updated.slogan?.trim() || prev.slogan || DEFAULT_BUSINESS_PROFILE.slogan,
          logo: 'logo' in updated ? updated.logo : prev.logo,
          favicon: 'favicon' in updated ? updated.favicon : prev.favicon
        }));
      }
    };
    window.addEventListener('frenyer:business-profile-updated', handleProfileUpdated);
    return () => window.removeEventListener('frenyer:business-profile-updated', handleProfileUpdated);
  }, [urlSlug, businessConfig.organizationId]);

  // Load catalog & bcv rate (Strictly from active tenant database without cross-tenant or legacy fallbacks)
  useEffect(() => {
    let alive = true;
    const initData = async () => {
      setIsLoading(true);
      try {
        const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 30000));
        // La config por slug distingue 404 (tienda inexistente) de un fallo transitorio.
        const configPromise = urlSlug
          ? fetch(`/api/public/config/${encodeURIComponent(urlSlug)}`)
              .then(async (r) => {
                if (r.status === 404) return { notFound: true as const };
                if (!r.ok) return null;
                const json = await r.json().catch(() => null);
                return json?.success && json?.data ? json.data : null;
              })
              .catch(() => null)
          : fetchPublicConfigFromApi().catch(() => null);
        const dataPromise = Promise.all([
          urlSlug ? fetchPublicProductsFromSupabase(urlSlug).catch(() => []) : fetchProductsFromSupabase().catch(() => []),
          configPromise,
          fetch('/api/bcv/rates').then(r => r.json()).catch(() => null)
        ]);

        const [dbProds, cfg, bcvRes] = await Promise.race([dataPromise, timeoutPromise]) as any;
        if (!alive) return;

        if (cfg && (cfg as any).notFound) {
          setStoreNotFound(true);
          setProducts([]);
          return;
        }
        setStoreNotFound(false);

        let effectiveBcv = bcvRate;
        if (bcvRes) {
          const rateVal = Number(bcvRes.appliedRate) || Number(bcvRes.usdRate) || Number(bcvRes.currentRate);
          if (rateVal && rateVal > 0) {
            effectiveBcv = rateVal;
            setBcvRate(rateVal);
          }
        }

        if (cfg) {
          const resolvedAddress = cfg.address?.trim() || DEFAULT_BUSINESS_PROFILE.address;
          setBusinessConfig({
            organizationId: cfg.organizationId,
            slug: cfg.slug || urlSlug,
            businessName: cfg.businessName?.trim() || DEFAULT_BUSINESS_PROFILE.businessName,
            rif: cfg.rif?.trim() || DEFAULT_BUSINESS_PROFILE.rif,
            phone: cfg.phone?.trim() || DEFAULT_BUSINESS_PROFILE.phone,
            whatsapp: cfg.whatsapp?.trim() || cfg.phone?.trim() || DEFAULT_BUSINESS_PROFILE.whatsapp,
            email: cfg.email?.trim() || DEFAULT_BUSINESS_PROFILE.email,
            address: resolvedAddress,
            slogan: cfg.slogan?.trim() || DEFAULT_BUSINESS_PROFILE.slogan,
            logo: cfg.logo || null,
            favicon: cfg.favicon || null,
            bcvRate: Number(cfg.bcvRate) || effectiveBcv,
            bcvRateDate: cfg.bcvRateDate || 'Hoy',
            branches: Array.isArray(cfg.branches) && cfg.branches.length > 0
              ? cfg.branches
              : [{ id: 'suc-01', name: 'Sede Principal', address: resolvedAddress }]
          });
        }

        const rawList = Array.isArray(dbProds) ? dbProds : [];
        const mapped: Product[] = rawList.map((p: any) => ({
          id: p.id || p.sku,
          name: p.name,
          sku: p.sku,
          barcode: p.barcode,
          category: p.category || 'General',
          brand: p.brand || '',
          description: p.description || 'Producto disponible para despacho inmediato.',
          priceUsd: Number(p.price_usd || p.priceUsd) || 0,
          costUsd: Number(p.cost_usd || p.costUsd) || 0,
          stock: Number(p.stock) || 0,
          minStock: Number(p.min_stock || p.minStock) || 0,
          status: (Number(p.stock) || 0) <= 0 ? 'Agotado' : 'Activo',
          image_url: p.image_url,
          isFeatured: Boolean(p.is_featured ?? p.isFeatured)
        }));
        setProducts(mapped);
      } catch (err) {
        console.warn('Error cargando catálogo de la tienda:', err);
        if (alive) setProducts([]);
      } finally {
        if (alive) setIsLoading(false);
      }
    };

    void initData();
    return () => { alive = false; };
  }, [urlSlug]);

  // --- SHORTCUT: Ctrl + A + S TO ADMIN ---
  useEffect(() => {
    const keyHistory: string[] = [];
    let lastKeyTime = Date.now();

    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isInput =
        activeEl instanceof HTMLInputElement ||
        activeEl instanceof HTMLTextAreaElement ||
        activeEl instanceof HTMLSelectElement ||
        (activeEl && activeEl.getAttribute('contenteditable') === 'true');

      if (isInput) return;

      const now = Date.now();
      if (now - lastKeyTime > 2000) keyHistory.length = 0;
      lastKeyTime = now;

      keyHistory.push(e.key.toLowerCase());
      if (keyHistory.length > 5) keyHistory.shift();

      const isCtrlActive = e.ctrlKey || keyHistory.includes('control');
      const lastTwo = keyHistory.slice(-2);
      if (isCtrlActive && lastTwo[0] === 'a' && lastTwo[1] === 's') {
        e.preventDefault();
        keyHistory.length = 0;
        navigate('/ventas-flash/pedidos');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [navigate]);

  // --- CATEGORÍAS DINÁMICAS DEL CATÁLOGO DEL TENANT ---
  const systemCategories = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => {
      if (p.category && p.category.trim()) {
        set.add(p.category.trim());
      }
    });
    return Array.from(set).sort();
  }, [products]);

  // --- MARCAS REALES DEL CATÁLOGO (vacío si el tenant aún no las registra) ---
  const systemBrands = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => {
      if (p.brand && p.brand.trim()) {
        set.add(p.brand.trim());
      }
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [products]);

  // --- RANGO REAL DE PRECIOS DEL CATÁLOGO ---
  const priceBounds = useMemo(() => {
    if (products.length === 0) return { min: 0, max: 0 };
    let min = Number.POSITIVE_INFINITY;
    let max = 0;
    products.forEach(p => {
      const value = Number(p.priceUsd) || 0;
      if (value < min) min = value;
      if (value > max) max = value;
    });
    return { min: Number.isFinite(min) ? Math.floor(min) : 0, max: Math.ceil(max) };
  }, [products]);

  const countByCategory = useMemo(() => {
    const map = new Map<string, number>();
    products.forEach(p => {
      const key = (p.category || 'General').trim();
      map.set(key, (map.get(key) || 0) + 1);
    });
    return map;
  }, [products]);

  const normalizeText = useCallback((str: string) => {
    return (str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }, []);

  const intelligentMatch = useCallback((product: Product, query: string) => {
    const cleanQuery = normalizeText(query);
    if (!cleanQuery) return true;
    const tokens = cleanQuery.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;

    const searchableText = normalizeText(
      `${product.name} ${product.sku} ${product.category} ${product.brand} ${product.description || ''} ${product.barcode || ''}`
    );

    return tokens.every(token => searchableText.includes(token));
  }, [normalizeText]);

  // Predictive typing suggestions
  const predictiveSuggestions = useMemo(() => {
    const q = deferredSearchTerm.trim();
    if (!q || q.length < 1) return { products: [], categories: [], brands: [] };

    const matchedProducts = products
      .filter(p => intelligentMatch(p, q))
      .slice(0, 6);

    const matchedCategories = systemCategories
      .filter(cat => normalizeText(cat).includes(normalizeText(q)))
      .slice(0, 3);

    const matchedBrands = Array.from(new Set(products.map(p => p.brand).filter((b): b is string => Boolean(b))))
      .filter(b => normalizeText(b).includes(normalizeText(q)))
      .slice(0, 3);

    return {
      products: matchedProducts,
      categories: matchedCategories,
      brands: matchedBrands
    };
  }, [products, deferredSearchTerm, systemCategories, intelligentMatch, normalizeText]);

  // Filtered catalog with intelligent search
  const filteredProducts = useMemo(() => {
    const min = priceMin.trim() === '' ? null : Number(priceMin);
    const max = priceMax.trim() === '' ? null : Number(priceMax);

    const list = products.filter(p => {
      // 1. System category chip filter
      if (selectedCategory !== 'ALL') {
        if ((p.category || '').trim() !== selectedCategory) return false;
      }

      // 2. Intelligent Search query
      if (deferredSearchTerm.trim()) {
        if (!intelligentMatch(p, deferredSearchTerm)) return false;
      }

      // 3. Marca / fabricante
      if (selectedBrands.length > 0) {
        if (!selectedBrands.includes((p.brand || '').trim())) return false;
      }

      // 4. Rango de precio en USD
      if (min !== null && !Number.isNaN(min) && p.priceUsd < min) return false;
      if (max !== null && !Number.isNaN(max) && p.priceUsd > max) return false;

      // 5. Disponibilidad y destacados
      if (inStockOnly && p.stock <= 0) return false;
      if (featuredOnly && !p.isFeatured) return false;

      return true;
    });

    if (sortBy === 'price-asc') return [...list].sort((a, b) => a.priceUsd - b.priceUsd);
    if (sortBy === 'price-desc') return [...list].sort((a, b) => b.priceUsd - a.priceUsd);
    if (sortBy === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name, 'es'));
    return list;
  }, [
    products,
    selectedCategory,
    deferredSearchTerm,
    intelligentMatch,
    selectedBrands,
    priceMin,
    priceMax,
    inStockOnly,
    featuredOnly,
    sortBy
  ]);

  // Render incremental del catálogo: evita montar cientos de tarjetas a la vez.
  const SHOP_PAGE_SIZE = 24;
  const [visibleProductCount, setVisibleProductCount] = useState(SHOP_PAGE_SIZE);
  useEffect(() => {
    setVisibleProductCount(SHOP_PAGE_SIZE);
  }, [deferredSearchTerm, selectedCategory, selectedBrands, priceMin, priceMax, inStockOnly, featuredOnly, sortBy]);
  const visibleProducts = useMemo(
    () => filteredProducts.slice(0, visibleProductCount),
    [filteredProducts, visibleProductCount]
  );

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (selectedCategory !== 'ALL') count += 1;
    if (searchTerm.trim()) count += 1;
    count += selectedBrands.length;
    if (priceMin.trim() !== '' || priceMax.trim() !== '') count += 1;
    if (inStockOnly) count += 1;
    if (featuredOnly) count += 1;
    return count;
  }, [selectedCategory, searchTerm, selectedBrands, priceMin, priceMax, inStockOnly, featuredOnly]);

  const clearFilters = useCallback(() => {
    setSelectedCategory('ALL');
    setSearchTerm('');
    setSelectedBrands([]);
    setPriceMin('');
    setPriceMax('');
    setInStockOnly(false);
    setFeaturedOnly(false);
    setSortBy('relevance');
  }, []);

  const toggleBrand = useCallback((brand: string) => {
    setSelectedBrands(prev => (prev.includes(brand) ? prev.filter(b => b !== brand) : [...prev, brand]));
  }, []);

  // Cart operations
  const totalCartUnits = useMemo(() => cart.reduce((acc, item) => acc + item.quantity, 0), [cart]);

  const totalCartUSD = useMemo(() => {
    const raw = cart.reduce((acc, item) => acc + item.product.priceUsd * item.quantity, 0);
    return Math.round(raw * 100) / 100;
  }, [cart]);

  const totalCartVES = useMemo(() => convertUSDtoVES(totalCartUSD, bcvRate), [totalCartUSD, bcvRate]);

  const addToCart = (product: Product, quantityToAdd = 1) => {
    if (product.stock <= 0) {
      showToast('Este producto no tiene existencias disponibles.', 'info');
      return;
    }

    setCart(prev => {
      const idx = prev.findIndex(item => item.product.sku === product.sku);
      if (idx >= 0) {
        const currentQty = prev[idx].quantity;
        const nextQty = Math.min(product.stock, currentQty + quantityToAdd);
        if (nextQty === currentQty) {
          showToast(`Límite de stock alcanzado (${product.stock} unids).`, 'info');
          return prev;
        }
        const updated = [...prev];
        updated[idx] = { ...updated[idx], quantity: nextQty };
        showToast(`Agregado al carrito: ${product.name}`);
        return updated;
      } else {
        const initialQty = Math.min(product.stock, quantityToAdd);
        showToast(`Agregado al carrito: ${product.name}`);
        return [...prev, { product, quantity: initialQty }];
      }
    });
  };

  const updateCartQuantity = (sku: string, delta: number) => {
    setCart(prev =>
      prev
        .map(item => {
          if (item.product.sku === sku) {
            const nextQty = item.quantity + delta;
            if (nextQty <= 0) return null;
            if (nextQty > item.product.stock) {
              showToast(`Límite de inventario: ${item.product.stock} unids.`, 'info');
              return item;
            }
            return { ...item, quantity: nextQty };
          }
          return item;
        })
        .filter(Boolean) as CartItem[]
    );
  };

  const removeFromCart = (sku: string) => {
    setCart(prev => prev.filter(item => item.product.sku !== sku));
    showToast('Producto eliminado del carrito.');
  };

  const clearCart = () => {
    setCart([]);
    showToast('Carrito vaciado.');
  };

  const formatPrice = (usdAmount: number) => {
    const ves = convertUSDtoVES(usdAmount, bcvRate);
    if (activeCurrency === 'VES') {
      return { main: formatVES(ves), sub: formatUSD(usdAmount) };
    }
    return { main: formatUSD(usdAmount), sub: formatVES(ves) };
  };

  // Open WhatsApp with prefilled message
  const handleOpenWhatsApp = (customMessage?: string) => {
    const defaultMsg = `Hola ${businessConfig.businessName}, me gustaría solicitar información y realizar un pedido.`;
    const message = customMessage || defaultMsg;
    const cleanPhone = (businessConfig.whatsapp || businessConfig.phone || DEFAULT_BUSINESS_PROFILE.whatsapp).replace(/\D/g, '');
    const phoneWithCode = cleanPhone.startsWith('58') ? cleanPhone : `58${cleanPhone.replace(/^0/, '')}`;
    const url = `https://wa.me/${phoneWithCode}?text=${encodeURIComponent(message)}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  // Compartir producto: usa el share nativo y, si no está disponible, copia el enlace
  const handleShareProduct = async (product: Product) => {
    const slug = businessConfig.slug || urlSlug || '';
    const storeUrl = `${window.location.origin}/tienda/${slug}`;
    const shareText = `${product.name} — ${businessConfig.businessName}`;
    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        await navigator.share({ title: product.name, text: shareText, url: storeUrl });
        return;
      }
      await navigator.clipboard.writeText(storeUrl);
      showToast('Enlace de la tienda copiado.');
    } catch {
      showToast('No se pudo compartir el producto.', 'info');
    }
  };

  // Order confirmation
  const handleConfirmOrder = async () => {
    if (!customerName.trim() || !customerPhone.trim()) {
      showToast('Por favor ingrese su nombre y teléfono.', 'info');
      setCheckoutStep(1);
      return;
    }
    if (deliveryMethod === 'DOMICILIO' && !deliveryAddress.trim()) {
      showToast('Por favor ingrese la dirección de entrega.', 'info');
      setCheckoutStep(2);
      return;
    }

    setIsSubmittingOrder(true);
    try {
      const selectedBranch = businessConfig.branches.find(b => b.id === selectedBranchId);
      const branchName = selectedBranch ? selectedBranch.name : 'Sede Principal';

      const payload = {
        store_slug: urlSlug || businessConfig.slug,
        organization_id: businessConfig.organizationId,
        customer_name: customerName.trim(),
        customer_phone: customerPhone.trim(),
        customer_email: customerEmail.trim() || undefined,
        customer_doc: customerDoc.trim() || undefined,
        delivery_method: deliveryMethod,
        delivery_address: deliveryMethod === 'DOMICILIO' ? deliveryAddress.trim() : `Retiro en ${branchName}`,
        delivery_instructions: deliveryInstructions.trim() || undefined,
        payment_method: paymentMethod,
        payment_status: paymentMethod === 'EFECTIVO_USD' ? 'PENDIENTE' : paymentReference.trim() ? 'PAGADO' : 'PENDIENTE',
        payment_reference: paymentReference.trim() || null,
        currency: activeCurrency,
        exchange_rate: bcvRate,
        branch_id: selectedBranchId,
        branch_name: branchName,
        notes: orderNotes.trim() || undefined,
        items: cart.map(item => ({
          product_id: item.product.id,
          sku: item.product.sku,
          name: item.product.name,
          quantity: item.quantity,
          unit_price_usd: item.product.priceUsd
        }))
      };

      const result = await createOrderInApi(payload);
      if (result.success && result.data) {
        setCompletedOrder(result.data);
        setCheckoutStep(4);
        clearCart();
        showToast(`¡Pedido ${result.data.order_number} confirmado exitosamente!`);
      } else {
        showToast(result.error || 'No se pudo procesar el pedido. Intente nuevamente.', 'info');
      }
    } catch (err: any) {
      showToast(err?.message || 'Error de comunicación.', 'info');
    } finally {
      setIsSubmittingOrder(false);
    }
  };

  // Tracker
  const handleSearchTrackedOrders = async () => {
    if (!trackerQuery.trim()) return;
    setIsSearchingOrders(true);
    try {
      const allOrders = await fetchOrdersFromApi();
      const q = trackerQuery.toLowerCase().trim();
      const matched = allOrders.filter((o: any) => {
        return (
          o.order_number?.toLowerCase().includes(q) ||
          o.customer_phone?.toLowerCase().includes(q) ||
          o.customer_doc?.toLowerCase().includes(q) ||
          o.customer_name?.toLowerCase().includes(q)
        );
      });
      setTrackedOrders(matched);
    } catch {
      setTrackedOrders([]);
    } finally {
      setIsSearchingOrders(false);
    }
  };

  // Panel de filtros reutilizado en escritorio (sidebar) y móvil (hoja inferior)
  const filtersPanel = (
    <div className="cr-filters-card">
      <div className="cr-filters-head">
        <span className="cr-filters-title">Filtros de búsqueda</span>
        {activeFilterCount > 0 && (
          <button type="button" className="cr-filters-clear" onClick={clearFilters}>
            Limpiar ({activeFilterCount})
          </button>
        )}
      </div>

      <div className="cr-filter-group">
        <div className="cr-filter-label">Rubro</div>
        <label className="cr-filter-option">
          <input
            type="radio"
            name="cr-rubro"
            checked={selectedCategory === 'ALL'}
            onChange={() => setSelectedCategory('ALL')}
          />
          <span>Todas</span>
          <em>{products.length}</em>
        </label>
        {systemCategories.map(cat => (
          <label key={cat} className="cr-filter-option">
            <input
              type="radio"
              name="cr-rubro"
              checked={selectedCategory === cat}
              onChange={() => setSelectedCategory(cat)}
            />
            <span title={cat}>{cat}</span>
            <em>{countByCategory.get(cat) || 0}</em>
          </label>
        ))}
      </div>

      <div className="cr-filter-group">
        <div className="cr-filter-label">Marca / fabricante</div>
        {systemBrands.length === 0 ? (
          <p className="cr-filter-empty">
            Este catálogo todavía no registra marcas. Puedes agregarlas desde Inventario.
          </p>
        ) : (
          systemBrands.map(brand => (
            <label key={brand} className="cr-filter-option">
              <input
                type="checkbox"
                checked={selectedBrands.includes(brand)}
                onChange={() => toggleBrand(brand)}
              />
              <span title={brand}>{brand}</span>
            </label>
          ))
        )}
      </div>

      <div className="cr-filter-group">
        <div className="cr-filter-label">Precio (USD)</div>
        <div className="cr-price-row">
          <input
            type="number"
            inputMode="decimal"
            min={0}
            className="cr-price-input"
            placeholder="Mín."
            aria-label="Precio mínimo en dólares"
            value={priceMin}
            onChange={e => setPriceMin(e.target.value)}
          />
          <span style={{ color: '#9CA3AF', fontSize: 12 }}>—</span>
          <input
            type="number"
            inputMode="decimal"
            min={0}
            className="cr-price-input"
            placeholder="Máx."
            aria-label="Precio máximo en dólares"
            value={priceMax}
            onChange={e => setPriceMax(e.target.value)}
          />
        </div>
        <div className="cr-price-hint">
          Catálogo entre {formatUSD(priceBounds.min)} y {formatUSD(priceBounds.max)}
        </div>
      </div>

      <div className="cr-filter-group">
        <div className="cr-filter-label">Disponibilidad</div>
        <label className="cr-filter-option">
          <input
            type="checkbox"
            checked={inStockOnly}
            onChange={e => setInStockOnly(e.target.checked)}
          />
          <span>Solo con stock</span>
        </label>
        <label className="cr-filter-option">
          <input
            type="checkbox"
            checked={featuredOnly}
            onChange={e => setFeaturedOnly(e.target.checked)}
          />
          <span>Solo destacados</span>
        </label>
      </div>
    </div>
  );

  return (
    <div className="cr-store-root">
      {/* SCOPED STYLING */}
      <style>{`
        .cr-store-root {
          min-height: 100vh;
          background: #ffffff;
          color: #1e293b;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          position: relative;
          padding-bottom: 74px;
          overflow-x: clip;
        }
        .cr-store-root button {
          transition:
            background-color var(--button-motion-duration) ease-out,
            border-color var(--button-motion-duration) ease-out,
            color var(--button-motion-duration) ease-out,
            transform var(--button-press-duration) ease-out,
            scale var(--button-press-duration) ease-out,
            box-shadow var(--button-motion-duration) ease-out;
        }
        .cr-store-root .cr-banner-btn-tech,
        .cr-store-root .cr-banner-btn-moto,
        .cr-store-root .cr-card-action-btn {
          border-radius: var(--button-radius);
          padding: 7px 12px;
          font-size: 12px;
        }
        @media (prefers-reduced-motion: reduce) {
          .cr-store-root button {
            transition-duration: 0.01ms;
          }
        }
        @media (min-width: 768px) {
          .cr-store-root {
            padding-bottom: 0;
          }
        }

        /* Top Header */
        .cr-topbar {
          background: #ffffff;
          border-bottom: 1px solid #f1f5f9;
          position: sticky;
          top: 0;
          z-index: 50;
          box-shadow: 0 1px 4px rgba(0,0,0,0.03);
        }
        .cr-topbar-inner {
          max-width: 1320px;
          margin: 0 auto;
          padding: 12px 16px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 16px;
        }
        @media (min-width: 768px) {
          .cr-topbar-inner {
            padding: 16px 28px;
          }
        }

        /* 1. Identidad Corporativa configurable */
        .cr-brand-group {
          display: flex;
          align-items: center;
          gap: 12px;
          cursor: pointer;
          user-select: none;
          min-width: 0;
        }
        .cr-brand-title {
          font-size: 16px;
          font-weight: 800;
          letter-spacing: -0.02em;
          color: #0f172a;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: min(50vw, 380px);
        }
        @media (min-width: 640px) {
          .cr-brand-title {
            font-size: 19px;
          }
        }
        @media (min-width: 1024px) {
          .cr-brand-title {
            font-size: 21px;
          }
        }

        /* Header Right Actions */
        .cr-header-actions {
          display: flex;
          align-items: center;
          gap: 12px;
        }
        .cr-icon-btn {
          background: transparent;
          border: none;
          color: #334155;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          position: relative;
          padding: 6px;
          border-radius: 50%;
          transition: background 0.15s ease;
          min-width: 36px;
          min-height: 36px;
        }
        .cr-icon-btn:hover {
          background: #f1f5f9;
        }
        .cr-badge-count {
          position: absolute;
          top: -2px;
          right: -4px;
          background: #111827;
          color: #ffffff;
          font-size: 11px;
          font-weight: 700;
          min-width: 18px;
          height: 18px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 0 4px;
          border: 2px solid #ffffff;
        }

        /* Mobile Top Search Bar */
        .cr-mobile-search-row {
          padding: 8px 16px 12px;
          background: #ffffff;
          border-bottom: 1px solid #f1f5f9;
        }
        @media (min-width: 768px) {
          .cr-mobile-search-row {
            display: none;
          }
        }

        .cr-mobile-search-box {
          display: flex;
          align-items: center;
          border: 1px solid #e2e8f0;
          border-radius: 9999px;
          padding: 2px 2px 2px 14px;
          background: #ffffff;
          box-shadow: 0 1px 3px rgba(0,0,0,0.04);
        }
        .cr-mobile-search-input {
          flex: 1;
          border: none;
          outline: none;
          background: transparent;
          font-size: 13.5px;
          color: #0f172a;
        }
        .cr-mobile-search-btn {
          width: 38px;
          height: 38px;
          border-radius: 50%;
          background: #111827;
          color: #ffffff;
          border: none;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          flex-shrink: 0;
        }

        /* 2. Storefront Hero (100% configurable por tenant) */
        .cr-hero-section {
          max-width: 1320px;
          margin: 16px auto 20px;
          padding: 0 16px;
          position: relative;
        }
        @media (min-width: 768px) {
          .cr-hero-section {
            margin: 24px auto 28px;
            padding: 0 28px;
          }
        }
        .store-hero-card {
          background: linear-gradient(135deg, #f8fafc 0%, #ffffff 55%, #f1f5f9 100%);
          border: 1px solid #e2e8f0;
          border-radius: 20px;
          padding: 20px;
          display: grid;
          grid-template-columns: 1fr;
          gap: 20px;
          align-items: center;
        }
        @media (min-width: 900px) {
          .store-hero-card {
            grid-template-columns: 1.55fr 1fr;
            padding: 28px 34px;
            gap: 28px;
            border-radius: 24px;
          }
        }
        .store-hero-title {
          font-size: clamp(1.5rem, 3vw, 2.35rem);
          font-weight: 800;
          letter-spacing: -0.025em;
          color: #0f172a;
          margin: 0 0 8px;
          line-height: 1.15;
          text-wrap: balance;
        }
        .store-hero-slogan {
          font-size: 15px;
          color: #475569;
          margin: 0 0 14px;
          line-height: 1.5;
          max-width: 60ch;
        }
        .store-hero-meta {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 6px 10px;
          font-size: 12.5px;
          color: #64748b;
          margin-bottom: 18px;
        }
        .store-hero-actions {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 10px;
        }
        .store-hero-cta {
          background: #111827;
          color: #ffffff;
          border: none;
          border-radius: 10px;
          padding: 10px 20px;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 8px;
          min-height: 40px;
          white-space: nowrap;
        }
        .store-hero-cta:hover {
          background: #1e293b;
        }
        .store-hero-secondary {
          background: #ffffff;
          color: #0f172a;
          border: 1px solid #cbd5e1;
          border-radius: 10px;
          padding: 10px 18px;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 8px;
          min-height: 40px;
          white-space: nowrap;
        }
        .store-hero-secondary:hover {
          background: #f8fafc;
          border-color: #94a3b8;
        }
        .store-hero-summary {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 16px;
          padding: 18px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        @media (max-width: 480px) {
          .store-hero-card {
            padding: 14px;
            gap: 14px;
            border-radius: 16px;
          }
          .store-hero-meta {
            word-break: break-word;
          }
          .store-hero-actions button {
            width: 100%;
            justify-content: center;
          }
          .store-hero-summary {
            padding: 14px;
          }
        }

        /* 3. Cabecera de catálogo y buscador */
        .cr-desktop-subhead-row {
          display: none;
        }
        @media (min-width: 768px) {
          .cr-desktop-subhead-row {
            max-width: 1320px;
            margin: 0 auto 16px;
            padding: 0 28px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 20px;
          }
        }
        .cr-title-left {
          font-size: 19px;
          font-weight: 800;
          color: #0f172a;
          letter-spacing: -0.015em;
          display: flex;
          align-items: baseline;
          gap: 10px;
        }
        .cr-title-right {
          font-size: 20px;
          font-weight: 800;
          color: #b91c1c;
          text-transform: uppercase;
          letter-spacing: -0.01em;
          flex: 1;
          text-align: right;
        }
        .cr-desktop-search-wrap {
          flex: 1.2;
          max-width: 440px;
          display: flex;
          align-items: center;
          border: 1px solid #cbd5e1;
          border-radius: 9999px;
          padding: 3px 3px 3px 18px;
          background: #ffffff;
        }
        .cr-desktop-search-input {
          flex: 1;
          border: none;
          outline: none;
          font-size: 14px;
          color: #0f172a;
          background: transparent;
        }
        .cr-desktop-search-btn {
          width: 38px;
          height: 38px;
          border-radius: 50%;
          background: #1e3a8a;
          color: #ffffff;
          border: none;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          transition: background 0.15s ease;
        }
        .cr-desktop-search-btn:hover {
          background: #172554;
        }

        /* 4. Pastillas de Filtro estrictamente del sistema */
        .cr-chips-container {
          max-width: 1320px;
          margin: 0 auto 20px;
          padding: 0 16px;
        }
        @media (min-width: 768px) {
          .cr-chips-container {
            padding: 0 28px;
            margin-bottom: 24px;
          }
        }

        .cr-mobile-heading-switcher {
          display: flex;
          flex-direction: column;
          gap: 10px;
          margin-bottom: 14px;
        }
        @media (min-width: 768px) {
          .cr-mobile-heading-switcher {
            display: none;
          }
        }

        .cr-mobile-heading-title {
          font-size: 18px;
          font-weight: 800;
          text-transform: uppercase;
          text-align: center;
          margin: 0;
          letter-spacing: -0.02em;
        }

        .cr-mobile-toggle-group {
          display: flex;
          gap: 8px;
          justify-content: center;
        }
        .cr-mobile-tab-btn {
          flex: 1;
          max-width: 180px;
          padding: 8px 12px;
          border-radius: 9999px;
          font-size: 12.5px;
          font-weight: 700;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
          color: #475569;
          cursor: pointer;
          transition: all 0.15s ease;
          text-align: center;
        }
        .cr-mobile-tab-btn.active-tech {
          background: #1e3a8a;
          color: #ffffff;
          border-color: #1e3a8a;
        }
        .cr-mobile-tab-btn.active-moto {
          background: #dc2626;
          color: #ffffff;
          border-color: #dc2626;
        }

        .cr-mobile-categories-scroll {
          display: flex;
          gap: 6px;
          overflow-x: auto;
          padding: 4px 0 8px;
          scrollbar-width: none;
        }
        @media (min-width: 768px) {
          .cr-mobile-categories-scroll {
            display: none;
          }
        }
        .cr-mobile-categories-scroll::-webkit-scrollbar {
          display: none;
        }

        .cr-desktop-chips-row {
          display: none;
        }
        @media (min-width: 768px) {
          .cr-desktop-chips-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            overflow-x: auto;
            padding-bottom: 4px;
          }
        }
        .cr-chip-group {
          display: flex;
          align-items: center;
          gap: 8px;
          flex-wrap: wrap;
        }
        .cr-chip {
          padding: 6px 14px;
          border-radius: 9999px;
          font-size: 13px;
          font-weight: 600;
          background: #f1f5f9;
          color: #475569;
          border: 1px solid transparent;
          cursor: pointer;
          transition: all 0.15s ease;
          white-space: nowrap;
        }
        .cr-chip:hover {
          background: #e2e8f0;
          color: #0f172a;
        }
        .cr-chip.active-blue {
          background: #1e3a8a;
          color: #ffffff;
          box-shadow: 0 2px 6px rgba(30, 58, 138, 0.25);
        }
        .cr-chip.active-red {
          background: #dc2626;
          color: #ffffff;
          box-shadow: 0 2px 6px rgba(220, 38, 38, 0.25);
        }

        /* 5. Catálogo de Productos */
        .cr-catalog-wrap {
          max-width: 1320px;
          margin: 0 auto;
          padding: 0 16px 40px;
        }
        @media (min-width: 768px) {
          .cr-catalog-wrap {
            padding: 0 28px 50px;
          }
        }

        .cr-product-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: 12px;
        }
        .cr-load-more-wrap {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 8px;
          padding: 22px 0 4px;
        }
        .cr-load-more-info {
          font-size: 12px;
          font-weight: 600;
          color: #64748b;
          text-align: center;
        }
        .cr-load-more-btn {
          min-height: 42px;
          padding: 0 26px;
          border-radius: 999px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #0f172a;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
        }
        @media (min-width: 640px) {
          .cr-product-grid {
            grid-template-columns: repeat(3, 1fr);
            gap: 16px;
          }
        }
        @media (min-width: 1024px) {
          .cr-product-grid {
            grid-template-columns: repeat(4, 1fr);
            gap: 20px;
          }
        }
        @media (min-width: 1280px) {
          .cr-product-grid {
            grid-template-columns: repeat(6, 1fr);
            gap: 16px;
          }
        }

        /* Product Card */
        .cr-product-card {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 16px;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          box-shadow: 0 2px 6px rgba(0,0,0,0.03);
          transition: all 0.2s ease;
          position: relative;
        }
        .cr-product-card:hover {
          transform: translateY(-3px);
          box-shadow: 0 8px 24px rgba(0,0,0,0.08);
          border-color: #cbd5e1;
        }

        .cr-card-image-box {
          height: 130px;
          background: #f8fafc;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 8px;
          position: relative;
          overflow: hidden;
        }
        @media (min-width: 768px) {
          .cr-card-image-box {
            height: 150px;
          }
        }
        .cr-card-image-box img {
          max-width: 100%;
          max-height: 100%;
          object-fit: contain;
          transition: transform 0.2s ease;
        }
        .cr-product-card:hover .cr-card-image-box img {
          transform: scale(1.05);
        }

        .cr-card-content {
          padding: 12px;
          display: flex;
          flex-direction: column;
          flex: 1;
        }
        .cr-card-title {
          font-size: 13px;
          font-weight: 700;
          color: #0f172a;
          margin: 0 0 4px;
          line-height: 1.35;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
          min-height: 35px;
        }
        .cr-card-stars {
          display: flex;
          align-items: center;
          gap: 2px;
          margin-bottom: 6px;
          color: #eab308;
        }
        .cr-card-price-row {
          margin-top: auto;
          margin-bottom: 10px;
        }
        .cr-card-price-main {
          font-size: 15px;
          font-weight: 800;
          color: #0f172a;
        }
        .cr-card-price-sub {
          font-size: 11px;
          color: #64748b;
        }

        .cr-card-action-btn {
          width: 100%;
          border: none;
          border-radius: var(--button-radius);
          height: auto;
          padding: 7px 12px;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          transition: all 0.15s ease;
        }
        .cr-card-action-btn.tech {
          background: #1e3a8a;
          color: #ffffff;
        }
        .cr-card-action-btn.tech:hover {
          background: #172554;
        }
        .cr-card-action-btn.moto {
          background: #dc2626;
          color: #ffffff;
        }
        .cr-card-action-btn.moto:hover {
          background: #b91c1c;
        }

        .cr-express-delivery-card {
          position: fixed;
          bottom: 84px;
          left: 18px;
          z-index: 45;
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 18px;
          padding: 12px 16px;
          box-shadow: 0 10px 30px rgba(0,0,0,0.12);
          display: flex;
          align-items: center;
          gap: 12px;
          cursor: pointer;
          transition: transform 0.2s ease, box-shadow 0.2s ease;
          animation: floatSlow 3s ease-in-out infinite alternate;
        }
        @media (min-width: 768px) {
          .cr-express-delivery-card {
            bottom: 24px;
            left: 24px;
          }
        }
        @keyframes floatSlow {
          0% { transform: translateY(0); }
          100% { transform: translateY(-4px); }
        }
        .cr-express-delivery-card:hover {
          box-shadow: 0 14px 35px rgba(0,0,0,0.18);
        }

        .cr-truck-icon-wrap {
          width: 44px;
          height: 44px;
          border-radius: 12px;
          background: #fef2f2;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #dc2626;
          flex-shrink: 0;
        }

        .cr-whatsapp-fab {
          position: fixed;
          bottom: 84px;
          right: 18px;
          z-index: 45;
          width: 52px;
          height: 52px;
          border-radius: 50%;
          background: #25d366;
          color: #ffffff;
          display: flex;
          align-items: center;
          justify-content: center;
          box-shadow: 0 4px 18px rgba(37, 211, 102, 0.45);
          cursor: pointer;
          border: none;
          transition: all 0.2s ease;
        }
        @media (min-width: 768px) {
          .cr-whatsapp-fab {
            bottom: 24px;
            right: 24px;
            width: 56px;
            height: 56px;
          }
        }
        .cr-whatsapp-fab:hover {
          transform: scale(1.08);
          background: #20ba59;
          box-shadow: 0 6px 24px rgba(37, 211, 102, 0.55);
        }

        .cr-mobile-bottom-bar {
          position: fixed;
          bottom: 0;
          left: 0;
          right: 0;
          height: 62px;
          background: #ffffff;
          border-top: 1px solid #e2e8f0;
          z-index: 50;
          display: flex;
          align-items: center;
          justify-content: space-around;
          box-shadow: 0 -2px 10px rgba(0,0,0,0.05);
        }
        @media (min-width: 768px) {
          .cr-mobile-bottom-bar {
            display: none;
          }
        }

        .cr-bottom-item {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 2px;
          background: transparent;
          border: none;
          color: #64748b;
          font-size: 10px;
          font-weight: 600;
          cursor: pointer;
          position: relative;
          flex: 1;
          height: 100%;
        }
        .cr-bottom-item.active {
          color: #1e3a8a;
        }
        .cr-bottom-badge {
          position: absolute;
          top: 6px;
          right: 28%;
          background: #dc2626;
          color: #ffffff;
          font-size: 9px;
          font-weight: 800;
          min-width: 15px;
          height: 15px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 0 2px;
        }

        .cr-drawer-backdrop {
          position: fixed;
          inset: 0;
          background: rgba(15, 23, 42, 0.5);
          backdrop-filter: blur(4px);
          z-index: 1000;
        }
        .cr-cart-drawer {
          position: fixed;
          top: 0;
          right: 0;
          bottom: 0;
          width: min(440px, 100vw);
          background: #ffffff;
          box-shadow: -8px 0 32px rgba(0, 0, 0, 0.15);
          z-index: 1001;
          display: flex;
          flex-direction: column;
        }

        .cr-currency-toggle {
          display: flex;
          border: 1px solid #e2e8f0;
          border-radius: 9999px;
          background: #f1f5f9;
          padding: 2px;
        }
        .cr-currency-btn {
          border: none;
          background: transparent;
          font-size: 11px;
          font-weight: 700;
          color: #64748b;
          padding: 3px 8px;
          border-radius: 9999px;
          cursor: pointer;
        }
        .cr-currency-btn.active {
          background: #ffffff;
          color: #1e3a8a;
          box-shadow: 0 1px 3px rgba(0,0,0,0.1);
        }

        /* --- ADAPTACIÓN MÓVIL: tienda funcional en pantallas pequeñas --- */
        .cr-mobile-simple-search {
          display: none; /* el buscador del header (con sugerencias) reemplaza esta barra duplicada */
        }

        /* Multimoneda móvil: botón compacto que despliega las opciones */
        .cr-currency-mobile {
          display: none;
          position: relative;
        }
        .cr-currency-mobile-btn {
          display: flex;
          align-items: center;
          gap: 3px;
          border: 1px solid #e2e8f0;
          border-radius: 9999px;
          background: #f1f5f9;
          color: #1e3a8a;
          font-size: 11px;
          font-weight: 800;
          padding: 5px 9px;
          cursor: pointer;
        }
        .cr-currency-menu {
          background: #ffffff;
          border: 1px solid #e2e8f0;
          border-radius: 12px;
          box-shadow: 0 10px 30px rgba(0, 0, 0, 0.15);
          padding: 6px;
          display: flex;
          flex-direction: column;
          gap: 3px;
          min-width: 118px;
        }
        .cr-currency-menu button {
          border: none;
          border-radius: 8px;
          background: transparent;
          color: #334155;
          font-size: 12px;
          font-weight: 700;
          padding: 8px 12px;
          cursor: pointer;
          text-align: left;
          transition: background 0.15s ease;
        }
        .cr-currency-menu button:hover {
          background: #f1f5f9;
        }
        .cr-currency-menu button.active-currency-option {
          background: #eff6ff;
          color: #1e3a8a;
        }
        @media (max-width: 767px) {
          .cr-topbar-inner {
            padding: 10px 12px;
            gap: 8px;
          }
          .cr-brand-title {
            font-size: 15px;
          }
          /* El texto le la cabecera no cabe: en móvil queda el icono del camión */
          .cr-tracker-label,
          .cr-user-chip-name,
          .cr-user-chip-chevron {
            display: none;
          }
          .cr-currency-btn {
            padding: 3px 6px;
            font-size: 10px;
          }
          /* Multimoneda: el toggle doble no cabe; botón compacto + menú desplegable */
          .cr-currency-desktop {
            display: none;
          }
          .cr-currency-mobile {
            display: block;
          }
          /* Banners apilados: a 2 columnas el contenido queda ilegible en 360px */
          .cr-banners-grid {
            grid-template-columns: 1fr;
          }
          .cr-banner-tech,
          .cr-banner-moto {
            min-height: 170px;
          }
          .cr-card-content {
            padding: 10px;
          }
          .cr-store-root .cr-card-action-btn {
            font-size: 11px;
            padding: 6px 8px;
          }
          .cr-express-delivery-card {
            /* Móvil: el chat vive en la barra inferior; la tarjeta express se retira */
            display: none;
          }
          .cr-truck-icon-wrap {
            width: 36px;
            height: 36px;
            border-radius: 10px;
          }
          .cr-whatsapp-fab {
            /* Móvil: el chat vive en la barra inferior; el FAB se retira (escritorio lo conserva) */
            display: none;
          }
          /* Cintillo superior: usuario, rastreo y carrito se reubicaron en la barra inferior */
          .cr-header-user,
          .cr-header-tracker,
          .cr-header-cart {
            display: none;
          }
          /* Barra inferior: 5 botones repartidos en el ancho de la pantalla */
          .cr-mobile-bottom-bar {
            justify-content: stretch;
            gap: 0;
          }
          .cr-bottom-item {
            flex: 1;
            min-width: 0;
            padding: 0 2px;
          }
          /* Item de chat en verde WhatsApp */
          .cr-bottom-chat {
            color: #16a34a;
          }
          /* Con los banners apilados los puntos del carrusel pierden sentido */
          .cr-carousel-dots {
            display: none;
          }
          .cr-toast {
            left: 16px;
            right: 16px;
            top: 12px;
            max-width: calc(100vw - 32px);
          }
        }
        @media (min-width: 768px) {
          .cr-banners-grid {
            grid-template-columns: 1fr 1fr;
          }
        }

        /* ====================================================================
           TEMA TIENDA — identidad amarilla, tarjetas pill y filtros laterales
           ==================================================================== */
        .cr-store-root {
          --cr-brand: #FFC93C;
          --cr-brand-strong: #FFB800;
          --cr-brand-soft: #FFF275;
          --cr-brand-tint: #FFFBEB;
          --cr-ink: #111827;
          --cr-text: #1F2937;
          --cr-muted: #6B7280;
          --cr-canvas: #F7F7F5;
          --cr-border: #E7E7E2;
          --cr-pill: 999px;
          background: var(--cr-canvas);
          color: var(--cr-ink);
        }

        /* --- Barra superior --- */
        .cr-store-root .cr-topbar {
          background: var(--cr-brand);
          border-bottom: 1px solid rgba(17, 24, 39, 0.10);
          box-shadow: none;
        }
        .cr-store-root .cr-topbar-inner {
          padding: 10px 16px;
          gap: 12px;
        }
        @media (min-width: 768px) {
          .cr-store-root .cr-topbar-inner {
            padding: 12px 28px;
          }
        }
        .cr-store-root .cr-brand-title {
          color: var(--cr-ink);
          font-weight: 800;
          letter-spacing: -0.015em;
        }
        .cr-store-root .cr-icon-btn {
          color: var(--cr-ink);
        }
        .cr-store-root .cr-icon-btn:hover {
          background: rgba(17, 24, 39, 0.10);
        }
        .cr-store-root .cr-badge-count {
          background: var(--cr-ink);
          border-color: var(--cr-brand);
        }
        .cr-store-root .cr-header-actions {
          gap: 8px;
        }
        .cr-rate-chip {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          background: rgba(255, 255, 255, 0.55);
          border: 1px solid rgba(17, 24, 39, 0.12);
          border-radius: var(--cr-pill);
          padding: 6px 12px;
          font-size: 11.5px;
          font-weight: 800;
          color: var(--cr-ink);
          white-space: nowrap;
          font-variant-numeric: tabular-nums;
          min-height: 32px;
        }
        @media (max-width: 767px) {
          .cr-rate-chip {
            font-size: 10.5px;
            padding: 5px 9px;
            min-height: 28px;
          }
        }
        .cr-store-root .btn-minimal-tracker {
          background: rgba(255, 255, 255, 0.55);
          border-color: rgba(17, 24, 39, 0.12);
          color: var(--cr-ink);
        }
        .cr-store-root .btn-minimal-tracker:hover {
          background: #ffffff;
        }

        /* Buscador móvil sobre la banda amarilla */
        .cr-store-root .cr-mobile-search-row {
          background: var(--cr-brand);
          border-bottom: none;
          padding: 0 16px 12px;
        }
        .cr-store-root .cr-mobile-search-box {
          height: 44px;
          padding: 2px 2px 2px 16px;
          border: 1px solid rgba(17, 24, 39, 0.10);
          background: #ffffff;
          box-shadow: 0 2px 8px rgba(17, 24, 39, 0.08);
        }
        .cr-store-root .cr-mobile-search-btn {
          background: var(--cr-ink);
          color: #ffffff;
        }

        /* --- Franja de identidad del negocio --- */
        .cr-store-root .cr-hero-section {
          max-width: 1320px;
          margin: 16px auto 0;
          padding: 0 16px;
        }
        @media (min-width: 768px) {
          .cr-store-root .cr-hero-section {
            margin: 20px auto 0;
            padding: 0 28px;
          }
        }
        .cr-store-strip {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex-wrap: wrap;
          gap: 12px 18px;
          background: #ffffff;
          border: 1px solid var(--cr-border);
          border-radius: 18px;
          padding: 12px 16px;
        }
        .cr-store-strip__identity {
          display: flex;
          align-items: center;
          gap: 12px;
          min-width: 0;
        }
        .cr-store-strip__name {
          margin: 0;
          font-size: 16px;
          font-weight: 800;
          letter-spacing: -0.02em;
          color: var(--cr-ink);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: min(52vw, 420px);
        }
        @media (min-width: 768px) {
          .cr-store-strip__name {
            font-size: 18px;
          }
        }
        .cr-store-strip__meta {
          margin: 2px 0 0;
          font-size: 11.5px;
          color: var(--cr-muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: min(58vw, 520px);
        }
        .cr-store-strip__facts {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 8px;
        }
        .cr-fact {
          display: inline-flex;
          align-items: baseline;
          gap: 5px;
          background: var(--cr-brand-tint);
          border: 1px solid #FDE9A8;
          border-radius: var(--cr-pill);
          padding: 6px 12px;
          font-size: 11.5px;
          color: var(--cr-text);
          white-space: nowrap;
        }
        .cr-fact strong {
          font-size: 12.5px;
          font-weight: 800;
          color: var(--cr-ink);
          font-variant-numeric: tabular-nums;
        }
        .cr-strip-cta {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          border: none;
          border-radius: var(--cr-pill);
          background: var(--cr-ink);
          color: #ffffff;
          font-size: 11.5px;
          font-weight: 700;
          padding: 8px 14px;
          min-height: 32px;
          cursor: pointer;
        }
        .cr-strip-cta:hover {
          background: #000000;
        }

        /* --- Buscador de escritorio --- */
        .cr-store-root .cr-desktop-subhead-row {
          max-width: 1320px;
          margin: 14px auto 16px;
          padding: 0 28px;
          display: flex;
          align-items: center;
          gap: 12px;
        }
        .cr-store-root .cr-desktop-search-wrap {
          flex: 1;
          max-width: none;
          height: 48px;
          padding: 4px 4px 4px 20px;
          border: 1px solid var(--cr-border);
          background: #ffffff;
          box-shadow: 0 1px 2px rgba(17, 24, 39, 0.04);
        }
        .cr-store-root .cr-desktop-search-input {
          font-size: 14px;
          color: var(--cr-ink);
        }
        .cr-store-root .cr-desktop-search-input::placeholder {
          color: #9CA3AF;
        }
        .cr-store-root .cr-desktop-search-btn {
          width: 40px;
          height: 40px;
          background: var(--cr-brand);
          color: var(--cr-ink);
        }
        .cr-store-root .cr-desktop-search-btn:hover {
          background: var(--cr-brand-strong);
        }

        /* --- Barra de rubros --- */
        .cr-store-root .cr-chips-container {
          max-width: none;
          margin: 0;
          padding: 10px 16px;
          background: #ffffff;
          border-top: 1px solid var(--cr-border);
          border-bottom: 1px solid var(--cr-border);
        }
        @media (min-width: 768px) {
          .cr-store-root .cr-chips-container {
            padding: 10px 28px;
            margin-bottom: 0;
          }
        }
        .cr-store-root .cr-desktop-chips-row,
        .cr-store-root .cr-mobile-heading-switcher {
          max-width: 1320px;
          margin: 0 auto;
        }
        .cr-store-root .cr-mobile-heading-switcher {
          gap: 8px;
          margin-bottom: 10px;
        }
        .cr-store-root .cr-mobile-heading-title {
          font-size: 12px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          text-align: left;
          color: var(--cr-muted);
        }
        .cr-store-root .cr-desktop-chips-row {
          overflow-x: auto;
          scrollbar-width: none;
        }
        .cr-store-root .cr-desktop-chips-row::-webkit-scrollbar {
          display: none;
        }
        .cr-store-root .cr-chip-group {
          flex-wrap: nowrap;
        }
        .cr-store-root .cr-chip {
          background: transparent;
          border: 1px solid var(--cr-border);
          color: var(--cr-text);
          font-size: 12.5px;
          font-weight: 700;
          padding: 7px 14px;
          min-height: 34px;
        }
        .cr-store-root .cr-chip:hover {
          background: var(--cr-brand-tint);
          border-color: #FDE9A8;
          color: var(--cr-ink);
        }
        .cr-store-root .cr-chip.active-blue,
        .cr-store-root .cr-chip.active-red {
          background: var(--cr-ink);
          border-color: var(--cr-ink);
          color: #ffffff;
          box-shadow: none;
        }

        /* --- Barra de resultados + orden --- */
        .cr-results-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          flex-wrap: wrap;
          margin-bottom: 14px;
        }
        .cr-results-count {
          font-size: 12.5px;
          color: var(--cr-muted);
        }
        .cr-results-count strong {
          font-size: 15px;
          font-weight: 800;
          color: var(--cr-ink);
          font-variant-numeric: tabular-nums;
        }
        .cr-results-tools {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .cr-sort-wrap {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          border: 1px solid var(--cr-border);
          border-radius: var(--cr-pill);
          background: #ffffff;
          padding: 0 12px;
          height: 36px;
        }
        .cr-sort-wrap svg {
          color: var(--cr-muted);
        }
        .cr-sort-select {
          border: none;
          outline: none;
          background: transparent;
          font-size: 12.5px;
          font-weight: 700;
          color: var(--cr-ink);
          height: 34px;
          max-width: 190px;
          cursor: pointer;
        }
        .cr-filter-trigger {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          border: 1px solid var(--cr-ink);
          border-radius: var(--cr-pill);
          background: var(--cr-ink);
          color: #ffffff;
          font-size: 12.5px;
          font-weight: 700;
          height: 36px;
          padding: 0 14px;
          cursor: pointer;
        }
        .cr-filter-trigger__badge {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 18px;
          height: 18px;
          padding: 0 5px;
          border-radius: var(--cr-pill);
          background: var(--cr-brand);
          color: var(--cr-ink);
          font-size: 10.5px;
          font-weight: 800;
        }
        @media (min-width: 1024px) {
          .cr-filter-trigger {
            display: none;
          }
        }

        /* --- Layout catálogo: filtros + grilla --- */
        .cr-store-root .cr-catalog-wrap {
          max-width: 1320px;
          padding: 18px 16px 40px;
        }
        @media (min-width: 768px) {
          .cr-store-root .cr-catalog-wrap {
            padding: 22px 28px 50px;
          }
        }
        .cr-shop-layout {
          display: grid;
          grid-template-columns: 1fr;
          gap: 18px;
          align-items: start;
        }
        @media (min-width: 1024px) {
          .cr-shop-layout {
            grid-template-columns: 248px 1fr;
            gap: 24px;
          }
        }
        .cr-shop-layout .cr-product-grid {
          gap: 12px;
        }
        @media (min-width: 1024px) {
          .cr-shop-layout .cr-product-grid {
            grid-template-columns: repeat(3, 1fr);
            gap: 16px;
          }
        }
        @media (min-width: 1280px) {
          .cr-shop-layout .cr-product-grid {
            grid-template-columns: repeat(4, 1fr);
            gap: 16px;
          }
        }
        .cr-filters-panel {
          display: none;
        }
        @media (min-width: 1024px) {
          .cr-filters-panel {
            display: block;
            position: sticky;
            top: 86px;
          }
        }
        .cr-filters-card {
          background: #ffffff;
          border: 1px solid var(--cr-border);
          border-radius: 18px;
          padding: 16px;
        }
        .cr-filters-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 12px;
        }
        .cr-filters-title {
          font-size: 13.5px;
          font-weight: 800;
          color: var(--cr-ink);
          letter-spacing: -0.01em;
        }
        .cr-filters-clear {
          border: none;
          background: transparent;
          color: var(--cr-muted);
          font-size: 11.5px;
          font-weight: 700;
          cursor: pointer;
          text-decoration: underline;
          padding: 4px;
          min-height: 28px;
        }
        .cr-filters-clear:hover {
          color: var(--cr-ink);
        }
        .cr-filter-group {
          border-top: 1px solid var(--cr-border);
          padding: 12px 0;
        }
        .cr-filter-group:last-child {
          padding-bottom: 0;
        }
        .cr-filter-label {
          display: flex;
          align-items: center;
          justify-content: space-between;
          font-size: 10.5px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: var(--cr-ink);
          margin-bottom: 8px;
        }
        .cr-filter-option {
          display: flex;
          align-items: center;
          gap: 8px;
          min-height: 30px;
          padding: 3px 0;
          font-size: 12.5px;
          color: var(--cr-text);
          cursor: pointer;
        }
        .cr-filter-option:hover {
          color: var(--cr-ink);
        }
        .cr-filter-option input {
          width: 15px;
          height: 15px;
          accent-color: var(--cr-brand-strong);
          cursor: pointer;
          flex-shrink: 0;
        }
        .cr-filter-option span {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .cr-filter-option em {
          margin-left: auto;
          font-style: normal;
          font-size: 11px;
          color: var(--cr-muted);
          font-variant-numeric: tabular-nums;
        }
        .cr-filter-empty {
          font-size: 11.5px;
          color: var(--cr-muted);
          line-height: 1.4;
        }
        .cr-price-row {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .cr-price-input {
          flex: 1;
          min-width: 0;
          height: 36px;
          border: 1px solid var(--cr-border);
          border-radius: 10px;
          padding: 0 10px;
          font-size: 12.5px;
          color: var(--cr-ink);
          background: #ffffff;
          outline: none;
        }
        .cr-price-input:focus {
          border-color: var(--cr-brand-strong);
          box-shadow: 0 0 0 3px rgba(255, 201, 60, 0.25);
        }
        .cr-price-hint {
          margin-top: 6px;
          font-size: 10.5px;
          color: var(--cr-muted);
          font-variant-numeric: tabular-nums;
        }

        /* --- Tarjeta de producto --- */
        .cr-shop-layout .cr-product-card {
          border: 1px solid var(--cr-border);
          border-radius: 18px;
          box-shadow: none;
          background: #ffffff;
        }
        .cr-shop-layout .cr-product-card:hover {
          transform: translateY(-2px);
          border-color: #D9D9D2;
          box-shadow: 0 12px 26px rgba(17, 24, 39, 0.08);
        }
        .cr-shop-layout .cr-card-image-box {
          height: 160px;
          background: #ffffff;
          padding: 12px;
        }
        @media (min-width: 768px) {
          .cr-shop-layout .cr-card-image-box {
            height: 180px;
          }
        }
        .cr-shop-layout .cr-card-content {
          padding: 10px 12px 12px;
        }
        .cr-card-category {
          font-size: 10px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.07em;
          color: var(--cr-muted);
          margin: 0 0 4px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .cr-shop-layout .cr-card-title {
          font-size: 13px;
          font-weight: 700;
          line-height: 1.35;
          margin: 0 0 8px;
          min-height: 35px;
        }
        .cr-shop-layout .cr-card-price-row {
          margin: 0 0 10px;
          display: flex;
          flex-direction: column;
          gap: 1px;
        }
        .cr-shop-layout .cr-card-price-main {
          font-size: 18px;
          font-weight: 800;
          letter-spacing: -0.02em;
          color: var(--cr-ink);
          font-variant-numeric: tabular-nums;
        }
        .cr-shop-layout .cr-card-price-sub {
          font-size: 11px;
          color: var(--cr-muted);
          font-variant-numeric: tabular-nums;
        }
        .cr-shop-layout .cr-card-action-btn {
          width: 100%;
          height: 38px;
          border: none;
          border-radius: var(--cr-pill);
          background: var(--cr-brand);
          color: var(--cr-ink);
          font-size: 12px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.02em;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          cursor: pointer;
          padding: 0 10px;
        }
        .cr-shop-layout .cr-card-action-btn:hover {
          background: var(--cr-brand-strong);
        }
        .cr-shop-layout .cr-card-action-btn:disabled {
          background: #EDEDE8;
          color: #9CA3AF;
          cursor: not-allowed;
        }

        /* Insignias e iconos sobre la imagen */
        .cr-card-badge {
          position: absolute;
          top: 10px;
          left: 10px;
          z-index: 2;
          background: var(--cr-brand);
          color: var(--cr-ink);
          font-size: 9.5px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          padding: 4px 9px;
          border-radius: var(--cr-pill);
          line-height: 1.2;
        }
        .cr-card-badge.is-out {
          background: var(--cr-ink);
          color: #ffffff;
        }
        .cr-card-badge.is-low {
          background: #ffffff;
          color: var(--cr-ink);
          border: 1px solid var(--cr-border);
        }
        .cr-card-icons {
          position: absolute;
          top: 10px;
          right: 10px;
          z-index: 2;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .cr-card-icon {
          width: 30px;
          height: 30px;
          border-radius: 50%;
          border: 1px solid var(--cr-border);
          background: rgba(255, 255, 255, 0.96);
          color: var(--cr-ink);
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          padding: 0;
          transition: background 0.15s ease, border-color 0.15s ease;
        }
        .cr-card-icon:hover {
          background: var(--cr-brand-tint);
          border-color: #FDE9A8;
        }
        .cr-card-icon.is-active {
          color: #E11D48;
          border-color: #FBCFE8;
        }

        /* --- Ajustes móviles --- */
        @media (max-width: 767px) {
          .cr-store-root .cr-desktop-subhead-row {
            margin: 10px auto 12px;
            padding: 0 12px;
          }
          .cr-store-root .cr-desktop-search-wrap {
            height: 44px;
            padding: 3px 3px 3px 14px;
          }
          .cr-store-root .cr-desktop-search-btn {
            width: 38px;
            height: 38px;
          }
          .cr-store-root .cr-chip-group {
            gap: 6px;
          }
          .cr-store-root .cr-chip {
            font-size: 12px;
            padding: 7px 12px;
            min-height: 32px;
          }
          .cr-store-strip {
            padding: 10px 12px;
            gap: 10px;
          }
          .cr-store-strip__facts {
            gap: 6px;
          }
          .cr-fact {
            padding: 5px 10px;
            font-size: 11px;
          }
          .cr-shop-layout .cr-card-image-box {
            height: 132px;
            padding: 8px;
          }
          .cr-shop-layout .cr-card-content {
            padding: 8px 9px 10px;
          }
          .cr-shop-layout .cr-card-title {
            font-size: 12px;
            min-height: 32px;
          }
          .cr-shop-layout .cr-card-price-main {
            font-size: 15.5px;
          }
          .cr-shop-layout .cr-card-action-btn {
            height: 36px;
            font-size: 11px;
            padding: 0 6px;
          }
          .cr-card-icon {
            width: 28px;
            height: 28px;
          }
          .cr-card-badge {
            font-size: 9px;
            padding: 3px 7px;
          }
          .cr-results-bar {
            gap: 8px;
          }
          .cr-sort-select {
            max-width: 132px;
            font-size: 12px;
          }
          .cr-filters-card {
            padding: 14px;
          }
        }
        @media (max-width: 360px) {
          .cr-store-strip__name {
            max-width: 44vw;
            font-size: 14px;
          }
          .cr-shop-layout .cr-card-action-btn span {
            font-size: 10px;
          }
        }
      `}</style>

      {/* TOAST NOTIFICATION */}
      {toast && (
        <div
          className="cr-toast"
          style={{
            position: 'fixed',
            top: 20,
            right: 20,
            background: toast.type === 'info' ? '#0f172a' : '#166534',
            color: '#ffffff',
            padding: '12px 20px',
            borderRadius: 12,
            boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
            zIndex: 1200,
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: 10
          }}
        >
          <CheckCircle size={18} />
          {toast.message}
        </div>
      )}

      {/* 1. TOPBAR & IDENTIDAD CORPORATIVA */}
      <header className="cr-topbar">
        <div className="cr-topbar-inner">
          <button
            type="button"
            className="cr-icon-btn"
            style={{ display: 'flex' }}
            onClick={() => setIsMobileMenuOpen(prev => !prev)}
            aria-label="Menú de categorías"
          >
            <Menu size={22} />
          </button>

          <div
            className="cr-brand-group"
            onClick={() => {
              setSelectedCategory('ALL');
              setSearchTerm('');
            }}
          >
            <StoreBrandLogo logo={businessConfig.logo} businessName={businessConfig.businessName} size={42} />
            <div className="cr-brand-title">
              {businessConfig.businessName}
            </div>
          </div>

          <div className="cr-header-actions">
            <span className="cr-rate-chip" title="Tasa de referencia BCV">
              Bs. {bcvRate.toFixed(2)} / USD
            </span>

            <div className="cr-currency-toggle cr-currency-desktop" title="Cambiar moneda">
              <button
                type="button"
                className={`cr-currency-btn ${activeCurrency === 'USD' ? 'active' : ''}`}
                onClick={() => setActiveCurrency('USD')}
              >
                USD ($)
              </button>
              <button
                type="button"
                className={`cr-currency-btn ${activeCurrency === 'VES' ? 'active' : ''}`}
                onClick={() => setActiveCurrency('VES')}
              >
                VES (Bs.)
              </button>
            </div>

            {/* Multimoneda móvil: botón compacto que despliega las opciones */}
            <div className="cr-currency-mobile">
              <button
                type="button"
                className="cr-currency-mobile-btn"
                onClick={() => setIsCurrencyMenuOpen(prev => !prev)}
                aria-label="Cambiar moneda"
                title="Cambiar moneda"
              >
                {activeCurrency === 'USD' ? 'USD' : 'VES'}
                <ChevronDown size={11} />
              </button>
              {isCurrencyMenuOpen && (
                <>
                  <div
                    style={{ position: 'fixed', inset: 0, zIndex: 1180 }}
                    onClick={() => setIsCurrencyMenuOpen(false)}
                  />
                  <div
                    className="cr-currency-menu"
                    style={{ position: 'absolute', top: 'calc(100% + 8px)', right: 0, zIndex: 1190 }}
                  >
                    <button
                      type="button"
                      className={`${activeCurrency === 'USD' ? 'active-currency-option' : ''}`}
                      onClick={() => {
                        setActiveCurrency('USD');
                        setIsCurrencyMenuOpen(false);
                      }}
                    >
                      USD ($)
                    </button>
                    <button
                      type="button"
                      className={`${activeCurrency === 'VES' ? 'active-currency-option' : ''}`}
                      onClick={() => {
                        setActiveCurrency('VES');
                        setIsCurrencyMenuOpen(false);
                      }}
                    >
                      VES (Bs.)
                    </button>
                  </div>
                </>
              )}
            </div>

            {/* Botón directo de Seguimiento / Tracker */}
            <button
              type="button"
              onClick={() => {
                setSelectedTrackingOrder(null);
                setIsOrderTrackerOpen(true);
              }}
              className="btn-minimal-tracker cr-header-tracker"
              title="Seguimiento en tiempo real de tu pedido"
            >
              <Truck size={12} /> <span className="cr-tracker-label">Rastrear Pedido</span>
            </button>

            <div style={{ position: 'relative' }}>
              <button
                type="button"
                onClick={async () => {
                  const sessionUser = await fetchServerSession();
                  if (sessionUser || currentAuthUser || currentUserRole) {
                    setIsUserMenuOpen((prev) => !prev);
                  } else {
                    navigate('/login');
                  }
                }}
                className="cr-icon-btn cr-header-user"
                title={
                  currentUserRole === 'asociado'
                    ? `Usuario Asociado: ${associatedUserData?.name || 'Personal'} (${associatedUserData?.role || 'Admin'})`
                    : currentUserRole === 'cliente'
                      ? `Cliente: ${currentAuthUser?.user_metadata?.full_name || currentAuthUser?.email || 'Mi cuenta'}`
                      : 'Ingresar o Crear Cuenta'
                }
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: currentUserRole ? '4px 10px 4px 4px' : '6px 12px',
                  borderRadius: 24,
                  border: currentUserRole === 'asociado' ? '1.5px solid #FDF06F' : currentUserRole === 'cliente' ? '1.5px solid #a7f3d0' : '1px solid #e2e8f0',
                  background: currentUserRole === 'asociado' ? 'var(--brand-accent)' : currentUserRole === 'cliente' ? '#f0fdf4' : '#ffffff',
                  color: currentUserRole === 'asociado' ? '#111827' : currentUserRole === 'cliente' ? '#065f46' : '#334155',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
              >
                <div
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: '50%',
                    background: currentUserRole === 'asociado' ? 'var(--brand-accent)' : currentUserRole === 'cliente' ? '#15803D' : '#f1f5f9',
                    color: currentUserRole === 'asociado' ? '#111827' : currentUserRole === 'cliente' ? '#ffffff' : '#475569',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontWeight: 800,
                    fontSize: 12.5,
                    flexShrink: 0
                  }}
                >
                  {currentUserRole ? (
                    (associatedUserData?.name || currentAuthUser?.user_metadata?.full_name || currentAuthUser?.email || 'U').slice(0, 2).toUpperCase()
                  ) : (
                    <User size={16} />
                  )}
                </div>
                <span
                  className="cr-user-chip-name"
                  style={{
                    fontSize: 12.5,
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    maxWidth: 130,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis'
                  }}
                >
                  {currentUserRole === 'asociado'
                    ? (associatedUserData?.name || 'Asociado').split(' ')[0]
                    : currentUserRole === 'cliente'
                      ? (currentAuthUser?.user_metadata?.full_name || (currentAuthUser?.email ? currentAuthUser.email.split('@')[0] : 'Mi Cuenta')).split(' ')[0]
                      : 'Ingresar'}
                </span>
                {currentUserRole ? (
                  <ChevronDown size={14} className="cr-user-chip-chevron" style={{ opacity: 0.7 }} />
                ) : null}
              </button>

              {/* Menú de Usuario / Opciones de Cuenta */}
              {isUserMenuOpen && (
                <>
                  <div
                    style={{ position: 'fixed', inset: 0, zIndex: 1190, background: 'rgba(15, 23, 42, 0.4)', backdropFilter: 'blur(2px)' }}
                    onClick={() => setIsUserMenuOpen(false)}
                  />
                  <div
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 10px)',
                      right: 0,
                      width: 'min(330px, calc(100vw - 32px))',
                      background: '#ffffff',
                      borderRadius: 18,
                      border: '1px solid #e2e8f0',
                      boxShadow: '0 20px 45px rgba(0, 0, 0, 0.18)',
                      padding: 20,
                      zIndex: 1200,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 14,
                      animation: 'fadeIn 0.15s ease'
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Barra superior del menú */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 10, borderBottom: '1px solid #f1f5f9' }}>
                      <span style={{ fontSize: 12, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#111827' }}>
                        Mi Cuenta
                      </span>
                      <button
                        type="button"
                        onClick={() => setIsUserMenuOpen(false)}
                        style={{
                          background: '#f1f5f9',
                          border: 'none',
                          color: '#64748b',
                          width: 26,
                          height: 26,
                          borderRadius: '50%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          cursor: 'pointer'
                        }}
                        title="Cerrar ventana"
                      >
                        <X size={15} />
                      </button>
                    </div>

                    {/* Encabezado del usuario */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <div
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: '50%',
                          background: currentUserRole === 'asociado' ? 'var(--brand-accent)' : '#ecfdf5',
                          color: currentUserRole === 'asociado' ? '#111827' : '#047857',
                          border: `2px solid ${currentUserRole === 'asociado' ? '#FDF06F' : '#a7f3d0'}`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 800,
                          fontSize: 16,
                          flexShrink: 0
                        }}
                      >
                        {(associatedUserData?.name || currentAuthUser?.user_metadata?.full_name || currentAuthUser?.email || 'U').slice(0, 2).toUpperCase()}
                      </div>
                      <div style={{ overflow: 'hidden', flex: 1 }}>
                        <div style={{ fontSize: 14.5, fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {associatedUserData?.name || currentAuthUser?.user_metadata?.full_name || (currentAuthUser?.email ? currentAuthUser.email.split('@')[0] : 'Usuario')}
                        </div>
                        <div style={{ fontSize: 11.5, color: '#111827', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {currentAuthUser?.email || associatedUserData?.email || 'Sin correo asociado'}
                        </div>
                        <div style={{ marginTop: 4 }}>
                          {currentUserRole === 'asociado' ? (
                            <span style={{ fontSize: 10, fontWeight: 700, background: 'var(--brand-accent)', color: '#111827', padding: '2px 8px', borderRadius: 99, textTransform: 'uppercase' }}>
                              Usuario Asociado · {associatedUserData?.role || 'Admin'}
                            </span>
                          ) : (
                            <span style={{ fontSize: 10, fontWeight: 700, background: '#ecfdf5', color: '#047857', padding: '2px 8px', borderRadius: 99 }}>
                              Cliente de la Tienda
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Acciones del menú según tipo de usuario */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {currentUserRole === 'asociado' ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setIsUserMenuOpen(false);
                              const targetRole = associatedUserData?.role || 'gerente';
                              localStorage.setItem('frenyer_user_role', targetRole);
                              if (associatedUserData) {
                                localStorage.setItem('frenyer_active_user', JSON.stringify(associatedUserData));
                              }
                              navigate('/dashboard');
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '12px 14px',
                              borderRadius: 12,
                              border: '1.5px solid #FDF06F',
                              background: 'var(--brand-accent)',
                              color: '#111827',
                              fontSize: 13,
                              fontWeight: 800,
                              cursor: 'pointer',
                              textAlign: 'left',
                              boxShadow: '0 2px 8px rgba(161, 132, 0, 0.18)'
                            }}
                          >
                            <LayoutDashboard size={18} color="#111827" />
                            <span>Ir al Panel Administrativo ERP ({associatedUserData?.role || 'Admin'})</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsUserMenuOpen(false);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 14px',
                              borderRadius: 10,
                              border: '1px solid #e2e8f0',
                              background: '#f8fafc',
                              color: '#334155',
                              fontSize: 13,
                              fontWeight: 700,
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            <Store size={16} color="#475569" />
                            <span>Quedarse en la Tienda Online</span>
                          </button>
                        </>
                      ) : (
                        /* Menú de opciones de Cliente: Mis Pedidos, Mis Compras, Lista de Deseo, Mi Perfil */
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => {
                              setIsUserMenuOpen(false);
                              setCustomerPortalTab('pedidos');
                              setIsCustomerPortalOpen(true);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 14px',
                              borderRadius: 10,
                              border: '1px solid #bae6fd',
                              background: '#f0f9ff',
                              color: '#0369a1',
                              fontSize: 13,
                              fontWeight: 750,
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            <Package size={17} color="#0284c7" />
                            <span>Mis Pedidos</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsUserMenuOpen(false);
                              setCustomerPortalTab('compras');
                              setIsCustomerPortalOpen(true);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 14px',
                              borderRadius: 10,
                              border: '1px solid #e2e8f0',
                              background: '#ffffff',
                              color: '#1e293b',
                              fontSize: 13,
                              fontWeight: 700,
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            <FileText size={17} color="#0284c7" />
                            <span>Mis Compras (Facturación)</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsUserMenuOpen(false);
                              setCustomerPortalTab('deseo');
                              setIsCustomerPortalOpen(true);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 14px',
                              borderRadius: 10,
                              border: '1px solid #e2e8f0',
                              background: '#ffffff',
                              color: '#1e293b',
                              fontSize: 13,
                              fontWeight: 700,
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            <Heart size={17} color="#e11d48" />
                            <span>Lista de Deseos</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsUserMenuOpen(false);
                              setCustomerPortalTab('perfil');
                              setIsCustomerPortalOpen(true);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '10px 14px',
                              borderRadius: 10,
                              border: '1px solid #e2e8f0',
                              background: '#ffffff',
                              color: '#1e293b',
                              fontSize: 13,
                              fontWeight: 700,
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            <User size={17} color="#15803D" />
                            <span>Mi Perfil</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setIsUserMenuOpen(false);
                              setSelectedTrackingOrder(null);
                              setIsOrderTrackerOpen(true);
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '9px 14px',
                              borderRadius: 10,
                              border: '1px dashed #cbd5e1',
                              background: '#f8fafc',
                              color: '#475569',
                              fontSize: 12.5,
                              fontWeight: 650,
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            <Truck size={15} color="#0284c7" />
                            <span>Rastrear Pedido (Tracker)</span>
                          </button>
                        </div>
                      )}

                      {/* Opción para cambiar de cuenta o iniciar sesión */}
                      <button
                        type="button"
                        onClick={() => {
                          handleSignOutUser(true);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: '10px 14px',
                          borderRadius: 10,
                          border: '1px solid #e2e8f0',
                          background: '#f8fafc',
                          color: '#1e293b',
                          fontSize: 13,
                          fontWeight: 650,
                          cursor: 'pointer',
                          textAlign: 'left'
                        }}
                      >
                        <UserCheck size={16} color="#2563eb" /> Cambiar cuenta / Iniciar con otro usuario
                      </button>
                    </div>

                    <div style={{ height: 1, background: '#f1f5f9' }} />

                    {/* Botón explícito y destacado de CERRAR USUARIO */}
                    <button
                      type="button"
                      onClick={() => handleSignOutUser(false)}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        padding: '11px 16px',
                        borderRadius: 10,
                        border: '1.5px solid #fca5a5',
                        background: '#fef2f2',
                        color: '#dc2626',
                        fontSize: 13.5,
                        fontWeight: 700,
                        cursor: 'pointer',
                        boxShadow: '0 2px 8px rgba(220, 38, 38, 0.08)',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <LogOut size={16} /> Cerrar usuario
                    </button>
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              className="cr-icon-btn cr-header-cart"
              onClick={() => setIsCartOpen(true)}
              aria-label="Abrir carrito"
            >
              <ShoppingCart size={22} />
              <span className="cr-badge-count">{totalCartUnits}</span>
            </button>
          </div>
        </div>

        <div style={{ maxWidth: 1320, margin: '0 auto', padding: '0 16px 12px' }}>
          <div className="cr-desktop-search-wrap" style={{ position: 'relative', width: '100%', maxWidth: '100%' }}>
            <input
              type="text"
              className="cr-desktop-search-input"
              placeholder="Buscar productos por nombre, SKU o categoría..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              onFocus={() => setIsSearchFocused(true)}
              onBlur={() => setTimeout(() => setIsSearchFocused(false), 250)}
            />
            {searchTerm && (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                style={{ border: 'none', background: 'transparent', padding: '0 6px', color: '#94a3b8', cursor: 'pointer' }}
                title="Limpiar búsqueda"
              >
                <X size={16} />
              </button>
            )}
            <button type="button" className="cr-desktop-search-btn" aria-label="Buscar">
              <Search size={18} />
            </button>

            {/* Predictive & Intelligent Search Dropdown */}
            {isSearchFocused && searchTerm.trim().length > 0 && (
              <div
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 8px)',
                  left: 0,
                  right: 0,
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  borderRadius: 16,
                  boxShadow: '0 16px 36px rgba(0, 0, 0, 0.12)',
                  zIndex: 1300,
                  padding: 12,
                  maxHeight: 420,
                  overflowY: 'auto'
                }}
                onMouseDown={(e) => e.preventDefault()}
              >
                <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: '#64748b', padding: '4px 8px 8px', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Sugerencias Inteligentes ({predictiveSuggestions.products.length} resultados)</span>
                  <span style={{ fontSize: 10, color: '#94a3b8' }}>Predictivo</span>
                </div>

                {/* Categories & Brands matching */}
                {(predictiveSuggestions.categories.length > 0 || predictiveSuggestions.brands.length > 0) && (
                  <div style={{ padding: '8px 0', borderBottom: '1px solid #f1f5f9', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {predictiveSuggestions.categories.map(cat => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => {
                          setSelectedCategory(cat);
                          setSearchTerm('');
                          setIsSearchFocused(false);
                        }}
                        style={{
                          background: '#f8fafc',
                          border: '1px solid #e2e8f0',
                          borderRadius: 8,
                          padding: '4px 10px',
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: '#1e3a8a',
                          cursor: 'pointer'
                        }}
                      >
                        📁 {cat}
                      </button>
                    ))}
                    {predictiveSuggestions.brands.map(brand => (
                      <button
                        key={brand}
                        type="button"
                        onClick={() => {
                          setSearchTerm(brand);
                          setIsSearchFocused(false);
                        }}
                        style={{
                          background: '#f8fafc',
                          border: '1px solid #e2e8f0',
                          borderRadius: 8,
                          padding: '4px 10px',
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: '#b91c1c',
                          cursor: 'pointer'
                        }}
                      >
                        🏷️ {brand}
                      </button>
                    ))}
                  </div>
                )}

                {/* Products list */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
                  {predictiveSuggestions.products.length === 0 ? (
                    <div style={{ padding: '16px', textAlign: 'center', color: '#64748b', fontSize: 13 }}>
                      No se encontraron productos para "{searchTerm}".
                    </div>
                  ) : (
                    predictiveSuggestions.products.map(prod => {
                      const priceFormatted = activeCurrency === 'USD' ? formatUSD(prod.priceUsd) : formatVES(convertUSDtoVES(prod.priceUsd, bcvRate));
                      return (
                        <div
                          key={prod.id || prod.sku}
                          onClick={() => {
                            setQuickViewProduct(prod);
                            setIsSearchFocused(false);
                          }}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 12,
                            padding: '8px 10px',
                            borderRadius: 10,
                            cursor: 'pointer',
                            transition: 'background 0.15s ease'
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.background = '#f8fafc')}
                          onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                        >
                          <div style={{ width: 38, height: 38, borderRadius: 8, background: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, overflow: 'hidden' }}>
                            {prod.image_url ? (
                              <img
                                src={getProductThumbnailUrl(prod.image_url, 160)}
                                onError={e => handleProductImageError(e, prod.image_url)}
                                alt={prod.name}
                                width={38}
                                height={38}
                                loading="lazy"
                                decoding="async"
                                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                              />
                            ) : (
                              <Package size={18} color="#64748b" />
                            )}
                          </div>
                          <div style={{ flex: 1, overflow: 'hidden' }}>
                            <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {prod.name}
                            </div>
                            <div style={{ fontSize: 11, color: '#64748b', display: 'flex', gap: 6, alignItems: 'center' }}>
                              <span>{prod.sku}</span>
                              <span>·</span>
                              <span style={{ color: '#1e3a8a', fontWeight: 600 }}>{prod.category}</span>
                            </div>
                          </div>
                          <div style={{ fontSize: 13, fontWeight: 800, color: '#1e3a8a', whiteSpace: 'nowrap', fontFamily: 'monospace', fontVariantNumeric: 'tabular-nums' }}>
                            {priceFormatted}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </header>



      {/* 4. PASTILLAS DE FILTRO: CATEGORÍAS DINÁMICAS DEL NEGOCIO */}
      <div className="cr-chips-container">
        <div className="cr-mobile-heading-switcher">
          <h3 className="cr-mobile-heading-title" style={{ color: '#0f172a' }}>
            Catálogo de productos
          </h3>

          {/* Mobile categories scroll */}
          <div className="cr-mobile-categories-scroll">
            <button
              type="button"
              className={`cr-chip ${selectedCategory === 'ALL' ? 'active-blue' : ''}`}
              onClick={() => setSelectedCategory('ALL')}
            >
              Todas
            </button>
            {systemCategories.map(cat => (
              <button
                key={cat}
                type="button"
                className={`cr-chip ${selectedCategory === cat ? 'active-blue' : ''}`}
                onClick={() => setSelectedCategory(selectedCategory === cat ? 'ALL' : cat)}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {/* Desktop Chips (System Categories Recorded in DB) */}
        <div className="cr-desktop-chips-row">
          <div className="cr-chip-group">
            <button
              type="button"
              className={`cr-chip ${selectedCategory === 'ALL' ? 'active-blue' : ''}`}
              onClick={() => setSelectedCategory('ALL')}
            >
              Todas ({products.length})
            </button>
            {systemCategories.map(cat => (
              <button
                key={cat}
                type="button"
                className={`cr-chip ${selectedCategory === cat ? 'active-blue' : ''}`}
                onClick={() => setSelectedCategory(selectedCategory === cat ? 'ALL' : cat)}
              >
                {cat}
              </button>
            ))}
          </div>

          {activeFilterCount > 0 && (
            <button
              type="button"
              onClick={clearFilters}
              style={{
                border: 'none',
                background: 'transparent',
                color: '#6B7280',
                fontSize: 12,
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                minHeight: 28
              }}
            >
              Limpiar filtros ({activeFilterCount})
            </button>
          )}
        </div>
      </div>

      {/* 5. CATÁLOGO DE PRODUCTOS */}
      <main id="shop-product-catalog" className="cr-catalog-wrap">
        <div className="cr-results-bar">
          <div className="cr-results-count">
            <strong>{filteredProducts.length}</strong>{' '}
            {filteredProducts.length === 1 ? 'artículo' : 'artículos'}
            {selectedCategory !== 'ALL' && <span> en {selectedCategory}</span>}
          </div>

          <div className="cr-results-tools">
            <button
              type="button"
              className="cr-filter-trigger"
              onClick={() => setIsFiltersOpen(true)}
            >
              <SlidersHorizontal size={14} />
              <span>Filtros</span>
              {activeFilterCount > 0 && (
                <span className="cr-filter-trigger__badge">{activeFilterCount}</span>
              )}
            </button>

            <div className="cr-sort-wrap">
              <ArrowDownWideNarrow size={14} />
              <select
                className="cr-sort-select"
                value={sortBy}
                onChange={e => setSortBy(e.target.value as typeof sortBy)}
                aria-label="Ordenar productos"
              >
                <option value="relevance">Relevancia</option>
                <option value="price-asc">Menor precio</option>
                <option value="price-desc">Mayor precio</option>
                <option value="name">Nombre A-Z</option>
              </select>
            </div>
          </div>
        </div>

        <div className="cr-shop-layout">
          <aside className="cr-filters-panel" aria-label="Filtros de búsqueda">
            {filtersPanel}
          </aside>

          <div>
        {isLoading ? (
          <div style={{ textAlign: 'center', padding: '60px 20px', color: '#64748b' }}>
            Cargando catálogo de {businessConfig.businessName}...
          </div>
        ) : storeNotFound ? (
          <div style={{ textAlign: 'center', padding: '60px 20px', color: '#64748b', border: '1px dashed #e2e8f0', borderRadius: 16 }}>
            <Package size={44} style={{ color: '#cbd5e1', margin: '0 auto 12px' }} />
            <h3 style={{ margin: '0 0 6px', color: '#0f172a', fontSize: 16 }}>Tienda no encontrada</h3>
            <p style={{ fontSize: 13, margin: 0 }}>
              No existe ninguna tienda publicada con la dirección
              <strong> «{urlSlug}» </strong>
              verifica el enlace o vuelve a la página principal.
            </p>
            <button
              type="button"
              onClick={() => navigate('/')}
              style={{
                marginTop: 16,
                padding: '10px 22px',
                borderRadius: 999,
                background: '#111827',
                color: '#fff',
                border: 'none',
                cursor: 'pointer',
                fontWeight: 700,
                fontSize: 13
              }}
            >
              Ir a la tienda principal
            </button>
          </div>
        ) : filteredProducts.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '60px 20px', color: '#64748b', border: '1px dashed #e2e8f0', borderRadius: 16 }}>
            <Package size={44} style={{ color: '#cbd5e1', margin: '0 auto 12px' }} />
            <h3 style={{ margin: '0 0 6px', color: '#0f172a', fontSize: 16 }}>
              {products.length === 0
                ? `Aún no hay productos publicados en ${businessConfig.businessName}`
                : 'No hay productos que coincidan con tu búsqueda'}
            </h3>
            <p style={{ fontSize: 13, margin: 0 }}>
              {products.length === 0
                ? 'Agrega productos desde el módulo de Inventario para mostrarlos aquí en tiempo real.'
                : 'Prueba limpiando los filtros o seleccionando otra categoría.'}
            </p>
            {activeFilterCount > 0 && (
              <button
                type="button"
                onClick={clearFilters}
                style={{
                  marginTop: 16,
                  padding: '10px 22px',
                  borderRadius: 999,
                  background: '#111827',
                  color: '#fff',
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: 700,
                  fontSize: 13
                }}
              >
                Limpiar filtros
              </button>
            )}
          </div>
        ) : (
          <>
          <div className="cr-product-grid">
            {visibleProducts.map(product => {
              const prices = formatPrice(product.priceUsd);

              return (
                <div key={product.sku} className="cr-product-card">
                  <div
                    className="cr-card-image-box"
                    onClick={() => setQuickViewProduct(product)}
                    style={{ cursor: 'pointer' }}
                  >
                    {product.image_url ? (
                      <img
                        src={getProductThumbnailUrl(product.image_url, 320)}
                        onError={e => handleProductImageError(e, product.image_url)}
                        alt={product.name}
                        width={300}
                        height={300}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <Package size={40} style={{ color: '#cbd5e1' }} />
                    )}

                    {product.stock <= 0 ? (
                      <span className="cr-card-badge is-out">Agotado</span>
                    ) : product.isFeatured ? (
                      <span className="cr-card-badge">Destacado</span>
                    ) : product.minStock && product.stock <= product.minStock ? (
                      <span className="cr-card-badge is-low">Últimas unidades</span>
                    ) : null}

                    <div className="cr-card-icons">
                      {currentUserRole === 'cliente' && (
                        <button
                          type="button"
                          className={`cr-card-icon ${isProductInWishlist(product.sku) ? 'is-active' : ''}`}
                          onClick={async event => {
                            event.stopPropagation();
                            await toggleWishlistProduct(product);
                          }}
                          aria-label={`Guardar ${product.name} en la lista de deseo`}
                          title="Guardar en mi lista de deseo"
                        >
                          <Heart size={14} fill={isProductInWishlist(product.sku) ? '#e11d48' : 'none'} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="cr-card-icon"
                        onClick={async event => {
                          event.stopPropagation();
                          await handleShareProduct(product);
                        }}
                        aria-label={`Compartir ${product.name}`}
                        title="Compartir producto"
                      >
                        <Share2 size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="cr-card-content">
                    <p className="cr-card-category" title={product.category || 'General'}>
                      {product.category || 'General'}
                    </p>

                    <h4 className="cr-card-title" title={product.name}>
                      {product.name}
                    </h4>

                    {/* Precio bimonetario: principal según moneda activa y equivalente BCV */}
                    <div className="cr-card-price-row">
                      <div className="cr-card-price-main">{prices.main}</div>
                      <div className="cr-card-price-sub">≈ {prices.sub} (BCV)</div>
                    </div>

                    <button
                      type="button"
                      disabled={product.stock <= 0}
                      className="cr-card-action-btn"
                      onClick={() => addToCart(product)}
                    >
                      <ShoppingCart size={13} />
                      <span>{product.stock > 0 ? 'Añadir al carrito' : 'Sin stock'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {filteredProducts.length > visibleProducts.length && (
            <div className="cr-load-more-wrap">
              <span className="cr-load-more-info">
                Mostrando {visibleProducts.length} de {filteredProducts.length} productos
              </span>
              <button
                type="button"
                className="cr-load-more-btn"
                onClick={() => setVisibleProductCount(count => count + SHOP_PAGE_SIZE)}
              >
                Ver más productos
              </button>
            </div>
          )}
          </>
        )}
          </div>
        </div>
      </main>

      {/* 6. CALLOUT: SERVICIOS EXPRESOS ENTREGA LOCAL */}
      <div
        className="cr-express-delivery-card"
        onClick={() => handleOpenWhatsApp(`Hola ${businessConfig.businessName}, me interesa el servicio de entrega local para un pedido.`)}
        title="Consultar servicio de despacho local inmediato"
      >
        <div className="cr-truck-icon-wrap">
          <Truck size={24} />
        </div>
        <div>
          <div style={{ fontSize: 13, fontWeight: 800, color: '#0f172a', lineHeight: 1.2 }}>
            Servicios Expresos
          </div>
          <div style={{ fontSize: 11, color: '#64748b' }}>Entrega local</div>
        </div>
        <div
          style={{
            width: 26,
            height: 26,
            borderRadius: '50%',
            background: '#25d366',
            color: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginLeft: 4
          }}
        >
          <MessageCircle size={14} />
        </div>
      </div>

      {/* 7. FLOATING WHATSAPP BUTTON */}
      <button
        type="button"
        className="cr-whatsapp-fab"
        onClick={() => handleOpenWhatsApp()}
        aria-label="Atención al cliente por WhatsApp"
        title="Contactar por WhatsApp"
      >
        <MessageCircle size={28} />
      </button>

      {/* 8. MOBILE BOTTOM NAVIGATION BAR */}
      <nav className="cr-mobile-bottom-bar">
        <button
          type="button"
          className="cr-bottom-item active"
          onClick={() => {
            setSelectedCategory('ALL');
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }}
        >
          <Home size={20} />
          <span>Inicio</span>
        </button>

        <button
          type="button"
          className={`cr-bottom-item ${isUserMenuOpen ? 'active' : ''}`}
          onClick={async () => {
            const sessionUser = await fetchServerSession();
            if (sessionUser || currentAuthUser || currentUserRole) {
              setIsUserMenuOpen(true);
            } else {
              setIsAuthRegisterMode(false);
              setIsAuthRecoveryMode(false);
              setAuthRecoverySent('');
              setAuthError('');
              setIsTrackerOpen(true);
            }
          }}
        >
          <User size={20} />
          <span>{currentUserRole ? 'Usuario' : 'Ingresar'}</span>
          {currentUserRole && (
            <span
              className="cr-bottom-badge"
              style={{
                background: currentUserRole === 'asociado' ? 'var(--brand-accent)' : '#15803D',
                width: 8,
                height: 8,
                minWidth: 8,
                padding: 0
              }}
            />
          )}
        </button>

        <button
          type="button"
          className="cr-bottom-item cr-bottom-tracker"
          onClick={() => {
            setSelectedTrackingOrder(null);
            setIsOrderTrackerOpen(true);
          }}
        >
          <Truck size={20} />
          <span>Rastrear</span>
        </button>

        <button
          type="button"
          className="cr-bottom-item cr-bottom-chat"
          onClick={() => handleOpenWhatsApp()}
        >
          <MessageCircle size={20} />
          <span>Chat</span>
        </button>

        <button
          type="button"
          className="cr-bottom-item"
          onClick={() => setIsCartOpen(true)}
        >
          <ShoppingCart size={20} />
          <span>Carrito</span>
          {totalCartUnits > 0 && <span className="cr-bottom-badge">{totalCartUnits}</span>}
        </button>
      </nav>

      {/* 9. HOJA DE FILTROS EN MÓVIL */}
      <MobileFilterSheet
        open={isFiltersOpen}
        onClose={() => setIsFiltersOpen(false)}
        onApply={() => setIsFiltersOpen(false)}
      >
        {filtersPanel}
      </MobileFilterSheet>

      {/* 10. MOBILE DRAWER MENU */}
      {isMobileMenuOpen && (
        <>
          <div className="cr-drawer-backdrop" onClick={() => setIsMobileMenuOpen(false)} />
          <div
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              bottom: 0,
              width: 'min(300px, 80vw)',
              background: '#ffffff',
              zIndex: 1050,
              boxShadow: '4px 0 24px rgba(0,0,0,0.15)',
              display: 'flex',
              flexDirection: 'column',
              padding: 20
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
              <div className="cr-brand-group">
                <StoreBrandLogo logo={businessConfig.logo} businessName={businessConfig.businessName} size={36} />
                <div style={{ fontSize: 15, fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 180 }}>
                  {businessConfig.businessName}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsMobileMenuOpen(false)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', minWidth: 32, minHeight: 32 }}
                aria-label="Cerrar menú"
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}>
              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: '#94a3b8', margin: '8px 0 4px' }}>
                Catálogo
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory('ALL');
                  setIsMobileMenuOpen(false);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '10px 14px',
                  borderRadius: 10,
                  border: 'none',
                  background: selectedCategory === 'ALL' ? '#f1f5f9' : 'transparent',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                <Layers size={16} />
                <span>Todo el Catálogo</span>
              </button>

              <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', color: '#94a3b8', margin: '18px 0 4px' }}>
                Categorías
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 180, overflowY: 'auto' }}>
                {systemCategories.map(cat => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setSelectedCategory(cat);
                      setIsMobileMenuOpen(false);
                    }}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 6,
                      border: 'none',
                      background: selectedCategory === cat ? '#f1f5f9' : 'transparent',
                      textAlign: 'left',
                      fontSize: 12.5,
                      color: selectedCategory === cat ? '#1e3a8a' : '#475569',
                      fontWeight: selectedCategory === cat ? 700 : 500,
                      cursor: 'pointer'
                    }}
                  >
                    {cat}
                  </button>
                ))}
              </div>

            </div>
          </div>
        </>
      )}

      {/* 10. CART DRAWER */}
      {isCartOpen && (
        <>
          <div className="cr-drawer-backdrop" onClick={() => setIsCartOpen(false)} />
          <div className="cr-cart-drawer">
            <div
              style={{
                padding: '18px 20px',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between'
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShoppingCart size={20} style={{ color: '#0f172a' }} />
                <h3 style={{ margin: 0, fontSize: 16 }}>Carrito · {businessConfig.businessName}</h3>
                <span
                  style={{
                    background: '#eff6ff',
                    color: '#1e3a8a',
                    padding: '2px 8px',
                    borderRadius: 9999,
                    fontSize: 11,
                    fontWeight: 700
                  }}
                >
                  {totalCartUnits} ítems
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsCartOpen(false)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}
              >
                <X size={20} />
              </button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              {cart.length === 0 ? (
                <div style={{ padding: '60px 20px', textAlign: 'center', color: '#94a3b8' }}>
                  <ShoppingCart size={40} style={{ color: '#cbd5e1', margin: '0 auto 12px' }} />
                  <div style={{ fontWeight: 700, color: '#0f172a', marginBottom: 4 }}>Tu carrito está vacío</div>
                  <div style={{ fontSize: 12 }}>Agrega artículos del catálogo para comenzar.</div>
                </div>
              ) : (
                cart.map(item => {
                  const itemTotalUSD = item.product.priceUsd * item.quantity;
                  const itemPriceFormatted = formatPrice(itemTotalUSD);

                  return (
                    <div
                      key={item.product.sku}
                      style={{
                        display: 'flex',
                        gap: 12,
                        padding: 12,
                        border: '1px solid #e2e8f0',
                        borderRadius: 12,
                        background: '#ffffff'
                      }}
                    >
                      <div
                        style={{
                          width: 54,
                          height: 54,
                          borderRadius: 8,
                          background: '#f8fafc',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                          overflow: 'hidden'
                        }}
                      >
                        {item.product.image_url ? (
                          <img
                            src={getProductThumbnailUrl(item.product.image_url, 160)}
                            onError={e => handleProductImageError(e, item.product.image_url)}
                            alt={item.product.name}
                            width={54}
                            height={54}
                            loading="lazy"
                            decoding="async"
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                          />
                        ) : (
                          <Package size={22} style={{ color: '#cbd5e1' }} />
                        )}
                      </div>

                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 700,
                            color: '#0f172a',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          {item.product.name}
                        </div>
                        <div style={{ fontSize: 11, color: '#64748b', marginBottom: 6 }}>
                          SKU: {item.product.sku}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <button
                              type="button"
                              onClick={() => updateCartQuantity(item.product.sku, -1)}
                              aria-label="Disminuir cantidad"
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 6,
                                border: '1px solid #cbd5e1',
                                background: '#f8fafc',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer'
                              }}
                            >
                              <Minus size={12} />
                            </button>
                            <span style={{ fontSize: 13, fontWeight: 700, minWidth: 20, textAlign: 'center' }}>
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateCartQuantity(item.product.sku, 1)}
                              aria-label="Aumentar cantidad"
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 6,
                                border: '1px solid #cbd5e1',
                                background: '#f8fafc',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                cursor: 'pointer'
                              }}
                            >
                              <Plus size={12} />
                            </button>
                          </div>

                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontSize: 13, fontWeight: 800 }}>{itemPriceFormatted.main}</div>
                            <div style={{ fontSize: 10, color: '#64748b' }}>{itemPriceFormatted.sub}</div>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => removeFromCart(item.product.sku)}
                        style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer', padding: 4 }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {cart.length > 0 && (
              <div style={{ padding: 20, borderTop: '1px solid #e2e8f0', background: '#f8fafc' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, fontSize: 13 }}>
                  <span style={{ color: '#64748b' }}>Total USD:</span>
                  <b>{formatUSD(totalCartUSD)}</b>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16, fontSize: 15 }}>
                  <span style={{ fontWeight: 700 }}>Total en Bolívares (BCV):</span>
                  <b style={{ color: '#1e3a8a' }}>{formatVES(totalCartVES)}</b>
                </div>

                <div style={{ display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    onClick={clearCart}
                    style={{
                      flex: 1,
                      border: '1px solid #cbd5e1',
                      background: '#fff',
                      borderRadius: 10,
                      padding: 10,
                      fontWeight: 600,
                      cursor: 'pointer'
                    }}
                  >
                    Vaciar
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      // La compra es publica: no se exige cuenta para comprar.
                      setIsCartOpen(false);
                      setCheckoutStep(1);
                      // Con sesion iniciada, el pedido se vincula a la cuenta del cliente.
                      if (currentUserRole === 'cliente' && currentAuthUser?.email) {
                        setCustomerEmail(currentAuthUser.email);
                      }
                      setIsCheckoutOpen(true);
                    }}
                    style={{
                      flex: 2,
                      border: 'none',
                      background: '#1e3a8a',
                      color: '#fff',
                      borderRadius: 10,
                      padding: 10,
                      fontWeight: 700,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      cursor: 'pointer'
                    }}
                  >
                    <span>Procesar Compra</span>
                    <ArrowRight size={16} />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* 11. CHECKOUT MODAL */}
      {isCheckoutOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            backdropFilter: 'blur(4px)',
            zIndex: 1100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
        >
          <div
            style={{
              width: 'min(600px, 100%)',
              maxHeight: '90vh',
              background: '#ffffff',
              borderRadius: 20,
              boxShadow: '0 20px 60px rgba(0,0,0,0.25)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            <div
              style={{
                padding: '18px 24px',
                borderBottom: '1px solid #e2e8f0',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between'
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontSize: 18 }}>Confirmación de Pedido</h3>
                <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
                  {businessConfig.businessName} · Pasarela Bimonetaria USD / VES
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsCheckoutOpen(false)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}
              >
                <X size={20} />
              </button>
            </div>

            {checkoutStep < 4 && (
              <div style={{ display: 'flex', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
                {[
                  { step: 1, label: '1. Cliente' },
                  { step: 2, label: '2. Entrega' },
                  { step: 3, label: '3. Pago' }
                ].map(s => (
                  <div
                    key={s.step}
                    style={{
                      flex: 1,
                      textAlign: 'center',
                      padding: '10px 4px',
                      fontSize: 12,
                      fontWeight: 700,
                      color: checkoutStep === s.step ? '#1e3a8a' : '#94a3b8',
                      borderBottom: checkoutStep === s.step ? '2px solid #1e3a8a' : 'none',
                      background: checkoutStep === s.step ? '#ffffff' : 'transparent'
                    }}
                  >
                    {s.label}
                  </div>
                ))}
              </div>
            )}

            <div style={{ padding: 24, overflowY: 'auto', flex: 1 }}>
              {checkoutStep === 1 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700 }}>Nombre y Apellido *</label>
                    <input
                      type="text"
                      className="input"
                      placeholder="Ej. Juan Pérez"
                      value={customerName}
                      onChange={e => setCustomerName(e.target.value)}
                      required
                    />
                  </div>

                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700 }}>Teléfono móvil (WhatsApp) *</label>
                    <input
                      type="text"
                      className="input"
                      placeholder="Ej. 0412-1234567"
                      value={customerPhone}
                      onChange={e => setCustomerPhone(e.target.value)}
                      required
                    />
                  </div>

                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700 }}>Cédula o RIF</label>
                    <input
                      type="text"
                      className="input"
                      placeholder="Ej. V-18234567"
                      value={customerDoc}
                      onChange={e => setCustomerDoc(e.target.value)}
                      onBlur={handleCedulaBlur}
                    />
                    {cedulaHint && (
                      <p style={{ margin: '4px 0 0', fontSize: 11.5, fontWeight: 600, color: cedulaHint.tone === 'ok' ? '#15803D' : '#DC2626' }}>
                        {cedulaHint.text}
                      </p>
                    )}
                  </div>

                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700 }}>Correo electrónico</label>
                    <input
                      type="email"
                      className="input"
                      placeholder="Ej. cliente@correo.com"
                      value={customerEmail}
                      onChange={e => setCustomerEmail(e.target.value)}
                      readOnly={currentUserRole === 'cliente'}
                      title={
                        currentUserRole === 'cliente'
                          ? 'Tu correo de cuenta se usa para vincular el pedido a tu portal'
                          : 'Opcional: te permite seguir tu pedido por correo'
                      }
                    />
                  </div>
                </div>
              )}

              {checkoutStep === 2 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div
                      onClick={() => setDeliveryMethod('RETIRO')}
                      style={{
                        padding: 16,
                        border: deliveryMethod === 'RETIRO' ? '2px solid #1e3a8a' : '1px solid #e2e8f0',
                        background: deliveryMethod === 'RETIRO' ? '#eff6ff' : '#ffffff',
                        borderRadius: 12,
                        cursor: 'pointer'
                      }}
                    >
                      <b style={{ fontSize: 13 }}>Retiro en Tienda</b>
                      <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>
                        Retira en sede central sin costo.
                      </div>
                    </div>

                    {deliveryDomicilioEnabled && (
                      <div
                        onClick={() => setDeliveryMethod('DOMICILIO')}
                        style={{
                          padding: 16,
                          border: deliveryMethod === 'DOMICILIO' ? '2px solid #1e3a8a' : '1px solid #e2e8f0',
                          background: deliveryMethod === 'DOMICILIO' ? '#eff6ff' : '#ffffff',
                          borderRadius: 12,
                          cursor: 'pointer'
                        }}
                      >
                        <b style={{ fontSize: 13 }}>Entrega a Domicilio</b>
                        <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>
                          Despacho local express a tu puerta.
                        </div>
                      </div>
                    )}
                  </div>

                  {deliveryMethod === 'DOMICILIO' && (
                    <div className="field">
                      <label style={{ fontSize: 12, fontWeight: 700 }}>Dirección exacta de entrega *</label>
                      <textarea
                        className="input"
                        style={{ height: 70, padding: 10 }}
                        placeholder="Calle, edificio/casa, punto de referencia..."
                        value={deliveryAddress}
                        onChange={e => setDeliveryAddress(e.target.value)}
                        required
                      />
                    </div>
                  )}
                </div>
              )}

              {checkoutStep === 3 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700 }}>Método de Pago</label>
                    <select
                      className="input"
                      value={paymentMethod}
                      onChange={e => setPaymentMethod(e.target.value as PaymentMethod)}
                    >
                      <option value="PAGO_MOVIL">Pago Móvil (Bolívares)</option>
                      <option value="TRANSFERENCIA">Transferencia Bancaria Nacional (VES)</option>
                      <option value="EFECTIVO_USD">Efectivo USD (Contra Entrega / Retiro)</option>
                      <option value="ZELLE">Zelle (USD)</option>
                    </select>
                  </div>

                  <div
                    style={{
                      background: '#f8fafc',
                      padding: 14,
                      borderRadius: 12,
                      border: '1px solid #e2e8f0',
                      fontSize: 12.5,
                      lineHeight: 1.6
                    }}
                  >
                    <b>Datos para el pago:</b><br />
                    Monto total: <b style={{ color: '#1e3a8a' }}>{formatVES(totalCartVES)} / {formatUSD(totalCartUSD)}</b><br />
                    Tasa BCV del día: <b>Bs. {bcvRate.toFixed(2)}</b>
                  </div>

                  <div className="field">
                    <label style={{ fontSize: 12, fontWeight: 700 }}>Número de Referencia (opcional)</label>
                    <input
                      type="text"
                      className="input"
                      placeholder="Ej. 123456"
                      value={paymentReference}
                      onChange={e => setPaymentReference(e.target.value)}
                    />
                  </div>
                </div>
              )}

              {checkoutStep === 4 && completedOrder && (
                <div style={{ textAlign: 'center', padding: '16px 0' }}>
                  <div
                    style={{
                      width: 60,
                      height: 60,
                      borderRadius: '50%',
                      background: '#eff6ff',
                      color: '#1e3a8a',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      margin: '0 auto 16px'
                    }}
                  >
                    <CheckCircle size={36} />
                  </div>
                  <h3 style={{ margin: '0 0 6px', fontSize: 20 }}>¡Pedido Recibido con Éxito!</h3>
                  <p style={{ fontSize: 13, color: '#64748b', marginBottom: 20 }}>
                    Tu orden número <b>{completedOrder.order_number}</b> ha sido registrada en <b>{businessConfig.businessName}</b>.
                  </p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <button
                      type="button"
                      onClick={() => {
                        const ord = completedOrder;
                        setIsCheckoutOpen(false);
                        setCompletedOrder(null);
                        setSelectedTrackingOrder(ord);
                        setIsOrderTrackerOpen(true);
                      }}
                      style={{
                        width: '100%',
                        height: 'auto',
                        padding: '12px',
                        borderRadius: 12,
                        background: '#0284c7',
                        color: '#fff',
                        border: 'none',
                        fontWeight: 800,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 8,
                        fontSize: 14
                      }}
                    >
                      <Truck size={18} /> Rastrear este Pedido en Tiempo Real
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCheckoutOpen(false);
                        setCompletedOrder(null);
                      }}
                      style={{
                        width: '100%',
                        padding: '11px',
                        borderRadius: 12,
                        background: '#f1f5f9',
                        color: '#334155',
                        border: '1px solid #cbd5e1',
                        fontWeight: 700,
                        cursor: 'pointer',
                        fontSize: 13
                      }}
                    >
                      Seguir comprando en la tienda
                    </button>
                  </div>
                </div>
              )}
            </div>

            {checkoutStep < 4 && (
              <div
                style={{
                  padding: '16px 24px',
                  borderTop: '1px solid #e2e8f0',
                  background: '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between'
                }}
              >
                {checkoutStep > 1 ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setCheckoutStep(prev => (prev - 1) as any)}
                  >
                    Atrás
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => setIsCheckoutOpen(false)}
                  >
                    Cancelar
                  </button>
                )}

                {checkoutStep < 3 ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (checkoutStep === 1 && (!customerName.trim() || !customerPhone.trim())) {
                        showToast('Nombre y teléfono son obligatorios.', 'info');
                        return;
                      }
                      if (checkoutStep === 2 && deliveryMethod === 'DOMICILIO' && !deliveryAddress.trim()) {
                        showToast('Ingrese la dirección de entrega.', 'info');
                        return;
                      }
                      setCheckoutStep(prev => (prev + 1) as any);
                    }}
                    style={{
                      padding: '8px 20px',
                      borderRadius: 10,
                      background: '#1e3a8a',
                      color: '#ffffff',
                      border: 'none',
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    Siguiente
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isSubmittingOrder}
                    onClick={handleConfirmOrder}
                    style={{
                      padding: '8px 20px',
                      borderRadius: 10,
                      background: '#1e3a8a',
                      color: '#ffffff',
                      border: 'none',
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    {isSubmittingOrder ? 'Procesando...' : 'Confirmar Pedido'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 12. QUICK VIEW MODAL */}
      {quickViewProduct && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.6)',
            backdropFilter: 'blur(4px)',
            zIndex: 1100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          onClick={() => setQuickViewProduct(null)}
        >
          <div
            style={{
              width: 'min(500px, 100%)',
              background: '#ffffff',
              borderRadius: 20,
              padding: 24,
              boxShadow: '0 20px 50px rgba(0,0,0,0.2)',
              position: 'relative'
            }}
            onClick={e => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setQuickViewProduct(null)}
              style={{
                position: 'absolute',
                top: 16,
                right: 16,
                border: 'none',
                background: 'transparent',
                cursor: 'pointer',
                color: '#94a3b8'
              }}
            >
              <X size={20} />
            </button>

            <div style={{ display: 'flex', gap: 16, marginBottom: 16 }}>
              <div
                style={{
                  width: 110,
                  height: 110,
                  borderRadius: 12,
                  background: '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}
              >
                {quickViewProduct.image_url ? (
                  <img
                    src={getProductThumbnailUrl(quickViewProduct.image_url, 320)}
                    onError={e => handleProductImageError(e, quickViewProduct.image_url)}
                    alt={quickViewProduct.name}
                    width={110}
                    height={110}
                    loading="lazy"
                    decoding="async"
                    style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                  />
                ) : (
                  <Package size={40} style={{ color: '#cbd5e1' }} />
                )}
              </div>

              <div>
                <span
                  style={{
                    background: quickViewProduct.stock > 0 ? '#eff6ff' : '#fef2f2',
                    color: quickViewProduct.stock > 0 ? '#1e3a8a' : '#dc2626',
                    fontSize: 11,
                    fontWeight: 700,
                    padding: '2px 8px',
                    borderRadius: 9999
                  }}
                >
                  {quickViewProduct.stock > 0 ? `${quickViewProduct.stock} disponibles` : 'Sin stock'}
                </span>
                <h3 style={{ margin: '6px 0 4px', fontSize: 16 }}>{quickViewProduct.name}</h3>
                <div style={{ fontSize: 12, color: '#64748b' }}>
                  Código: <b>{quickViewProduct.sku}</b> · Marca: <b>{quickViewProduct.brand || businessConfig.businessName}</b>
                </div>
              </div>
            </div>

            <p style={{ fontSize: 13, color: '#475569', lineHeight: 1.5, marginBottom: 16 }}>
              {quickViewProduct.description}
            </p>

            <div
              style={{
                background: '#f8fafc',
                padding: 14,
                borderRadius: 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 16
              }}
            >
              <div>
                <div style={{ fontSize: 11, color: '#64748b' }}>Precio</div>
                <div style={{ fontSize: 20, fontWeight: 800 }}>
                  {formatPrice(quickViewProduct.priceUsd).main}
                </div>
              </div>
              <div style={{ fontSize: 12, color: '#64748b' }}>
                ≈ {formatPrice(quickViewProduct.priceUsd).sub} (BCV)
              </div>
            </div>

            <Button
              type="button"
              disabled={quickViewProduct.stock <= 0}
              variant="primary"
              onClick={() => {
                addToCart(quickViewProduct);
                setQuickViewProduct(null);
              }}
              style={{
                width: '100%',
                padding: '12px',
                borderRadius: 'var(--button-radius)',
                background: '#1e3a8a',
                color: '#fff',
                border: 'none',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              {quickViewProduct.stock > 0 ? 'Agregar al Carrito' : 'Producto Sin Stock'}
            </Button>
          </div>
        </div>
      )}

      {/* 12.B PORTAL DE CLIENTE (PEDIDOS, COMPRAS, LISTA DE DESEO Y PERFIL) */}
      <CustomerPortal
        isOpen={isCustomerPortalOpen}
        initialTab={customerPortalTab}
        email={currentAuthUser?.email || ''}
        displayName={
          currentAuthUser?.user_metadata?.full_name ||
          associatedUserData?.name ||
          currentAuthUser?.email ||
          ''
        }
        onClose={() => setIsCustomerPortalOpen(false)}
        onSignOut={() => {
          setIsCustomerPortalOpen(false);
          handleSignOutUser(false);
        }}
        onAddToCartFromWishlist={sku => {
          const product = products.find(item => item.sku === sku);
          if (product) {
            addToCart(product);
            setIsCustomerPortalOpen(false);
            setIsCartOpen(true);
          }
        }}
        onOpenTracker={orderData => {
          setSelectedTrackingOrder(orderData);
          setIsOrderTrackerOpen(true);
        }}
      />

      {/* 12.C TRACKER MODAL (SEGUIMIENTO DE PEDIDO EN TIEMPO REAL) */}
      <OrderTrackerModal
        isOpen={isOrderTrackerOpen}
        orderIdOrNumber={
          typeof selectedTrackingOrder === 'string'
            ? selectedTrackingOrder
            : selectedTrackingOrder?.order_number || selectedTrackingOrder?.id || ''
        }
        initialOrder={typeof selectedTrackingOrder === 'object' ? selectedTrackingOrder : null}
        businessProfile={businessConfig}
        organizationId={businessConfig.organizationId}
        onClose={() => {
          setIsOrderTrackerOpen(false);
          setSelectedTrackingOrder(null);
        }}
      />

      {/* 13. AUTH MODAL ("CREAR CUENTA") */}
      {isTrackerOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            zIndex: 1100,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16
          }}
          /* Do NOT close on backdrop click to prevent losing entered data */
        >
          <div
            style={{
              position: 'relative',
              width: 'min(440px, 100%)',
              maxHeight: '92vh',
              overflowY: 'auto',
              background: '#ffffff',
              borderRadius: 20,
              padding: '28px 24px',
              boxShadow: '0 25px 60px rgba(0,0,0,0.2)',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Botón de cierre explícito (X) */}
            <button
              type="button"
              onClick={() => {
                setIsTrackerOpen(false);
                setAuthError('');
              }}
              style={{
                position: 'absolute',
                top: 16,
                right: 16,
                background: '#f1f5f9',
                border: 'none',
                color: '#64748b',
                width: 32,
                height: 32,
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                transition: 'all 0.15s ease'
              }}
              title="Cerrar ventana"
              aria-label="Cerrar modal"
            >
              <X size={18} />
            </button>

            <h2 style={{ margin: '0 0 6px', fontSize: 24, fontWeight: 800, color: '#172033', paddingRight: 36 }}>
              {isAuthRecoveryMode ? 'Recuperar acceso' : isAuthRegisterMode ? 'Crear cuenta' : 'Iniciar sesión'}
            </h2>
            <p style={{ margin: '0 0 16px', fontSize: 13, color: '#64748b', lineHeight: 1.4 }}>
              {isAuthRecoveryMode
                ? 'Escribe el correo de tu cuenta y te enviaremos un enlace para restablecer la clave.'
                : isAuthRegisterMode
                  ? 'Completa los datos de tu empresa o personales para registrarte.'
                  : 'Ingresa a tu cuenta para continuar con tus pedidos y compras.'}
            </p>

            {/* Aviso y botón si hay sesión activa para cerrar el usuario de inmediato */}
            {(currentAuthUser || currentUserRole) && (
              <div
                style={{
                  background: '#f8fafc',
                  border: '1.5px solid #e2e8f0',
                  borderRadius: 14,
                  padding: '12px 14px',
                  marginBottom: 16,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 11, color: '#64748b', fontWeight: 600 }}>Sesión actualmente abierta:</div>
                  <div style={{ fontSize: 13, fontWeight: 750, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {associatedUserData?.name || currentAuthUser?.user_metadata?.full_name || (currentAuthUser?.email ? currentAuthUser.email.split('@')[0] : 'Usuario')}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleSignOutUser(true)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '7px 12px',
                    borderRadius: 8,
                    background: '#fef2f2',
                    border: '1px solid #fca5a5',
                    color: '#dc2626',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap'
                  }}
                  title="Cerrar esta sesión para ingresar con otra cuenta"
                >
                  <LogOut size={14} /> Cerrar usuario
                </button>
              </div>
            )}
            
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setAuthError('');
                setAuthIsLoading(true);

                try {
                  if (isAuthRecoveryMode) {
                    if (!authEmail.trim()) {
                      throw new Error('Ingresa el correo de tu cuenta.');
                    }
                    const recoveryMessage = await requestPasswordRecovery(authEmail);
                    setAuthRecoverySent(recoveryMessage);
                    return;
                  }
                  if (isAuthRegisterMode) {
                    if (!authEmail.trim() || !authPassword) {
                      throw new Error('Por favor completa todos los campos requeridos.');
                    }
                    if (authPassword.length < 6) {
                      throw new Error('La contraseña debe tener al menos 6 caracteres.');
                    }
                    if (authPassword !== authConfirmPassword) {
                      throw new Error('Las contraseñas no coinciden.');
                    }

                    // El registro lo resuelve el servidor: el navegador no maneja claves.
                    const registerRes = await fetch(
                      '/api/auth/register',
                      withSessionInit({
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          email: authEmail.trim(),
                          password: authPassword,
                          fullName: authFullName.trim(),
                          companyName: authCompany.trim(),
                          // Registro público de la tienda: siempre cuenta de comprador.
                          role: 'cliente'
                        })
                      })
                    );
                    const registerJson = await registerRes.json().catch(() => null);

                    if (!registerRes.ok || !registerJson?.success) {
                      throw new Error(registerJson?.error || 'No se pudo crear la cuenta.');
                    }
                    if (registerJson?.data?.sessionId) {
                      setSessionHandle(registerJson.data.sessionId);
                    }

                    setAuthFullName('');
                    setAuthCompany('');
                    setAuthPassword('');
                    setAuthConfirmPassword('');

                    if (registerJson.requiresEmailConfirmation) {
                      showToast('¡Cuenta creada exitosamente! Revisa tu correo para confirmar tu cuenta.');
                      setIsAuthRegisterMode(false);
                    } else {
                      const sessionUser = await fetchServerSession();
                      if (sessionUser) {
                        await handleVerifyUserRoleAndConfigure(sessionUser, true);
                      }
                    }
                  } else {
                    if (!authEmail.trim() || !authPassword) {
                      throw new Error('Por favor ingresa tu correo y contraseña.');
                    }
                    const loginRes = await fetch(
                      '/api/auth/login',
                      withSessionInit({
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ email: authEmail.trim(), password: authPassword })
                      })
                    );
                    const loginJson = await loginRes.json().catch(() => null);

                    if (!loginRes.ok || !loginJson?.success) {
                      throw new Error(loginJson?.error || 'Credenciales inválidas');
                    }
                    if (loginJson?.data?.sessionId) {
                      setSessionHandle(loginJson.data.sessionId);
                    }

                    const sessionUser = await fetchServerSession();
                    if (sessionUser) {
                      await handleVerifyUserRoleAndConfigure(sessionUser, true);
                    }
                  }
                } catch (err: any) {
                  const msg = err?.message || '';
                  if (
                    msg.includes('Invalid login credentials') ||
                    msg.includes('credentials') ||
                    msg.includes('not found') ||
                    msg.includes('Invalid')
                  ) {
                    setAuthError('Usuario no registrado o credenciales inválidas');
                  } else {
                    setAuthError(msg || 'Error al procesar la solicitud.');
                  }
                } finally {
                  setAuthIsLoading(false);
                }
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
            >
              {authError && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    color: '#991b1b',
                    fontSize: 12.5,
                    lineHeight: 1.4
                  }}
                >
                  {authError}
                </div>
              )}

              {isAuthRegisterMode && (
                <>
                  <div className="field">
                    <label style={{ fontSize: 12.5, fontWeight: 700, color: '#172033' }}>Nombre completo *</label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', marginTop: 4 }}>
                      <User size={18} style={{ position: 'absolute', left: 12, color: '#94a3b8' }} />
                      <input
                        type="text"
                        className="input"
                        placeholder="Tu nombre completo"
                        value={authFullName}
                        onChange={(e) => setAuthFullName(e.target.value)}
                        style={{ paddingLeft: 40 }}
                        required
                      />
                    </div>
                  </div>

                  <div className="field">
                    <label style={{ fontSize: 12.5, fontWeight: 700, color: '#172033' }}>Nombre de la empresa</label>
                    <div style={{ position: 'relative', display: 'flex', alignItems: 'center', marginTop: 4 }}>
                      <Building size={18} style={{ position: 'absolute', left: 12, color: '#94a3b8' }} />
                      <input
                        type="text"
                        className="input"
                        placeholder="Nombre de tu negocio o empresa"
                        value={authCompany}
                        onChange={(e) => setAuthCompany(e.target.value)}
                        style={{ paddingLeft: 40 }}
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="field">
                <label style={{ fontSize: 12.5, fontWeight: 700, color: '#172033' }}>Correo electrónico *</label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center', marginTop: 4 }}>
                  <Mail size={18} style={{ position: 'absolute', left: 12, color: '#94a3b8' }} />
                  <input
                    type="email"
                    className="input"
                    placeholder="correo@ejemplo.com"
                    value={authEmail}
                    onChange={(e) => setAuthEmail(e.target.value)}
                    style={{ paddingLeft: 40 }}
                    required
                  />
                </div>
              </div>

              {!isAuthRecoveryMode && (
                <div className="field">
                  <label style={{ fontSize: 12.5, fontWeight: 700, color: '#172033' }}>Contraseña *</label>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center', marginTop: 4 }}>
                    <LockKeyhole size={18} style={{ position: 'absolute', left: 12, color: '#94a3b8' }} />
                    <input
                      type={authShowPassword ? 'text' : 'password'}
                      className="input"
                      placeholder="Mínimo 6 caracteres"
                      value={authPassword}
                      onChange={(e) => setAuthPassword(e.target.value)}
                      style={{ paddingLeft: 40, paddingRight: 40 }}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setAuthShowPassword(!authShowPassword)}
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
                      title={authShowPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                      aria-label={authShowPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                    >
                      {authShowPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                  {!isAuthRegisterMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsAuthRecoveryMode(true);
                        setAuthRecoverySent('');
                        setAuthError('');
                      }}
                      style={{
                        alignSelf: 'flex-end',
                        minHeight: 28,
                        marginTop: 4,
                        padding: '2px 0',
                        background: 'transparent',
                        border: 'none',
                        color: '#64748b',
                        fontSize: 12.5,
                        fontWeight: 700,
                        textDecoration: 'underline',
                        cursor: 'pointer'
                      }}
                    >
                      ¿Olvidaste tu contraseña?
                    </button>
                  )}
                </div>
              )}

              {authRecoverySent && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    color: '#166534',
                    fontSize: 12.5,
                    lineHeight: 1.4
                  }}
                >
                  {authRecoverySent}
                </div>
              )}

              {isAuthRegisterMode && (
                <div className="field">
                  <label style={{ fontSize: 12.5, fontWeight: 700, color: '#172033' }}>Confirmar contraseña *</label>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center', marginTop: 4 }}>
                    <LockKeyhole size={18} style={{ position: 'absolute', left: 12, color: '#94a3b8' }} />
                    <input
                      type={authShowConfirmPassword ? 'text' : 'password'}
                      className="input"
                      placeholder="Repite tu contraseña"
                      value={authConfirmPassword}
                      onChange={(e) => setAuthConfirmPassword(e.target.value)}
                      style={{ paddingLeft: 40, paddingRight: 40 }}
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setAuthShowConfirmPassword(!authShowConfirmPassword)}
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
                      title={authShowConfirmPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                      aria-label={authShowConfirmPassword ? 'Ocultar contraseña' : 'Ver contraseña'}
                    >
                      {authShowConfirmPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={authIsLoading}
                style={{
                  width: '100%',
                  padding: 12,
                  marginTop: 6,
                  borderRadius: 10,
                  background: '#111827',
                  color: '#ffffff',
                  border: 'none',
                  fontWeight: 700,
                  fontSize: 15,
                  cursor: authIsLoading ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 8,
                  opacity: authIsLoading ? 0.7 : 1,
                  transition: 'background 0.15s ease'
                }}
              >
                {isAuthRecoveryMode ? (
                  <>
                    <Mail size={18} /> {authIsLoading ? 'Enviando...' : 'Enviar enlace'}
                  </>
                ) : isAuthRegisterMode ? (
                  <>
                    <UserPlus size={18} /> {authIsLoading ? 'Creando cuenta...' : 'Crear cuenta'}
                  </>
                ) : (
                  <>
                    <LogIn size={18} /> {authIsLoading ? 'Iniciando sesión...' : 'Iniciar sesión'}
                  </>
                )}
              </button>
              
              <button
                type="button"
                onClick={() => {
                  if (isAuthRecoveryMode) {
                    setIsAuthRecoveryMode(false);
                    setAuthRecoverySent('');
                  } else {
                    setIsAuthRegisterMode(!isAuthRegisterMode);
                  }
                  setAuthError('');
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: '#64748b',
                  fontSize: 13,
                  cursor: 'pointer',
                  padding: '6px 0',
                  textAlign: 'center'
                }}
              >
                {isAuthRecoveryMode ? (
                  <>Volver a <span style={{ color: '#111827', fontWeight: 700 }}>iniciar sesión</span></>
                ) : isAuthRegisterMode ? (
                  <>¿Ya tienes una cuenta? <span style={{ color: '#111827', fontWeight: 700 }}>Inicia sesión</span></>
                ) : (
                  <>¿No tienes una cuenta? <span style={{ color: '#111827', fontWeight: 700 }}>Regístrate aquí</span></>
                )}
              </button>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
