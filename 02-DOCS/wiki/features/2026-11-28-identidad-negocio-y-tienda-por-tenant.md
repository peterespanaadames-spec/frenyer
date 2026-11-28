# 2026-11-28 — Identidad del negocio y tienda por tenant

Cambios manuales del usuario, revisados y verificados. El objetivo fue que cada organización
tenga su propia identidad fiscal, su logo/favicon y su tienda pública aislada, y que el sistema
arranque en el login.

## Rutas

| Ruta | Qué carga |
| --- | --- |
| `/` | Login (vista de bienvenida) |
| `/login` | Login (formulario) |
| `/registro` | Registro (crear espacio de trabajo) |
| `/tienda` | Tienda legacy de la organización por defecto |
| `/tienda/:slug` | Tienda pública de la organización con ese slug |

`ProtectedRoute` manda a `/login` cuando el rol no es interno o no tiene permiso (antes `/`).
Los accesos a la tienda desde `Sidebar`, `DashboardLayout` y `MobileMoreSheet` usan
`/tienda/{slug}` resuelto con `getStoreSlug()`.

## Identidad del negocio

- `src/lib/businessProfile.ts`
  - `DEFAULT_BUSINESS_PROFILE` (Shop Frenyer, `J-00000000-1`, Barinas, `+584120000000`).
  - `getBusinessProfile(organizationId)` / `saveBusinessProfile(profile, organizationId)`
    guardan en `localStorage` con clave `frenyer_business_profile_<orgId>`.
  - `slugify` y `getStoreSlug(activeOrgSlug)` resuelven el slug de la tienda.
  - `withBusinessDefaults` completa solo campos vacíos.
  - `applyBrandingToDocument` actualiza `<title>` y `<link rel="icon">`.
  - `uploadBusinessAsset(kind, file)` envía la imagen en base64 a la API.
- `src/modules/alma/pages/Config.tsx`
  - Formulario «Identidad y datos fiscales» con validación inline (nombre, RIF, correo,
    dirección, teléfono y WhatsApp).
  - Carga, reemplazo y eliminación de logo (PNG/JPG/WEBP, 2 MB) y favicon (PNG/JPG/ICO/SVG/WEBP,
    512 KB, cuadrado).
  - Sincroniza `Sidebar`, `DashboardLayout`, `MobileHeader`, comprobantes y tienda pública con el
    evento `frenyer:business-profile-updated`.

## API

- `POST /api/business-profile/upload`
  - Valida MIME y tamaño, sube a Supabase Storage en `tenant-assets/<orgId>/...` y, si Storage no
    está disponible, guarda en `data/tenant-assets/<orgId>/`.
  - Expone el respaldo local en `GET /api/public/tenant-assets/:orgId/:fileName` con validación de
    ruta (sin salir del directorio base) y caché inmutable.
- `PUT /api/business-profile`
  - Valida nombre (≥2), RIF (`J/V/G/P/E` + 7–9 dígitos), correo, dirección, teléfono, WhatsApp y
    URLs de logo/favicon (http(s), ruta pública o `data:image/...`).
  - Mantiene el respaldo para esquemas sin las columnas extendidas (aviso, no error).
- `GET /api/public/config` y `GET /api/public/config/:slug`
  - Devuelven `organizationId`, `slug`, nombre, RIF, contacto, dirección, eslogan, logo, favicon,
    tasa BCV y **sucursales reales** de la organización.
  - Sin slug usan la organización por defecto; con slug inexistente responden 404.
- `GET /api/public/organization/:slug` y `GET /api/public/products/:slug`
  - `findOrganizationBySlug` busca por slug exacto, slug normalizado y nombre normalizado;
    `tienda-demo` y `shop-frenyer` apuntan a la organización por defecto.
  - Los productos se filtran siempre por `organization_id`.
- `POST /api/orders`
  - Resuelve la organización por sesión → `store_slug` → `organization_id` → organización por
    defecto, y valida/descuenta stock solo dentro de esa organización.

## Tienda y shell

- `src/modules/shop/pages/ShopPage.tsx`: perfil 100% configurable (logo con fallback a iniciales,
  hero, metadatos, WhatsApp y footer), carrito aislado por slug (`frenyer_shop_cart_<slug>`) y
  envío de `store_slug`/`organization_id` al crear el pedido.
- `src/app/ExitGuard.tsx`: cuenta unidades de todos los carritos `frenyer_shop_cart*`.
- `src/components/mobile/MobileHeader.tsx`: logo/nombre del tenant activo.
- `src/modules/shop/components/OrderTrackerModal.tsx`: acepta `businessProfile` de la tienda activa.

## Verificación ejecutada

- `npm run build` → correcto.
- `npm run lint` → sin avisos.
- `npm run test -- --run` → 13/13.
- `npm run audit:tenant` → sin fugas nuevas (3 avisos conocidos de organizaciones y
  `shop_customers`).
- Navegador: `/` y `/registro` renderizan; welcome → login y welcome → registro; validación nativa
  de campos obligatorios; `/tienda/tienda-demo` carga 148 productos y título con la marca;
  `/tienda` legacy carga la organización por defecto; `/api/public/config/tienda-demo` responde
  200 y un slug inexistente 404.

## Pendientes detectados

1. Tras login/registro, los roles no internos navegan a `/`, que ahora es el login: no llegan a la
   tienda. Antes `/` era la tienda.
2. `/tienda/:slug` con un slug inexistente muestra una tienda genérica vacía en vez de
   «tienda no encontrada».
3. `POST /api/orders` acepta `organization_id` del cuerpo y cae en la organización por defecto
   cuando no hay sesión ni slug; lo recomendable es exigir `store_slug`.
4. `.env.example` conserva marcadores `<TOOL>_API_KEY`, `<TOOL>_API_SECRET` y `<TOOL>_ENV` que
   ningún código usa.
5. `MobileHeader` muestra el nombre del negocio sin truncar: un nombre largo parte la cabecera en
   varias líneas.
