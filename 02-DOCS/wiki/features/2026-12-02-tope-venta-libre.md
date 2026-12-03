# Venta Libre: tope de 12 unidades

- Fecha: 2026-12-02
- Estado: terminado
- Módulo: `src/modules/sales/pages/Sales.tsx` (POS)

## Qué se pidió

Al crear un ítem de **Venta Libre** en el POS, la cantidad máxima debía ser 12,
salvo que el usuario escriba otra cantidad a mano.

## Decisión

El tope aplica solo a los botones **+** (incremento automático):

- En el modal de Venta Libre, `+` sube hasta 12 y se detiene.
- En el carrito, `+` sube hasta 12 para los ítems de venta libre.
- Una cantidad escrita a mano (input o carrito) **se respeta**: puede ser mayor
  que 12 y no se recorta.
- Si la cantidad escrita ya supera 12, pulsar `+` no la cambia (antes el
  `Math.min` la bajaba a 12: corregido).

La cantidad manual nunca se pierde ni se reduce sola: el límite es una ayuda
para el flujo rápido, no una restricción de negocio.

## Implementación

- Constante `FREE_ITEM_MAX_QTY = 12`.
- Helper `isFreeItem(item)`: ítem de venta libre = `stock >= 9999` o SKU `VL-…`.
- `updateQuantity`: bloquea el incremento cuando el ítem es libre y ya está en 12
  o más; muestra aviso «La cantidad máxima por defecto en Venta Libre es 12…».
- Modal: el `+` no supera 12 ni reduce un valor escrito mayor; el input no tiene
  atributo `max`; texto de ayuda explica el tope.
- El carrito muestra un `title` distinto para ítems libres.

## Verificación

- [x] Modal: 15 clics en `+` → 12 (no pasa).
- [x] Modal: escribir 20 → se queda en 20; `+` no lo cambia; `-` baja a 19.
- [x] Carrito: ítem libre en 11 → `+` = 12 → `+` sigue en 12.
- [x] Carrito: escribir 20 y salir del campo → se mantiene 20.
- [x] Modal a 288 px de ancho (equivalente a móvil de 320 px): sin desbordes
      (`scrollWidth == clientWidth`, input de 146 px).
- [x] `npm run build`, `npm run lint`, `npm run test` (13/13).
- [x] El producto temporal creado por la prueba se eliminó: la organización
      quedó con sus productos reales.

## Siguiente

Nada pendiente en esta función. Si el negocio quiere un límite duro (que no se
pueda facturar más de 12 aunque se escriba a mano), es un cambio de regla y
requiere decisión del dueño del proceso.
