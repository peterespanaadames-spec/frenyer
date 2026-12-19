# MEMORY.md - FRENYER

## Despliegue y flujo
- `frenyer` / `frenyer.vercel.app` (pruebas); `origin` / `compuflores.vercel.app` (comercial, solo con orden explícita).
- Trabajar sobre la rama abierta; no hacer commit ni push sin orden explícita.
- Verificar con `npx tsc --noEmit -p tsconfig.app.json`, `npm run lint`, `npm run test -- --run`, `npm run build`; usar arnés Playwright temporal y eliminarlo al terminar.

## Arquitectura, dominio y seguridad
- ERP/POS bimonetario USD/VES multi-tenant; tasa histórica y redondeo a 2 decimales (`src/lib/inventory/units.ts` para KG/L/MTS).
- `api/server.ts` con `SERVICE_ROLE` y proxy; el frontend nunca ejecuta SQL directo. Alma oculto.
- Sesiones por cookie httpOnly, logout con revocación y cédula por proxy. Migraciones 0033-0037 aplicadas; pendientes 0031 (`parked_invoices`), 0032 (RLS estricta) y re-ejecutar 0038.
- Aislamiento cross-tenant: `npm run audit:tenant` (3 avisos conocidos) y `npm run test:tenant-isolation`.

## Diseño y móvil
- Sistema antracita/amarillo; clases semánticas en `src/styles/globals.css` y componentes compartidos en `src/components/mobile/`.
- Móvil 2 aislado con prefijo `.m2-` en `src/modules/mobile2/` y `mobile2.css`; no afecta escritorio ni Móvil 1.
- Validar 320-430 px, 768 px y escritorio; sin desbordes horizontales, targets táctiles ≥ 28 px. No usar PowerShell `Set-Content`/`Get-Content` en código (rompe UTF-8): usar `edit`/`write`.

## Estado reciente (2026-12-18)
- **PDF de venta por WhatsApp**: se sube el PDF real a `POST /api/sales/receipt-pdf` (bucket privado `sale-receipts` o respaldo local `data/sale-receipts/`); se sirve solo desde `/api/public/sale-receipts/...` del dominio de la app, nunca desde `*.supabase.co`. `wa.me` no adjunta archivos: envía enlace al PDF y verificación; si falla la subida, descarga local + enlace.
- **Móvil 2 · Cuentas bancarias**: `/movil2/cuentas/bancos` muestra saldo total (USD/VES) y una tarjeta por cuenta activa (sin totales globales de ingresos/egresos); el detalle `/movil2/cuentas/bancos/:accountId` tiene Día/Semana/Mes/Año (Semana = últimos 7 días), Entradas/Salidas/Neto y todas las transacciones del periodo.
- **Móvil 2 · Comprobantes**: `/movil2/cuentas/comprobantes` permite tocar un comprobante y abre una hoja con resumen y las acciones **Ver** (`OperationReceiptModal`), **Descargar PDF** (`src/lib/operationReceiptPdf.ts`, jsPDF A4, `comprobante-{número}.pdf`) e **Imprimir** (Carta / 80 mm / 58 mm con `printOperationReceipt`). El detalle se carga al abrir la hoja (`GET /api/receipts/:id`) para conservar la activación del toque al abrir la ventana de impresión; incluye carga, error y reintento.
- **Móvil 2 · Reporte de cuentas**: `/movil2/cuentas/reporte` fusiona Por pagar + Gastos (CxP pendiente + gastos no pagados ni en CxP, convertidos a USD con su tasa histórica) y añade "Detalle de cuentas" con hojas para Bancos, Por cobrar, Por pagar y gastos y Anticipos. Por cobrar/Por pagar filtran por método de pago de sus pagos (`loadExpensePayments` bajo demanda para gastos, con error y Reintentar); al tocar un gasto/CxP abre su comprobante real (`GASTO` o `PAGO_CXP`) o un documento de respaldo (`EXP-…` / `CUENTA_POR_PAGAR`, sin enlace/QR).
- **Verificación**: 64/64 tests, `tsc`, lint y build OK; arnés Playwright temporal PASS en 320/390/430 px para el reporte de cuentas (totales, chips/filtros, comprobantes reales y de respaldo, error+reintento, navegación y layout/táctiles); la fase 2 de comprobantes quedó verificada 43/43 PASS.
- **Móvil 2 · Perfil (fase 4)**: `/movil2/perfil` muestra negocio, correo y gestión de cuentas bancarias (crear con saldo inicial, editar sin cambiar moneda, desactivar con confirmación, reactivar, ir a movimientos) usando `/api/bank-accounts` y recarga tras cada cambio. Sección Seguridad con cambio de contraseña (validaciones locales, mostrar/ocultar, error del servidor y éxito); en modo local se explica que no aplica.
- **Cambio de contraseña**: `POST /api/auth/change-password` (autenticado, valida la clave actual con una sesión temporal de Supabase que se revoca, límite 5 intentos/15 min, rechaza sesión local, actualiza con `auth.admin.updateUserById`). No revoca las demás sesiones.
- **Verificación fase 4**: 103/103 checks Playwright (320/390/430 px): sin desbordes, targets ≥ 28 px, crear/editar/desactivar/reactivar/ver movimientos, error+reintento, validaciones y flujo de contraseña, modo local y API real (401 sin sesión, 400 en sesión local). `tsc`, lint, 64/64 tests y build OK.
- **Móvil 2 · Operaciones bancarias (fase 5)**: el detalle de cuenta (`/movil2/cuentas/bancos/:accountId`) permite **Depositar**, **Retirar** y **Transferir** con validación de monto/saldo, conversión previa entre monedas y recarga al guardar; usa `POST /api/bank-movements` y `POST /api/bank-transfers`. `/movil2/cuentas/metodos-pago` gestiona métodos de pago (crear, editar, eliminar con confirmación y fijar a cuenta) con `/api/payment-methods`.
- **Backend bancario**: `/api/bank-transfers` combina las cuentas de Supabase con las locales persistidas (igual que `GET /api/bank-accounts`) para que la transferencia funcione aunque la cuenta aún no exista en Supabase; `POST /api/payment-methods` usa el mismo id local y remoto para evitar duplicados al editar o eliminar.
- **Verificación fase 5**: Playwright 65/65 y 63/63 (320/390/430 px): sin desbordes, targets ≥ 28 px, depósito/retiro/transferencia reales, CRUD de métodos de pago, validaciones y error del servidor; `tsc`, lint, 64/64 tests y build OK.
- **Móvil 2 · Mercancía y listas completas**: `/movil2/mercancia` tiene botón de retorno al menú principal solo en la pantalla inicial. Las listas dentro de contenedores con scroll ya no se recortan: `.m2-card--flat` no se encoge (`flex: 0 0 auto`), así el detalle de cuenta muestra y permite desplazar **todos** los movimientos del periodo (antes se veían solo los primeros ~4, sin scroll) y el conteo del periodo es visible. Verificado 36/36 en 320/390/430 px.
- **Móvil 2 · Retorno de cuentas**: la flecha del detalle de una cuenta bancaria vuelve a la lista de cuentas (`/movil2/cuentas/bancos`), no al hub; `AccountsFrame` acepta `backTo`/`backLabel` y el resto de pantallas conserva su retorno a Cuentas.
- **Publicación**: fase 5 subida a `frenyer/main` (`df765a3`); `origin` no se tocó. Commit y push solo con orden explícita.
