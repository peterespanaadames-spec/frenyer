# MEMORY.md — FRENYER

## Despliegue y flujo
- `frenyer` / `frenyer.vercel.app` (pruebas); `origin` / `compuflores.vercel.app` (comercial, solo sincronizar con orden explícita).
- Trabajar sobre la rama abierta; no publicar ni sincronizar sin autorización explícita.

## Arquitectura, dominio y seguridad
- ERP/POS bimonetario USD/VES, multi-tenant; respetar organización, sucursal activa, tasa histórica y redondeo a 2 decimales (`src/lib/inventory/units.ts` para KG/L/MTS).
- `api/server.ts` usa `SERVICE_ROLE` y proxy; el frontend nunca ejecuta SQL directo. Alma oculto.
- Sesiones por cookie httpOnly, logout con revocación y cédula por proxy. Migraciones `0033`–`0037` aplicadas; pendiente de re-ejecutar `0038_slug_auto_generation.sql` y de aplicar `0031` (`parked_invoices`) y `0032` (RLS estricta).
- Aislamiento cross-tenant: `npm run audit:tenant` (3 avisos conocidos) y `npm run test:tenant-isolation`.

## Diseño y adaptación móvil
- Sistema antracita/amarillo; componentes compartidos en `src/components/mobile/` y `Button` (radio 10px). Sin Tailwind: clases semánticas en `src/styles/globals.css`.
- Validar 320–430px, 768px y escritorio (`m-root`, sin desbordes, targets ≥28px). No usar PowerShell `Set-Content` en `.tsx`.

## Estado (2026-11-28, cambios manuales del usuario verificados)
- **Rutas**: `/` y `/login` muestran el login; `/tienda` = tienda legacy (org por defecto) y `/tienda/:slug` = tienda por tenant. `ProtectedRoute` redirige a `/login` (antes `/`).
- **Identidad por tenant** (`src/lib/businessProfile.ts`): caché `frenyer_business_profile_<orgId>`, `slugify`, `getStoreSlug`, `withBusinessDefaults`, `applyBrandingToDocument` (título y favicon) y `uploadBusinessAsset` (base64 → API).
- **API**: `POST /api/business-profile/upload` sube logo (2 MB) y favicon (512 KB) a Supabase Storage `tenant-assets/<orgId>/` con respaldo local `/api/public/tenant-assets/:orgId/:file`; `PUT /api/business-profile` valida nombre, RIF, correo, dirección, teléfono, WhatsApp y URLs; `GET /api/public/config[/:slug]` devuelve `organizationId`, `slug`, datos fiscales y sucursales reales; `findOrganizationBySlug` normaliza y resuelve por nombre; `POST /api/orders` resuelve la org por sesión → `store_slug` → `organization_id` → org por defecto.
- **UI**: `Config.tsx` con «Identidad y datos fiscales» (validación inline, subida/reemplazo de logo y favicon); `Sidebar`, `DashboardLayout`, `MobileHeader`, `MobileMoreSheet` y `ShopPage` leen el perfil del tenant activo; los enlaces a tienda usan `/tienda/{slug}`; `AppExitGuard` cuenta carritos `frenyer_shop_cart*`; `OrderTrackerModal` acepta `businessProfile`.
- **Login** (`src/pages/auth/LoginPage.tsx`): hero 56/44 con mockup interactivo (Dashboard con KPIs, Ventas Flash, Tienda), hero oculto <1024px y panel 100% con `maxWidth 440`; flujo welcome → login/registro; validación nativa y mensajes en español. **Hero ampliado**: tipografías y paddings con `clamp()` (título `clamp(27px,3vw,42px)`), 3 pilares y mockup con textos más grandes, contenedor `maxWidth 740` centrado con `margin: auto` (no recorta al desbordar) y `overflow-y: auto` en el hero ≥1024px con scrollbar fino.

## Verificación 2026-11-28
- `npm run build` OK, `npm run lint` limpio, `npm run test -- --run` 13/13, `npm run audit:tenant` sin fugas nuevas.
- En navegador: `/` y `/registro` renderizan; welcome → login y → registro; `/tienda/tienda-demo` carga 148 productos con título de marca; `/tienda` legacy carga la org por defecto; `/api/public/config/tienda-demo` 200 y slug inexistente 404.
- Layout del login ampliado: formulario de 400 a 440 px y columnas 56/44; medido a 1296 px y simulado a 320 px sin desbordes.
- Login hero ampliado (66 ediciones): verificado por iframe simulado a 1296/1024/768/430/320 px → sin `scrollWidth` desbordado, hero visible ≥1024 sin recorte vertical (`scrollHeight ≤ clientHeight` a 900 px de alto) y captura visual correcta.

## Hallazgos abiertos (sin corregir; decisión del usuario)
- Tras login/registro, los roles no internos navegan a `/`, que ahora es el login: quedan sin salida a la tienda (antes `/` era la tienda).
- Un slug inexistente en `/tienda/:slug` cae en una tienda genérica vacía («Shop Frenyer») en vez de avisar «tienda no encontrada».
- `POST /api/orders` acepta `organization_id` del cuerpo y cae en la org por defecto sin sesión ni slug: conviene exigir `store_slug`.
- `.env.example` tiene marcadores `<TOOL>_API_KEY/_SECRET/_ENV` sin uso en el código.
- `MobileHeader` muestra el nombre del negocio sin truncar: nombres largos parten en varias líneas.

## Estado (2026-11-28, rediseño de la tienda pública)
- **E-commerce** (`src/modules/shop/pages/ShopPage.tsx`): identidad amarilla (`#FFC93C`) en topbar, banda de rubros y píldora «Añadir al carrito»; franja compacta de negocio (RIF, tasa BCV, productos, rubros, WhatsApp); barra de resultados con conteo y orden; **panel lateral de filtros** (rubro por radio, marca, rango de precio, disponibilidad, destacados, limpiar) + hoja inferior en móvil; tarjeta con insignia «Destacado/Últimas unidades/Agotado», iconos circulares (favorito, compartir) y precio bimonetario. **Una sola barra de búsqueda** en el cintillo superior y la tasa BCV (Bs./USD) al lado del selector USD/VES. **Eliminada la barra inferior de datos de contacto** (nombre, RIF, dirección, correo, teléfono). Filtros, carrito, multi-tenant y configuración intactos; rubros reales del tenant.
- **Migración** `0039_products_brand_featured.sql`: columnas `brand` e `is_featured` en `products` (aditiva e idempotente); `Product.isFeatured` y mapeo en la tienda.
- **Verificación**: build OK, lint limpio, 13/13 tests; `/tienda/tienda-demo` carga 148 productos, 4 columnas en escritorio con sidebar, sin desbordes; filtros (marca, precio, stock, destacados) y «limpiar» probados.

## Estado (2026-11-29, aislamiento multi-tenant corregido)
- **Bug 1 (dashboard datos cruzados)**: /api/dashboard/summary filtraba sale_items globalmente (sin org); ahora sale_id=in.(ventas de la org) y DEFAULT_CATALOG_PRODUCTS solo se usa si Supabase falla (error), no si la lista viene vacia. esolveSessionUser ya no hace backfill a la org por defecto para usuarios sin membresia: crea una organizacion personal (salvo correos internos). Verificado: usuario nuevo -> stockUnits=0, topProducts=[].
- **Bug 2 (tienda online)**: timeout de carga subido de 8s a 30s (tiendas con muchos productos/base64 ahora cargan); ShopPage muestra «Tienda no encontrada» cuando /api/public/config/:slug devuelve 404.
- **Remediacion Elisabeth Flores** (floresinversionescompufuturofp@gmail.com): creada org propia 7b950c73 (slug compu-repuestos-flores-inversiones) y migrados 148 productos, 58 ventas, 64 movimientos, 5 clientes, etc. desde la org por defecto. Org por defecto queda vacia. Verificado: /tienda/compu-repuestos-flores-inversiones -> 148 articulos; /tienda/tienda-demo -> 0.
- **Verificacion**: build OK, lint limpio, 13/13 tests, test:tenant-isolation PASS. Dev server activo en http://localhost:3000.

## Estado (2026-11-30, version mobile actualizada)
- **Menu movil**: `MobileMoreSheet` ahora incluye «Anticipo de clientes» (`/cuentas/anticipos`) en el grupo Cuentas, con el mismo orden que el Sidebar.
- **POS movil (Sales.tsx)**: fila de busqueda de cliente con `flexWrap: wrap` e input `flex: 1 1 200px` (boton «Consumidor Final» pasa a la linea siguiente); toolbar con `flexWrap: wrap`; cards minHeight 90 / padding 6 / gap 6; web top 20 (o aleatorio) y movil top 7.
- **Cuentas**: fila «Resumen por cliente / Todas las ordenes / Expandir-Colapsar» con `flexWrap: wrap` (se salia 50px en 320px).
- **Bug corregido**: `api/server.ts` quedo con un `if` sin cerrar tras eliminar el abono duplicado de pagos (commit 39f3948); `npm run build` no lo detecta porque `tsc -b` solo cubre `src/`, y `npm run dev` (tsx) si fallaba. Regla: probar `npm run dev` tras tocar `api/server.ts`.
- **Verificacion movil con iframe** (no hay emulador de viewport): inyectar `<iframe>` de 320/375/768 px en la pagina y medir `scrollWidth`/columnas del grid. Resultado: POS 2 columnas a 320 y 4 a 768, checkout pasos 1 y 2 sin desborde, `/cuentas/cobrar` y `/cuentas/anticipos` sin desborde, hoja «Mas» completa. En esa prueba la org no tenía productos (el catalogo vacio es dato, no layout).

## Estado (2026-12-01, login)
- Mockup «Explora la interfaz real de Frenyer»: las pestañas Dashboard / Ventas Flash / Tienda Online rotan solas cada 3.5 s (`PREVIEW_ORDER` + `previewAuto` en `LoginPage.tsx`); un clic en cualquier pestaña detiene la rotación y no corre con la pestaña del navegador oculta.
- Verificado en navegador: 5 cambios en 12.5 s y estable 10 s tras clic manual; build OK, lint limpio, 13/13 tests.

## Estado (2026-12-02, datos reales y POS compacto)
- **Fuga cross-tenant corregida**: `GET /api/products` y `/api/public/products` sin sesión consultaban con la clave de servicio SIN filtro → devolvían productos de todas las organizaciones. Ahora se limitan a `DEMO_ORGANIZATION_ID` (constante nueva en `api/server.ts`).
- **Catálogo demo eliminado**: `DEFAULT_CATALOG_PRODUCTS` (152 líneas) borrado. Ya no se devuelve catálogo inventado en `/api/products`, `/api/public/products`, detalle de producto, stock ni `/api/dashboard/summary`; si Supabase falla se responde lista vacía y el detalle devuelve 404.
- **Dashboard**: fuera `localSales/localExpenses.load()`, `loadPersistedReceivables/Payables` y el margen falso `amount * 0.45` (el costo sin `sale_items` ahora es 0).
- **Frontend sin datos fabricados**: `Sales.tsx` ya no crea movimientos `mov-<timestamp>` ni escribe `frenyer_local_bank_movements`; `BankAccounts.tsx` y `Accounts.tsx` dejan de inventar movimientos/transferencias y de marcar pagos como guardados si el API falla (devuelven error y no tocan saldos).
- **Listas sin mezcla**: `db.ts` ya no fusiona `localStorage` en proveedores, cotizaciones, compras, kárdex ni proveedores globales (se quitó la consulta sin `organization_id`). Ajuste de inventario sin confirmación de Supabase devuelve error.
- **POS escritorio compacto** (`globals.css`, bloque `@media (min-width:768px)`): grid `repeat(auto-fit, minmax(145px,1fr))`, tarjetas minHeight 74, título 11px a 2 líneas, precio 12.5px. Medido a 1296×886: 4 columnas de 147×98 px, 13 tarjetas sin desborde horizontal (antes 5 columnas de 116×110).
- **Venta Libre con tope 12** (`Sales.tsx`): `FREE_ITEM_MAX_QTY = 12` + helper `isFreeItem` (stock 9999 o SKU `VL-`). El botón `+` del modal y del carrito se detiene en 12; la cantidad escrita a mano se respeta aunque sea mayor y nunca se recorta al pulsar `+`. Ficha: `02-DOCS/wiki/features/2026-12-02-tope-venta-libre.md`.
- **Verificación**: build OK, lint limpio, 13/13 tests; `/api/products` sin sesión = 11 productos de la org demo (una sola organización); `/api/products/MOT-0001` = 404.


