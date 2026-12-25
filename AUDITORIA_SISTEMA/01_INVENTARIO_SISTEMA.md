# 01 - Inventario completo del sistema

## 1. Lenguajes y runtime
- TypeScript/JavaScript (ESM, `"type": "module"`). `package.json`.
- SQL PostgreSQL/Supabase (migraciones en `supabase/migrations`).
- HTML/CSS (Vite/React/Tailwind importado en `globals.css` según AGENTS).

## 2. Frameworks y librerías principales
- Frontend: React 19, React DOM 19, React Router DOM 7, Vite 6, Tailwind (vía proyecto), Lucide React, Recharts.
- Backend: Node + Express 5, CORS, Supabase JS (`@supabase/supabase-js`).
- Utilidades: `xlsx`, `jspdf`, `html2canvas`, `qrcode`, `zxing-wasm`.
- Testing/lint: Vitest, Playwright, ESLint, TypeScript.

## 3. Arquitectura identificada
- Monolito modular en un solo repo.
- Frontend SPA (React/Vite) servido por Express en desarrollo (`vite.middlewares`) y estático en producción (`dist`).
- Backend API en `api/server.ts` (archivo único, ~13.021 líneas, ~150 rutas). Entrada local `server.ts` reexporta `api/server.ts`; entrada serverless `api/index.ts`.
- Persistencia principal: Supabase/PostgreSQL vía REST/PostgREST y cliente `@supabase/supabase-js`.
- Persistencia local de respaldo (JSON en `DATA_DIR`): usuarios, movimientos bancarios, métodos de pago, cuentas bancarias, CxC, ventas, pedidos, cotizaciones, facturas estacionadas, historial de tasas, auditoría auth, etc. (`api/server.ts:57-111`, 3606+).
- Despliegue previsto: Vercel (`vercel.json` rewrite `/api/(.*)` -> `/api`).

## 4. Backend (superficie)
- Auth/sesión: `/api/auth/*` (login, OTP, register, session, change-password, recovery, logout, google oauth callback, local-login, organizations). `api/server.ts:12645-14195`.
- Administración: `/api/users*`, `/api/admin/users/*`, `/api/backup`. `7058-7635`, `14046-14195`.
- Catálogo/tienda pública: `/api/public/*`, `/api/products` (mixto), `/api/product-images`, `/api/orders` POST público y `/api/orders/track/:query`. `1997-2055`, `2037-2055`, `2921-3215`, `3411-3615`, `4096-4181`.
- Ventas/POS: `/api/sales*`, `/api/sale-items`, `/api/parked-invoices`, `/api/verify/sale/:id`, `/api/public/receipt/:id`, `/api/public/sale-receipts/*`. `8092-9441`.
- Cotizaciones: `/api/quotes*` CRUD + convert + migration-sql. `4399-5207`.
- Finanzas/bancos: `/api/bank-accounts`, `/api/payment-methods`, `/api/bank-movements`, `/api/bank-transfers`, `/api/dashboard/summary`. `5208-6197`, `11213-11437`.
- CxC/anticipos: `/api/accounts-receivable*`, `/api/customer-advances*`, `/api/receipts*`. `9442-10764`.
- CxP/compras/proveedores/gastos: `/api/accounts-payable*`, `/api/purchases`, `/api/suppliers*`, `/api/expenses*`, `/api/expense-categories`. `6198-8070`, `11199-12050`.
- Inventario: `/api/inventory/movements`, `/api/inventory/adjustments`, `/api/products/:sku/stock`. `2421-2876`.
- Configuración: `/api/business-profile*`, `/api/print-settings*`, `/api/branches*`, `/api/supabase/status`, `/api/supabase/migrations-bundle`. `6524-6700`, `10765-11198`, `12055-12118`.
- Utilidades/riesgo: `/api/bcv/rates`, `/api/bcv/rates/manual`, `/api/exchange-rates/history`, `/api/reports/process-transactions`, `/api/cedula-lookup`, `/api/debug/*`. `1252-1700`, `5541-5587`.

## 5. Frontend (módulos/rutas)
Módulos observados en `src/modules/`: `accounts-receivable`, `alma`, `customers`, `finance`, `inventory`, `mobile2`, `sales`, `shop`.
- Ventas: `Sales.tsx`, `Quotes.tsx`, `Orders.tsx`, `SalesReport.tsx`, `SaleDetailPage.tsx`.
- Inventario: `Inventory.tsx`, `InternalPurchases.tsx`, `Movements.tsx`, `DailyInventoryReport.tsx`.
- Finanzas: `BankAccounts.tsx`, `AccountsPayable.tsx`, `Expenses.tsx`, `Cash.tsx`, `AccountsReport.tsx`, `CompanyHealth.tsx`, `ProfitLoss.tsx`, `OperationReceiptsPage.tsx`.
- CxC: `Accounts.tsx`, `CustomerAdvancesPanel.tsx`.
- Clientes/proveedores: `Customers.tsx`, `Suppliers.tsx`, `Marketing.tsx`.
- Tienda pública: `ShopPage.tsx`, `CustomerPortal.tsx`.
- Auth: `LoginPage.tsx`, `RegisterPage.tsx`, `Recovery*.tsx`, `ForcePasswordChangePage.tsx`.

## 6. Base de datos / migraciones
- 54 migraciones `0001` a `0051` (con colisión de numeración: dos `0016_*` y dos `0028_*`).
- `supabase/schema_completo.sql` presente.
- Migración huérfana: `workspace/supabase/migrations/0019_auto_deduct_inventory_stock.sql` (fuera de `supabase/migrations`).
- Tablas de negocio visibles en migraciones: organizations, profiles, organization_members, branches, products, customers, sales, sale_items, bank_accounts, payments, accounts_receivable, receivable_payments, exchange_rates, audit_logs, bank_movements, payment_methods, suppliers, accounts_payable, payable_payments, purchases, purchase_items, expenses, expense_categories, expense_payments, inventory_movements, orders, order_items, shop_customers, customer_wishlist, customer_orders, parked_invoices, print_settings, app_sessions, customer_advances, customer_advance_movements, operation_receipts.
- RPCs/funciones: `is_org_member`, `is_org_writer`, `record_bank_movement`, `record_bank_transfer`, `create_quote`, `convert_quote_to_invoice`, `reject_quote`, `record_internal_purchase`, `create_payable_with_initial_payment`, `record_payable_payment`, `customer_advance_*`, `get_my_role`, `handle_new_user`, `provision_new_auth_user_organization`, `generate_org_slug`, `sync_product_stock_base`, `measure_type_from_unit`, `frenyer_protect_sale_integrity`.

## 7. Integraciones externas / servicios
- Supabase (Auth + PostgREST + Storage + RPC).
- BCV (`https://www.bcv.org.ve/glosario/cambio-oficial`) con fallback `ve.dolarapi.com`. `api/server.ts:1252-1430`.
- Consulta de cédula `api.cedula.com.ve` (usa créditos del negocio). `api/server.ts:1560-1700+`.
- Google OAuth (flujo `/api/auth/google*`).
- WhatsApp/links públicos de recibo/seguimiento (generación de URL pública).

## 8. Autenticación, autorización y seguridad
- Sesión por cookie `frenyer_session` (httpOnly), modo Supabase y modo local. `api/server.ts` (middleware/auth helpers).
- RBAC por rol en servidor (`adminFamilyRoles`, `gerenteOnlyPrefixes`, `staffRestrictedPrefixes`, `clienteReadableApi`) y frontend (`ProtectedRoute`, `DashboardLayout`).
- RLS: migración 0032 habilita RLS en todas las tablas y elimina políticas; revoca acceso anon/authenticated. Modelo efectivo depende de service role.

## 9. Pruebas existentes (no ejecutadas)
- `src/lib/accounts/advances.test.ts`
- `src/lib/auth/otp.test.ts`
- `src/lib/auth/recovery.test.ts`
- `src/lib/barcode/codeMatching.test.ts`
- `src/lib/inventory/measure.test.ts`
- `src/lib/inventory/productSpreadsheet.test.ts`
- `src/lib/sales/totals.test.ts`
- `src/lib/imageCompression.test.ts`
- `src/lib/paymentReminder.test.ts`
- `src/lib/reportUtils.test.ts`
- `src/lib/serverlessImports.test.ts`

Cobertura observada: utilidades puntuales. No se observan tests de integración API/DB, concurrencia, RBAC end-to-end, ni pruebas financieras transaccionales.

## 10. Configuración/producción
- `vercel.json` presente.
- `server.ts` arranca Vite en dev y sirve `dist` en producción.
- Variables esperadas por código: Supabase URL/keys/service role, CORS origins, Google OAuth, Cedula API, data dir, debug logs.
- No se inspeccionaron valores de secretos (`.env.local` no leído).
