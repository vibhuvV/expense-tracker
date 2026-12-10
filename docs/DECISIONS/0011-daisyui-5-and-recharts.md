# ADR-0011 · daisyUI 5 on Tailwind CSS 4, Recharts for charts

_Status: accepted (2026-12-11)_

## Context
A calm, mobile-first, accessible UI with light and dark themes and a handful of charts.

## Decision
Tailwind CSS 4 + daisyUI 5 (`@plugin "daisyui"`) with two custom themes (light, dark), lucide-react for icons, Recharts 3 for charts with colours bound to daisyUI CSS variables.

## Why
daisyUI provides accessible, themeable components (dialog, drawer, toast, progress) without shipping a component-library runtime. Recharts is declarative React and is themed through CSS, so charts follow the light/dark switch automatically.

## Alternatives rejected
- Chart.js: imperative canvas API, needs a hand-written React wrapper and manual theme sync.
- shadcn/ui: more code to own, and only primitives.
- Hand-written CSS: slow and inconsistent.

## Consequences
- Charts render only after mount (a `ClientOnly` boundary) to avoid SSR and hydration mismatches.
- Every chart has a visually hidden table or text summary for screen readers.
- The theme choice is persisted and applied before first paint to avoid a flash.
