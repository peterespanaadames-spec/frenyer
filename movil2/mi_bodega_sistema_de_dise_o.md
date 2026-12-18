---
name: "Mi Bodega"
description: "Sistema de diseño de alto contraste, tipografía hiperlegible y controles táctiles amplios para dueños de bodegas y abastos de barrio."
---

## Overview

**Mi Bodega** es un sistema de diseño pensado para la operación rápida y sin errores de un abasto o bodega de barrio, optimizado especialmente para personas mayores o con poca experiencia tecnológica. La interfaz prioriza la legibilidad extrema, la claridad inmediata y la precisión táctil sobre cualquier adorno visual.

El estilo combina **Alto Contraste** y **Bordes Marcados** sobre fondos gris suave (`#F4F4F5`) con tarjetas blancas limpias (`#FFFFFF`) y texto oscuro profundo (`#141414`). Cada acción principal ocupa su propio bloque rectangular amplio, usando **amarillo** (`#F2EF3F`), **negro** (`#18181B`) y **rojo** (`#D93829`) para alertas y confirmaciones de valor.

## Colors

La paleta usa **fondos gris suave** (`#F4F4F5`) con tarjetas blancas (`#FFFFFF`), texto negro carbón (`#141414`), **botones amarillos** (`#F2EF3F` con texto `#141414`) y **negros** (`#18181B` con texto `#FFFFFF`), y **rojo** (`#D93829`) reservado para alertas, fiaos, gastos y confirmaciones de valor.

- **Primary (Amarillo Bodega):** Color protagonista para botones principales de acción (`#F2EF3F`), con texto `#141414`.
- **Secondary / Error (Rojo Alerta):** Para alertas, fiaos, gastos y confirmaciones de valor (`#D93829`).
- **Tertiary & Navy Action (Negro Sólido):** Para botones secundarios, inventario, cuentas y pestañas activas (`#18181B` con texto `#FFFFFF`).

```yaml
colors:
  navy-action: "#18181B"
  on-navy-action: "#FFFFFF"
  green-action: "#60F018"
  on-green-action: "#141414"
  light:
    primary: "#F2EF3F"
    on-primary: "#141414"
    primary-container: "#FEF9C3"
    on-primary-container: "#141414"
    secondary: "#D93829"
    on-secondary: "#FFFFFF"
    secondary-container: "#FEE2E2"
    on-secondary-container: "#7F1D1D"
    tertiary: "#18181B"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#E4E4E7"
    on-tertiary-container: "#141414"
    error: "#D93829"
    on-error: "#FFFFFF"
    error-container: "#FEE2E2"
    on-error-container: "#7F1D1D"
    background: "#F4F4F5"
    on-background: "#141414"
    surface: "#F4F4F5"
    surface-dim: "#E4E4E7"
    surface-bright: "#FFFFFF"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#FEFCE8"
    surface-container: "#E4E4E7"
    surface-container-high: "#D4D4D8"
    surface-container-highest: "#A1A1AA"
    on-surface: "#141414"
    surface-variant: "#E4E4E7"
    on-surface-variant: "#3F3F46"
    outline: "#71717A"
    outline-variant: "#D4D4D8"
    inverse-surface: "#18181B"
    inverse-on-surface: "#FFFFFF"
    inverse-primary: "#F2EF3F"
  dark:
    primary: "#F7E835"
    on-primary: "#141414"
    primary-container: "#CA8A04"
    on-primary-container: "#30302C"
    secondary: "#FCA5A5"
    on-secondary: "#7F1D1D"
    secondary-container: "#991B1B"
    on-secondary-container: "#FEE2E2"
    tertiary: "#FCD34D"
    on-tertiary: "#451A03"
    tertiary-container: "#92400E"
    on-tertiary-container: "#FEF3C7"
    error: "#FCA5A5"
    on-error: "#7F1D1D"
    error-container: "#991B1B"
    on-error-container: "#FEE2E2"
    background: "#111827"
    on-background: "#F9FAFB"
    surface: "#111827"
    surface-dim: "#111827"
    surface-bright: "#1F2937"
    surface-container-lowest: "#0B0F19"
    surface-container-low: "#1F2937"
    surface-container: "#263042"
    surface-container-high: "#374151"
    surface-container-highest: "#4B5563"
    on-surface: "#F9FAFB"
    surface-variant: "#374151"
    on-surface-variant: "#D1D5DB"
    outline: "#9CA3AF"
    outline-variant: "#374151"
    inverse-surface: "#F9FAFB"
    inverse-on-surface: "#1F2937"
    inverse-primary: "#F7E835"
```

## Typography

Se utiliza **Atkinson Hyperlegible Next** para titulares, cifras numéricas y etiquetas de botones por su máxima diferenciación entre caracteres similares y lectura clara a distancia. **Varela Round** acompaña los textos de apoyo con formas abiertas y amables, mientras que **Source Code Pro** se reserva para códigos o referencias numéricas técnicas cuando sea necesario. Todas las cifras monetarias y tasas usan números tabulares (`tabular-nums`).

```yaml
typography:
  display-lg:
    fontFamily: "Atkinson Hyperlegible Next"
    fontSize: 40px
    fontWeight: 700
    lineHeight: 46px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Atkinson Hyperlegible Next"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 38px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Atkinson Hyperlegible Next"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 34px
    letterSpacing: 0px
  headline-md:
    fontFamily: "Atkinson Hyperlegible Next"
    fontSize: 24px
    fontWeight: 700
    lineHeight: 30px
    letterSpacing: 0px
  title-lg:
    fontFamily: "Atkinson Hyperlegible Next"
    fontSize: 20px
    fontWeight: 700
    lineHeight: 26px
    letterSpacing: 0.2px
  body-lg:
    fontFamily: "Varela Round"
    fontSize: 18px
    fontWeight: 400
    lineHeight: 26px
    letterSpacing: 0px
  body-md:
    fontFamily: "Varela Round"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Atkinson Hyperlegible Next"
    fontSize: 18px
    fontWeight: 700
    lineHeight: 22px
    letterSpacing: 0.4px
  label-md:
    fontFamily: "Atkinson Hyperlegible Next"
    fontSize: 15px
    fontWeight: 700
    lineHeight: 20px
    letterSpacing: 0.3px
  mono-md:
    fontFamily: "Source Code Pro"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
```

## Layout & Spacing

El diseño sigue una **cuadrícula fluida de una sola columna** pensada para pantallas móviles (`390px`), con márgenes laterales generosos (`16px`) y separación amplia (`16px` a `20px`) entre bloques táctiles para evitar pulsaciones erróneas. La altura mínima de cualquier botón principal es de `84px`, y los controles secundarios superan los `52px` de alto.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 20px
  gutter-xl: 24px
  section: 32px
  page-margin: 16px
```

## Elevation & Depth

Se adopta una estrategia de **Bordes Marcados y Superficies Planas** sin desenfoques (`no backdrop-blur`) ni sombras difusas complejas. La jerarquía se comunica mediante contrastes de color sólidos y bordes nítidos de `2px` (`border-2`) que delimitan claramente dónde empieza y termina cada zona táctil.

## Shapes

Las esquinas son firmes pero amigables (`12px` a `16px`), facilitando el reconocimiento de botones y tarjetas sin perder estructura.

```yaml
rounded:
  sm: 6px
  DEFAULT: 12px
  md: 12px
  lg: 16px
  xl: 20px
  full: 9999px
```

## Motion & Micro-interaction

Las transiciones son rápidas y directas, con retroalimentación inmediata al tacto (`active:scale-[0.98]`) para confirmar que el botón fue presionado. No hay animaciones decorativas ni bucles continuos.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 200ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

El tono es **cercano, directo y cotidiano**, usando el vocabulario natural de una bodega de barrio ("Vender", "Fiaos", "Mercancía", "Cuentas del día", "Tasa del día"). Las etiquetas de acción principales van en **MAYÚSCULAS** y negrita para máxima legibilidad; los botones de apoyo usan mayúscula inicial clara. Nunca se muestran menús ocultos, abreviaturas confusas ni jerga técnica.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
