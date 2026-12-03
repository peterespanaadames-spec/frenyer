---
author: peterespanaadames-spec
branch: main
status: done
---

# Datos reales desde Supabase (sin simulación)

## Intent

Ningún usuario debe ver datos inventados, de demostración o guardados fuera de
Supabase presentados como si fueran reales. Toda pantalla del ERP debe mostrar
filas que existen en la base de datos de Supabase, bajo el `organization_id`
activo de la sesión.

Por qué importa: un saldo, stock o factura que aparece en pantalla y no existe
en Supabase rompe la confianza del negocio y contamina los reportes financieros.

## Scope

**Incluido:**

- `GET /api/products` sin sesión: hoy devuelve productos de TODAS las
  organizaciones a la vez (fuga cross-tenant). Debe limitarse al catálogo
  demo o devolver vacío.
- Catálogo `DEFAULT_CATALOG_PRODUCTS` como respaldo en `/api/products`,
  `/api/public/products` y `/api/dashboard/summary`.
- Registros fabricados en el POS (`Sales.tsx`): `mov-<timestamp>` inventado
  cuando falla el alta del movimiento bancario.
- Persistencia local en `localStorage` que se mezcla con filas de Supabase
  (`frenyer_local_sales`, `frenyer_local_cxc`, `frenyer_local_purchases`,
  `frenyer_local_payables`, `frenyer_local_suppliers`).
- Persistencia en archivo del servidor (`DATA_DIR/*.json`) usada como respaldo
  de lectura en endpoints de ventas, gastos y cotizaciones.

**No incluido:**

- El mockup del login (`LoginPage.tsx`): es una vista de presentación, no
  presenta datos de negocio.
- `tienda-demo` en `findOrganizationBySlug`: es una organización real marcada
  con `is_demo = true` en la base.
- Cambios en RLS de PostgreSQL (la migración 0032 ya cerró el acceso público;
  requiere ejecución manual en Supabase y está fuera de este alcance).

## Checklist

- [x] **C1** — `GET /api/products` sin sesión no devuelve productos de otros
      inquilinos. *Prueba:* `curl localhost:3000/api/products` sin cookie y
      verificar que no aparecen `organization_id` ajenos.
- [x] **C2** — Ningún endpoint devuelve `DEFAULT_CATALOG_PRODUCTS` cuando
      Supabase responde lista vacía. *Prueba:* grep de `DEFAULT_CATALOG`
      sin ramas de respuesta activas + lectura de respuestas.
- [x] **C3** — El POS no escribe en `localStorage` movimientos fabricados.
      *Prueba:* lectura de `Sales.tsx` sin bloque `id: 'mov-'` y `npm run test`.
- [x] **C4** — Las listas del ERP no mezclan filas de `localStorage` con filas
      de Supabase. *Prueba:* grep de `frenyer_local_` en rutas de lectura +
      verificación en navegador.
- [x] **C5** — `npm run build` y `npm run lint` sin errores.
- [x] **C6** — Verificación en navegador sin desbordes horizontales.

## Evidence

- **C1** — `GET /api/products` sin cookie: 11 filas, una sola organización
  (`00000000-0000-0000-0000-000000000001`). Antes devolvía filas de
  `7b950c73…` y `932bab90…` mezcladas.
- **C2** — `grep DEFAULT_CATALOG` en `api/server.ts` → 0 coincidencias (la
  constante de 152 líneas se eliminó). `GET /api/products/MOT-0001` (SKU que
  solo existía en el catálogo inventado) → **404**. `/api/public/products`
  devuelve las mismas 11 filas reales de la org demo.
- **C3** — `grep "id: 'mov-|frenyer_local_bank_movements"` en `src/` → 0
  coincidencias. `npm run test` → 13/13.
- **C4** — `fetchSuppliersFromSupabase`, `fetchQuotesFromSupabase`,
  `fetchPurchasesFromSupabase` y `fetchInventoryMovementsFromSupabase` ya no
  fusionan `localStorage`; se eliminó la consulta de proveedores sin
  `organization_id` (fuga entre inquilinos).
- **C5** — `npm run build` OK (2.06 s), `npm run lint` sin salida.
- **C6** — Medido en navegador a 1296×886: 4 columnas de 147×98 px, 13
  tarjetas, `scrollWidth == clientWidth`. El tramo móvil conserva su bloque
  `@media (max-width:767px)` (2 columnas) y el nuevo bloque arranca en 768 px,
  por lo que no se solapan.

## Next

Pendiente fuera de este alcance: aplicar `0032_enable_rls_security.sql` en
Supabase y revisar los respaldos en archivo (`DATA_DIR/*.json`) que aún usan
los endpoints de usuarios, sedes y caja cuando Supabase falla.
