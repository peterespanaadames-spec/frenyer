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
- Validar 320–430px, 768px y escritorio (`m-root`, sin desbordes, targets ≥28px). No usar PowerShell `Set-Content`/`Get-Content` en archivos de código (rompe UTF-8 y acentos): usar las herramientas `edit`/`write`.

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
- **Bug 1 (dashboard datos cruzados)**: /api/dashboard/summary filtraba sale_items globalmente (sin org); ahora sale_id=in.(ventas de la org) y DEFAULT_CATALOG_PRODUCTS solo se usa si Supabase falla (error), no si la lista viene vacia. 
esolveSessionUser ya no hace backfill a la org por defecto para usuarios sin membresia: crea una organizacion personal (salvo correos internos). Verificado: usuario nuevo -> stockUnits=0, topProducts=[].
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
- Depuración visual (2026-12-08): se quitó de la bienvenida el titular «Todo tu negocio, conectado» con su párrafo, los dos checks («Configuración en 2 min», «Multi-sucursal y nube») y el indicador «Sistema Operativo 99.9%» del pie; queda solo el copyright. El cintillo dice «Gestión Administrativa + Punto de Venta + Tienda Online» y el párrafo del hero «Controla Ventas, inventario multimoneda…» (sin «Flash»). Al lado del titular rota cada 2.6 s «Sin estrés» / «Sin complicaciones» (`HERO_PHRASES`, tipografía menor tipo h2, píldora oscura con texto dorado). La píldora BCV del mockup del hero (antes «Bs. 926.36») muestra la última tasa vista en el navegador y cambia a la actual (clic para alternar, delta con flecha); la anterior se guarda en `frenyer_login_bcv_rate`. Se quitó el chip «Tienda Online» que la acompañaba. En la vista de login se quitó «Ingresa tus credenciales…».

## Estado (2026-12-02, datos reales y POS compacto)
- **Fuga cross-tenant corregida**: `GET /api/products` y `/api/public/products` sin sesión consultaban con la clave de servicio SIN filtro → devolvían productos de todas las organizaciones. Ahora se limitan a `DEMO_ORGANIZATION_ID` (constante nueva en `api/server.ts`).
- **Catálogo demo eliminado**: `DEFAULT_CATALOG_PRODUCTS` (152 líneas) borrado. Ya no se devuelve catálogo inventado en `/api/products`, `/api/public/products`, detalle de producto, stock ni `/api/dashboard/summary`; si Supabase falla se responde lista vacía y el detalle devuelve 404.
- **Dashboard**: fuera `localSales/localExpenses.load()`, `loadPersistedReceivables/Payables` y el margen falso `amount * 0.45` (el costo sin `sale_items` ahora es 0).
- **Frontend sin datos fabricados**: `Sales.tsx` ya no crea movimientos `mov-<timestamp>` ni escribe `frenyer_local_bank_movements`; `BankAccounts.tsx` y `Accounts.tsx` dejan de inventar movimientos/transferencias y de marcar pagos como guardados si el API falla (devuelven error y no tocan saldos).
- **Listas sin mezcla**: `db.ts` ya no fusiona `localStorage` en proveedores, cotizaciones, compras, kárdex ni proveedores globales (se quitó la consulta sin `organization_id`). Ajuste de inventario sin confirmación de Supabase devuelve error.
- **POS escritorio compacto** (`globals.css`, bloque `@media (min-width:768px)`): grid `repeat(auto-fit, minmax(145px,1fr))`, tarjetas minHeight 74, título 11px a 2 líneas, precio 12.5px. Medido a 1296×886: 4 columnas de 147×98 px, 13 tarjetas sin desborde horizontal (antes 5 columnas de 116×110).
- **Venta Libre con tope 12** (`Sales.tsx`): `FREE_ITEM_MAX_QTY = 12` + helper `isFreeItem` (stock 9999 o SKU `VL-`). El botón `+` del modal y del carrito se detiene en 12; la cantidad escrita a mano se respeta aunque sea mayor y nunca se recorta al pulsar `+`. Ficha: `02-DOCS/wiki/features/2026-12-02-tope-venta-libre.md`.
- **Verificación**: build OK, lint limpio, 13/13 tests; `/api/products` sin sesión = 11 productos de la org demo (una sola organización); `/api/products/MOT-0001` = 404.

## Estado (2026-12-03, auditoría de tasa BCV por transacción)
- **Registran tasa**: `sales` (6681), `payments` (6728), `inventory_movements` de venta (6782), `purchases` (8742), `expenses`/`expense_payments` (6370), `orders` (2615), cotizaciones (3827), `receivable_payments` (7226), `payable_payments` (8571), `bank_movements` (4540/4685), `customer_advances` (7467).
- **No registran tasa**: `accounts_receivable` (no tiene columna; la CxC de venta a crédito 6803 y la manual no guardan tasa) y la CxP creada por compra a crédito (8773 servidor / 2312 `db.ts`), que queda en el default 1.
- **Riesgo de tasa falsa**: casi todos los endpoints usan `Number(rate) || 1` y ventas `roundMoney(...) || 1`; compras/pedidos usan `lastCertifiedRate?.appliedRate || 877.90` (974, 2528, 2982, `src/lib/currency.ts:3`). El `GET /api/bcv/rates` NO persiste en `exchange_rates` (solo el guardado manual, 1307), así que tras reiniciar el server el fallback es 877.90 (hoy BCV 934.2954, −6 %).
- **Lecturas**: `SalesReport.tsx` (97/640) y la columna VES del P&L (`ProfitLoss.tsx:279`) reconvierten el histórico con la tasa de hoy; `AccountsReport.tsx` sí usa `m.rate` por movimiento.
- **Datos reales**: la org de prueba solo tiene 8 `bank_movements` de octubre con tasa 886.23–888.12 (distinta de la de hoy) → el almacenamiento histórico funciona ahí; no hay ventas/compras/gastos para muestrear.
- **Implementado en esta sesión (2026-12-03)**: resolución de tasa por transacción en el servidor (`api/server.ts`):
  - `resolveTransactionRate(providedRate)`: usa la tasa del cliente si >1 y dentro ±20 % de la certificada; ignora la heredada 877.90 si hay tasa certificada distinta; usa la certificada si falta la del cliente; lanza `RateUnavailableError` y responde 409 si no hay ninguna. Recalcula `total_ves = total_usd * rate` cuando el servidor corrige la tasa.
  - `getCertifiedRate()`: devuelve la tasa certificada en memoria o null.
  - `RateUnavailableError`: error personalizado para rechazar operaciones sin tasa.
  - `calculateTransactionVES(usdAmount, providedRate)`: usa `resolveTransactionRate` internamente.
  - Endpoints migrados a resolver de tasa: `/api/sales` POST, `/api/quotes` POST/PATCH, `/api/orders`, `/api/expenses` POST/PATCH, `/api/expenses/:id/pay`, `/api/bank-movements`, `/api/bank-transfers`, `/api/customer-advances`, `/api/inventory/adjustments`, `/api/accounts-receivable/:id/payments`, `/api/accounts-payable` y `/api/accounts-payable/:id/payments`, `/api/purchases`.
  - `/api/public/config` y `/api/public/config/:slug` usan `resolvePublicRate()` (memoria o última fila de `exchange_rates`).
  - `DashboardLayout.tsx`: refresco cada 30 min (`RATE_REFRESH_MS`) y al volver a la pestaña (`visibilitychange`).
  - `src/lib/supabase/db.ts`: `createPurchaseInSupabase` usa `getActiveExchangeRate()` en vez de `1`.
- **SalesReport.tsx**: cada documento de venta conserva su tasa histórica (`exchange_rate`, `total_ves`); las KPIs y exportaciones (Excel/CSV/Print) usan `rateFor(s)` / `vesFor(s)` para mostrar los bolívares del momento de la transacción, no reconvertidos con la tasa de hoy; agregados de productos y métodos de pago suman usando la tasa de cada venta.
- **Compilación**: `npm run build` OK, `npm run lint` limpio, `npm run test` 13/13 aprobados.
- **Servidor**: `tsx server.ts` en http://0.0.0.0:3000, BCV hoy 934.2954 (`BCV_DIRECT`, 2026-12-03).
- **Migración aplicada**: `supabase/migrations/0040_add_exchange_rate_to_accounts_receivable.sql` — columna `exchange_rate numeric(18,4) not null default 1` añadida a `accounts_receivable`. La aplicación ya resolverá la tasa por transacción en escrituras (`resolveTransactionRate`), y este registro histórica permitirá reportes consistentes en lecturas.
- Pendiente: aplicar la migración al servidor de pruebas con `supabase migration apply`. La columna ahora está disponible en el esquema y los endpoints migrados (`/api/accounts-receivable/:id/payments`, etc.) ya esperan encontrarla en el payload del servidor.

## Estado (2026-12-07, descuento y cargo adicional en ventas)
- **POS (`Sales.tsx`, paso 2 «Resumen de la Venta»)**: check «Aplicar descuento (%)» que al marcarse revela el campo de porcentaje (decimales mediante `discountPercentText`) y check «Cargo adicional» que revela monto (USD) + motivo. Al desmarcar se limpian los valores y se recalcula el abono. El cargo se suma **después** de IVA/IGTF (no entra en la base imponible). `grandTotalUSD = subtotal - descuento + IVA + IGTF + cargo`, redondeado a 2 decimales. `updatePaymentAmountsForTotals` recalcula el abono pendiente al cambiar descuento, cargo o impuestos.
- **Persistencia**: columnas nuevas en `sales` (`discount_percent numeric(6,3)`, `surcharge_usd numeric(18,4)`, `surcharge_reason text`) en `supabase/migrations/0041_sales_discount_surcharge.sql`, **ya aplicada en Supabase (2026-12-07)**; verificado por REST que las columnas existen y devuelven 0 por defecto. `/api/sales` normaliza los valores; el reintento sin columnas queda solo como respaldo.
- **Trazabilidad**: el comprobante impreso, el resumen móvil, el reporte de ventas (líneas bajo «Monto USD»), las exportaciones Excel/CSV/print y la ficha `SaleDetailPage` muestran descuento (%) y cargo con su motivo.
- **Verificación**: build OK (exit 0), lint limpio, 13/13 tests. No se pudo validar en navegador: la app exige sesión y no hay cuenta de prueba disponible.

## Estado (2026-12-07, comprobante verificable + 3 formatos de impresión)
- **Sello encadenado (migración `0042_sales_integrity_chain.sql`, aplicada en Supabase 2026-12-07)**: columnas `sales.hash_seq`, `previous_hash`, `integrity_hash` + índice único parcial `(organization_id, hash_seq)` + trigger `trg_sales_integrity_guard` que bloquea cambiar esos 3 campos una vez sellados (otros campos siguen editables). `hash_seq` arranca en 1 por organización; `previous_hash` NULL en la primera; las ventas antiguas quedan en NULL.
- **Servidor (`api/server.ts`)**: `SALE_INTEGRITY_FIELDS`/`saleIntegrityValue`/`computeSaleIntegrityHash` (SHA-256 solo en el servidor; cifras a 4 decimales y `discount_percent` a 3; `created_at` en ISO) y `getSaleChainHead`; el INSERT reintenta hasta 5 veces ante colisión de secuencia y, si faltan columnas (0041/0042), inserta sin sello con warning. Responde `integrityHash/previousHash/chainSeq`. Endpoint público `GET /api/verify/sale/:id` recalcula el hash y valida el eslabón anterior (`OK`, `SIN_SELLO`, `SELLO_NO_COINCIDE`, `CADENA_ROTA`, `NO_ENCONTRADO`, `BASE_NO_DISPONIBLE`).
- **Impresión**: `src/lib/receiptPrint.ts` (`buildReceiptHtml`, `printReceipt`, `getSaleVerificationUrl`, QR con `qrcode`) + `ReceiptPrintButtons` (Carta / 80 mm / 58 mm, cada una en su ventana con `@page size`) + `ReceiptIntegrityBadge` (QR + hash corto en pantalla). Integrado en el POS (`Sales.tsx`), `SaleDetailPage` y `SaleDetailModal`; si no hay `receiptData` queda el `window.print()` de antes. Dependencias nuevas: `qrcode` y `@types/qrcode` (MIT).
- **Ruta pública** `/verificar/:id` → `src/pages/VerifyDocumentPage.tsx` (estado válido/no validado, documento, hash y motivo; sin sesión).
- **Verificación**: build OK, lint limpio, 13/13 tests; `/api/verify/sale/3d89bee3…` → `SIN_SELLO` con documento (antes de aplicar 0042 devolvía `BASE_NO_DISPONIBLE`), UUID inexistente → `NO_ENCONTRADO`; página renderiza bien; plantillas Carta/80/58 mm revisadas en navegador sin desbordes (TOTAL Bs. correcto, QR y hash caben en 58 mm).
- **Pendiente**: emitir una venta con sesión iniciada para confirmar el sello, el encadenamiento y los tres botones de impresión (la app exige login y no hay cuenta de prueba).
- **Error propio corregido (2026-12-07)**: editar `.tsx`/`.css` con `Set-Content` de PowerShell 5.1 reescribe el archivo como UTF-8 tras leerlo en ANSI → acentos rotos (245 líneas en `globals.css`, 19 en `SaleDetailModal.tsx`) y añade BOM. Se revirtió con la inversa CP1252 y se comprobó contra `HEAD` (diff solo con los cambios propios). **Regla permanente: usar la herramienta `edit`/`write`, nunca PowerShell, para modificar código.**
- **Acentos rotos preexistentes reparados (2026-12-07)**: `api/server.ts` (87 líneas de mensajes en español + 2 flechas `â†’` → `→`) y `src/modules/alma/pages/Config.tsx` (6 líneas del aviso de cierre de sesión). Se aplicó la inversa CP1252 **solo** a las líneas con mojibake, aceptando el cambio únicamente si el resultado es UTF-8 válido y sin rastro de mojibake; el resto de bytes quedó intacto (diff: 89/89 y 6/6 líneas, sin BOM). Verificado: 0 mojibake en `api/` y `src/`.

## Estado (2026-12-08, datos fiscales del comprobante y número de control)
- **Bloque verificable del comprobante** (`receiptPrint.ts`): tras el QR ya no muestra «Comprobante verificable / Registro encadenado / Verifique en»; ahora muestra el tipo real (**Factura**, **Nota de Entrega**, Cotización o Comprobante), Nº de Documento, Nro. de Control, Fecha y Hora de Emisión, Fecha de Asignación, Condiciones de pago (CONTADO/CREDITO), Moneda y el Sello + URL de verificación. Los datos salen del sistema (`issuedAt`, `assignedAt`, `paymentCondition`, `currencyLabel`, `controlNumber` en `ReceiptData`); sin fecha ISO se usa el texto `date` y no se inventa la hora. La **vista previa en pantalla** (`ReceiptIntegrityBadge`) usa el mismo bloque con los helpers exportados `receiptDocLabel`/`receiptDateLabel`/`receiptTimeLabel`; se pasa desde POS (venta en curso), detalle de venta y modal.
- **Número de control** (`0047_sales_control_number.sql`, **aplicada en Supabase 2026-12-08**): columna `sales.control_number` con formato fiscal `00-0000000`, única por organización (índice parcial) y asignada por el servidor al emitir **facturas** (`getNextSaleControlNumber`, máximo + 1 con reintento ante colisión). Las ventas históricas quedan en NULL. Se devuelve como `controlNumber` en la respuesta de `/api/sales` y viaja al comprobante.
- **Fecha de Asignación**: hoy usa el mismo `created_at` de la emisión porque el sistema asigna el número al emitir; si se define otra regla, se añade la columna correspondiente.

## Estado (2026-12-08, precios de venta y bloqueo por inactividad)
- **Productos**: `price_wholesale_usd` («Precio al Mayor») y `price_custom_usd` («Precio Personalizado») en formulario, tabla y POS (migración `0046_products_wholesale_custom_price.sql`, entregada y **pendiente de aplicar** en Supabase). Sin la migración, el servidor guarda el producto sin esas columnas.
- **POS**: cada línea del carrito permite alternar **Menor / Mayor / Personalizado** (este último editable). El precio elegido es el que se factura en `sale_items.unit_price_usd`.
- **Inactividad**: `InactivityLock` bloquea a los **8 minutos** (antes 60 s); el cierre automático de sesión sigue a los 15 minutos.
- **Cambios manuales del usuario revisados sin tocarlos**: rediseño del POS en `Sales.tsx`/`globals.css`, retiro del título de la topbar (`DashboardLayout`), notas en `MEMORY.md` y marcadores `<TOOL>_*` en `.env.example`.

## Estado (2026-12-08, POS web con más espacio en la cesta)
- `Sales.tsx`: la lista «Productos en la venta» pasa de `maxHeight: 360` a `clamp(360px, calc(100vh - 430px), 520px)` para mostrar al menos 6 productos sin scroll en escritorio. Las reglas móviles (`≤767px`/`≤900px`, `!important`) mantienen la cesta compacta.

## Estado (2026-12-08, formulario de gastos)
- El modal «Nuevo/Editar gasto» (`Expenses.tsx`) ya no se cierra al hacer clic fuera ni con la X: solo sale con «Cancelar» o «Guardar/Actualizar gasto».
- Clasificación estricta en `src/lib/expenses/categories.ts`: fijos (alquiler, nómina base, luz, agua, internet/teléfono, suscripciones/software, seguros, patente y permisos) y variables (comisiones por venta, fletes/envíos, mantenimiento puntual, consumibles no ligados a receta, combustibles). Formulario, chips y filtro muestran solo los rubros del tipo activo; al cambiar de tipo se reinicia el rubro. Periodicidad solo para fijos: mensual/trimestral/semestral/anual (se conserva la frecuencia anterior al editar). Resumen contable por rubro bajo las KPIs.
- «Agregar categoría» (2026-12-08): botón en el formulario que pide nombre y clasificación («Gasto fijo» / «Gasto variable») y guarda la categoría en `expense_categories` de Supabase. La columna `type` (`supabase/migrations/0044_expense_categories_type.sql`) ya está **aplicada en Supabase**; verificada la inserción con tipo y el rechazo de valores fuera de `FIJO`/`VARIABLE`. Se quitaron las leyendas de tipo y los chips de rubros.
- **Comprobantes de gastos y exportación (2026-12-08)**: cada gasto registrado o pagado emite un comprobante `GASTO`/`PAGO_GASTO` de 8 dígitos (reutiliza `operation_receipts` + `OperationReceiptModal`; se ven en `/cuentas/comprobantes` y en la vista pública). La migración `0045_receipt_types_expenses.sql` amplía el CHECK de tipos y ya está **aplicada en Supabase** (verificado: `GASTO` aceptado y un tipo inválido rechazado). El botón «Exportar» de gastos ofrece Excel (`xlsx`) o Imprimir PDF del listado filtrado.
- **Reimpresión desde la lista (2026-12-08)**: cada fila de gastos tiene un botón de impresora que consulta `/api/receipts?operation_id=<gasto>` y abre el comprobante; si el gasto tiene varios recibos (registro y pagos), muestra un selector con número, tipo, fecha y monto.

## Estado (2026-12-08, dashboard con datos reales)
- «Ventas Totales (7 días)» ahora suma solo los últimos 7 días (antes sumaba todas las ventas).
- «Utilidad Mensual» usa ventas, costo y gastos del mes en curso (antes era acumulada de todo el histórico).
- CxC/CxP pendientes incluyen las **vencidas** (antes se excluían y deudas reales no aparecían), y las tarjetas listan hasta 10 compromisos con saldo.
- La tarjeta «Por Pagar y Gastos Pendientes» suma las CxP **y los gastos pendientes** (no pagados) que vencen en ≤21 días o ya vencieron; cada fila indica si es CxP o Gasto. Antes solo miraba `accounts_payable` y, si estaba vacía, mostraba USD 0.00 aunque hubiera gastos por pagar.

## Estado (2026-12-07, comprobantes de operación y numeración de 8 dígitos)
- **Migración `0043_operation_receipts.sql` (APLICADA en Supabase 2026-12-07)**: tabla `operation_receipts` con numeración propia por organización de 8 dígitos (`receipt_number ~ '^[0-9]{8}$'`, único con `receipt_seq`), `snapshot jsonb` de la operación para reimprimir sin cambios, índices por tipo/fecha y por `operation_id`, RLS activa **sin políticas** y permisos solo a `service_role` (igual que 0032/0033). Verificado: un número de 7 dígitos es rechazado por el CHECK y `GET /api/public/receipt/:id` pasó de 409 `MIGRATION_PENDING` a 404 para UUID inexistente.
- **Tipos**: `COBRO_CXC`, `PAGO_CXP`, `ANTICIPO_CLIENTE`, `APLICACION_ANTICIPO`, `DEVOLUCION_ANTICIPO`, `ANULACION_ANTICIPO`. `operation_id` = id del pago o del anticipo según el tipo.
- **Servidor (`api/server.ts`)**: `issueOperationReceipt` (numeración `max(receipt_seq)+1` con reintentos ante colisión, sin trigger ni secuencia), `fetchOperationReceiptParty`, endpoints `GET /api/receipts`, `GET /api/receipts/:id` y público `GET /api/public/receipt/:id` (el UUID es el token). La emisión **nunca bloquea** la operación: si falta la migración devuelve `receiptWarning`. Hooks en cobro CxC, pago CxP, anticipo, aplicación, devolución y anulación.
- **Frontend**: `src/lib/operationReceiptPrint.ts` (plantillas Carta/80/58 mm, QR, texto WhatsApp), `OperationReceiptModal` (acciones imprimir/compartir/copiar enlace), `/comprobante/:id` (`PublicReceiptPage`) y `/cuentas/comprobantes` (`OperationReceiptsPage`, enlace «Comprobantes» en Sidebar y MobileMoreSheet). Modales conectados en `Accounts.tsx`, `AccountsPayable.tsx` y `CustomerAdvancesPanel.tsx`.
- **Numeración de 8 dígitos** en generadores nuevos conservando prefijos: ventas/notas/cotizaciones (`00000001`), `PED-`, `CMP-`, `ESP-`, `FAC-2026-`. **No renumerar** `sales.doc_number` histórico: forma parte de `integrity_hash`.
- **Pendiente**: probar una emisión real desde la UI (cobro, pago y anticipo) con una cuenta con sesión; el flujo de datos ya se validó insertando y borrando un comprobante de prueba por service_role (numeración `00000001`, CHECK de 8 dígitos, snapshot y vista pública 200). El fallback SQL `record_internal_purchase` (0013) aún genera `CMP-` de 5 dígitos si falla `/api/purchases`.
- **Pestaña Anticipos y reimpresión del historial (2026-12-07)**: `AccountsReport.tsx` tiene una cuarta pestaña «Anticipos» (KPIs a favor/recibido/aplicado/devuelto, tabla con pendiente USD/Bs, búsqueda y export Excel) que consume `/api/customer-advances`. En el historial de anticipos cada movimiento tiene un botón de impresión: abre el comprobante guardado (coincidencia por tipo, monto y fecha) o, si es anterior a 0043, un recibo generado desde el historial con el folio del anticipo; `OperationReceiptModal` oculta «Copiar enlace» y «Abrir versión digital» cuando no hay URL pública. Estilos móviles nuevos en `globals.css` (`.acc-advances-table`, `.adv-history-print`). Build OK, lint limpio, 13/13 tests; la revisión visual móvil queda pendiente por falta de sesión de prueba.
- **Cobro de CxC con anticipo e impresión por orden (2026-12-08)**: en `Accounts.tsx`, el modal «Registrar Cobro» permite elegir «Cuenta bancaria» o «Anticipo del cliente»; esta segunda opción solo aparece si el cliente de la orden tiene anticipos con saldo (coincidencia por `customer_id` o nombre normalizado) y llama a `/api/customer-advances/:id/apply` (no crea movimiento bancario). El panel derecho imprime el estado de cuenta de UNA orden (datos, artículos, historial de pagos y totales) con `handlePrintOrderHistory` y HTML escapado. Build OK, lint limpio, 13/13 tests; probado solo a nivel de compilación, sin sesión para el flujo real.

## Estado (2026-12-09, cotizaciones: factura/nota de entrega y modal compacto)
- **Conversión en servidor**: `POST /api/quotes/:id/convert` (nuevo) emite **FACTURA** o **NOTA** con correlativo propio de 8 dígitos (`getNextSalesDocNumber`), número de control `00-0000000` (`getNextSaleControlNumber`), sello encadenado, ítems, stock/kárdex, pago o CxC, y cierra la cotización en `quote_status='Facturada'` + `converted_to_sale_id`. `GET /api/quotes/next-document?docType=FACTURA|NOTA` devuelve la vista previa. El cliente ya no inserta la venta directamente.
- **Bloqueo**: la cotización Facturada, Pagada, Rechazada o ya convertida no se puede editar (`PATCH /api/quotes/:id` → 409), cambiar de estado (`PATCH /api/quotes/:id/status` → 409) ni volver a convertir (409). El botón «Rechazar» del detalle usa `rejectQuoteInSupabase`.
- **UI (`Quotes.tsx`)**: el modal de conversión permite elegir Factura o Nota de entrega; correlativo y número de control son de solo lectura y se recargan al cambiar el tipo. El resultado indica el tipo emitido y el control.
- **Modal «Nueva cotización» compacto**: alto fijo `calc(100dvh - 24px)` (máx. 940), grid `minmax(0,1fr) 370px` (330 en ≤1180), tablero con **15 productos** en 3 columnas y scroll interno, tarjeta de cliente compacta, detalle con lista scrollable y resumen/Cotizar siempre visibles. En ≤767 px el modal ocupa `100dvh`, una columna y el scroll es de la página (tablero 2 columnas).
- **Verificación**: build OK, lint limpio, 13/13 tests; servidor reiniciado y `/api/quotes/next-document` responde 401 sin sesión (ruta activa). Pendiente probar la emisión real con una cuenta con sesión.
- **Comprobante de aplicación de anticipo**: se muestra como «Comprobante de Anticipo Clientes» seguido de su número (`OPERATION_RECEIPT_TITLES.APLICACION_ANTICIPO` e `OPERATION_RECEIPT_LABELS`); sin cambios en datos ni flujo.
- **Cuentas por cobrar (`Accounts.tsx`)**: un solo filtro decide qué cuentas se muestran: **Resumen de Clientes · Todas · Pendientes · Pagadas · Vencidas**. «Resumen de Clientes» agrupa por cliente y conserva los botones Expandir/Resumen; las demás opciones listan las órdenes (Pendientes agrupa Pendiente y Parcial). En escritorio es una botonera segmentada; en ≤767 px se cambia por un `select` a ancho completo (clases `.ar-view-controls`, `.ar-view-seg`, `.ar-view-select`). El filtro por cliente sigue en la hoja de filtros móvil.
- **Verificación**: build OK, lint limpio, 13/13 tests; etiquetas presentes en el bundle `Accounts-*.js`. Pendiente revisión visual con sesión.
- **Reporte de ventas — producto específico (`SalesReport.tsx`)**: la pestaña «Productos + Vendidos» tiene el selector «Ver un producto específico…» (`allProductsList`) y las filas del ranking son clicables. El panel de detalle muestra **unidades vendidas, total USD, total VES, comprobantes y precio promedio**, más el desglose de cada venta (fecha, comprobante, cliente, cantidad, precio unitario, total USD/VES) con fila «TOTAL DEL PRODUCTO» e impresión propia (`handlePrintProduct`). `saleItemKey()` unifica la identidad del producto (SKU; si es `S/N` o `WEB`, por nombre) y `allProductsList` se calcula una vez para que la búsqueda no vacíe el selector. Estilos `.rep-prod-*` con rejilla de 7 columnas en escritorio y fichas de 2 columnas con etiqueta en ≤767 px.
- **Verificación**: build OK, lint limpio, 13/13 tests; sin sesión no se pudo validar con datos reales.
- **Exportación por producto (`SalesReport.tsx`)**: el Excel de «Productos + Vendidos» agrega la fila **TOTAL** (unidades, precio promedio, USD, VES y participación de lo exportado) y, si hay un producto elegido, una segunda hoja **«Detalle Producto»** con cada venta y su fila «TOTAL DEL PRODUCTO». El CSV incluye el mismo total y, con producto elegido, un bloque «DETALLE DEL PRODUCTO» al final con su total. La impresión del detalle ya llevaba `tfoot` con totales.

## Estado (2026-12-08, migración e importación desde GitHub y rediseño operativo POS)
- **Importación GitHub (`peterespanaadames-spec/frenyer`)**: Verificada y ejecutada conforme a `github_import_migration`.
- **POS (`Sales.tsx` y `globals.css`)**:
  1. Cabecera limpia y subordinada al cobro (botones secundarios `En espera` y `+ Venta Libre` sin competir con el CTA principal).
  2. Tarjetas simétricas y escaneables en mostrador (`min-height: 108px`, título fijo a 2 líneas, SKU monoespaciado, stock destacado, precios `Bs.` y `$` con `tabular-nums`).
  3. Sin espacio vacío central: parrilla fluida `repeat(auto-fill, minmax(175px, 1fr))` junto a carrito de `440–470px` en escritorio, más productos visibles sin scroll y stepper `-`/`+` de `32×30` sin spinners nativos.
  4. Cierre de venta bimonetario explícito (panel `Total USD` y `Total Bs. (VES)` con tasa BCV visible, aclaración de impuestos/descuentos y botón único `COBRAR VENTA`).
  5. Paso 2 de pago: eliminado el recuadro informativo «Sistema Multi-Abonos».
- **Verificación**: `npm run build` y `npm run lint` completados con éxito.









