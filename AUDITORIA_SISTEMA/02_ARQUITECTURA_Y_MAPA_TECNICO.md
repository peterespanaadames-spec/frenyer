# 02 - Arquitectura y mapa técnico

## Arquitectura observada

```text
Navegador (React 19 + Vite + Router)
  ├─ AuthContext / ProtectedRoute / DashboardLayout
  ├─ Módulos: sales, inventory, finance, accounts-receivable, customers, shop, alma, mobile2
  └─ Llamadas HTTP fetch(credentials: include) /api/*
        │
        ▼
Express monolito (api/server.ts, ~13k líneas)
  ├─ CORS + JSON parser + trust proxy
  ├─ resolveRequestSession/authenticateSupabaseRequest (RBAC)
  ├─ Handlers de negocio (ventas, bancos, CxC/CxP, compras, gastos, reportes)
  ├─ Integraciones: BCV scrape + DolarAPI + Cedula API + Google OAuth
  ├─ Persistencia local JSON (DATA_DIR)
  └─ Supabase: Auth admin client + REST/PostgREST + Storage + RPC
        │
        ▼
Supabase/PostgreSQL
  ├─ Tablas de negocio
  ├─ RPCs transaccionales (bancos/compras/CxP/anticipos/cotizaciones)
  ├─ Triggers (integridad ventas, stock base)
  └─ RLS habilitado por migración 0032 (sin políticas; acceso por service role)
```

## Componentes clave
- `server.ts`: arranque local, Vite middleware en dev, estático en prod.
- `api/index.ts`: entrada serverless.
- `api/server.ts`: casi toda la lógica de API/negocio.
- `src/app/router/index.tsx`: rutas frontend.
- `src/lib/supabase/db.ts`: capa cliente hacia `/api`.
- `src/lib/currency.ts`: utilidades de tasa/moneda en cliente.

## Flujos críticos

### Venta POS
UI Sales -> POST `/api/sales` -> valida stock -> inserta `sales` -> inserta `sale_items` -> inserta `payments` -> descuenta `products.stock/_base` -> inserta `inventory_movements` -> crea/actualiza CxC si crédito -> responde warnings.  
**Riesgo:** no atómico.

### Tasa BCV
GET `/api/bcv/rates` -> scrape BCV o DolarAPI fallback -> cache/memoria `lastCertifiedRate`.  
POST `/api/bcv/rates/manual` -> guarda en `exchange_rates`.  
`resolveTransactionRate()` usado en operaciones; si falta tasa lanza `RATE_UNAVAILABLE`.

### Movimiento bancario
POST `/api/bank-movements` -> RPC `record_bank_movement` o fallback manual (PATCH saldo + INSERT movimiento) -> guarda JSON local.

### Anticipo cliente
POST `/api/customer-advances` -> RPC `customer_advance_create` (SQL transaccional, actualiza banco y crea movimiento). Buen patrón.

### Compra interna
POST `/api/purchases` -> RPC `record_internal_purchase` (según migración) / lógica servidor. Validar ruta efectiva.

## Dependencias externas
- Supabase (crítica).
- BCV y DolarAPI (tasas).
- Cedula.com.ve (autocompletado).
- Google OAuth.

## Superficie pública/no autenticada (observada)
- `/api/bcv/rates` GET.
- `/api/supabase/status` GET.
- `/api/reports/process-transactions` POST (no auth).
- `/api/cedula-lookup` GET (sin auth, rate limited).
- `/api/public/*` (config, products, organization, assets, receipts).
- `/api/orders` POST y `/api/orders/track/:query` GET.
- `/api/verify/sale/:id` GET.
- `/api/auth/*` (esperado).

## Principales brechas de arquitectura
- Backend monolítico de 13k líneas: alto riesgo de regresión.
- Lógica financiera crítica en handlers Node en vez de transacciones SQL uniformes.
- Doble persistencia (Supabase + JSON local) sin reconciliación.
- RLS no utilizable por clientes anon/authenticated; seguridad en capa app.
- Documentación desalineada con implementación.