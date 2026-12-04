# APPNEST 2.0 — Design system & UX specification

**Stage:** 2/10  
**Design direction:** FIELD NOTES  
**Implemented on:** `feat/appnest-stable-api`  
**Scope:** Mini App consumer experience, course catalogue, developer workspace and admin control room.

## 1. Visual concept

FIELD NOTES treats APPNEST as a curated software journal rather than a generic neon app store. The interface uses editorial typography, quiet surfaces, compact metadata and confident green actions. The visual identity is intentionally independent of the previous purple-on-black UI.

- Primary canvas: warm mineral paper.
- Main surfaces: warm white cards with fine sage-grey borders.
- Primary action: deep forest green.
- Secondary signal: restrained burnt coral.
- Typography: Inter/system sans for navigation and UI; Georgia italic only for selected editorial display phrases.
- Geometry: 12–18px controls/cards, 26–34px hero surfaces; consistent 4px spacing rhythm.
- No gradients as a substitute for hierarchy; gradients are limited to decorative hero art.

## 2. Color tokens

| Token | Light | Purpose |
|---|---|---|
| `--canvas` | `#f4f2eb` | App background |
| `--paper` | `#fffefa` | Cards, sheets, controls |
| `--paper-2` | `#eeece3` | Secondary surfaces |
| `--ink` | `#17231d` | Primary text |
| `--ink-2` | `#31443a` | Secondary headings |
| `--muted` | `#69766d` | Supporting copy |
| `--line` | `#dcded4` | Borders |
| `--brand` | `#176b4a` | Primary action / links |
| `--signal` | `#b34b32` | Accent / alert |
| `--success` | `#247a52` | Confirmed operations |
| `--danger` | `#bd493c` | Errors |

Dark mode uses forest-charcoal surfaces (`#101914`, `#18231c`, `#202d24`), soft ivory text and lighter green/coral action colors. Theme selection is persisted locally and follows Telegram WebApp color scheme or the OS preference until the user chooses manually.

## 3. Type, layout and components

- UI font: Inter with system fallbacks; no dependency on a remote font for basic layout.
- Display hierarchy: large tightly tracked page titles; small uppercase letter-spaced eyebrows; concise metadata.
- Desktop/tablet content width: 820px consumer shell; 980px admin workspace.
- Mobile gutters: 16px; desktop gutters: 28px.
- Safe-area support: top/bottom device insets and dynamic viewport-height modal sizing.
- Reusable visual components: brand mark, icon buttons, avatar, search field, category tile, app card, stat card, empty state, skeleton, primary/secondary button, status pill, modal sheet, toast, admin tabs and admin data row.
- Controls have visible keyboard focus and disabled states.

## 4. Screen map

| Screen | Visual treatment / key UX |
|---|---|
| Home | Editorial welcome panel, discovery CTA, featured collection, search, interest tiles, curated app sections |
| Catalog | Clear title, search, category/sort controls, live result caption, responsive app-card grid, load-more and empty state |
| App details | Clear back action, app hero/details, metadata and action hierarchy using existing detail renderer |
| Favorites | Personal collection layout and actionable empty state |
| Profile | Member identity, activity stats, developer workspace and membership offer grouped into clear surfaces |
| Courses | Separate Academy listing; course title, summary, details disclosure, language/level, price and enrollment/payment action |
| History / notifications | Consistent page heading, readable rows, meaningful empty states |
| Admin | Separate wider control-room layout, four-up KPI row, horizontal section tabs, white data surfaces and distinct action styling |
| Modal / feedback | Bottom sheet, clear close affordance, success/error toasts and reduced-motion-safe transitions |

The stage deliberately preserves existing page IDs, data attributes, API calls, forms and delegated click handlers. Styling is layered through `design-system.css`; no route or business rule is replaced by the visual refresh.

## 5. Motion language

- Page entry: short 340ms opacity/vertical settle.
- Hover/press: subtle lift or scale, never essential to communicate state.
- Loading: low-contrast shimmer and compact spinner.
- Success: green toast with check indicator and Telegram success haptic where existing payment code already provides it.
- Error: red-accent toast with alert marker; errors remain readable without motion.
- Utility classes: `.success-pulse`, `.error-shake`, `.is-loading`.
- `prefers-reduced-motion: reduce` disables nonessential animation and smooth scrolling.

The existing Stars invoice and server-confirmation logic remains the source of truth. The visual layer only decorates the existing confirmation/cancel/error feedback; it does not grant access based on client-side animation.

## 6. Responsive and Telegram WebView behavior

- Mobile breakpoints collapse course cards and admin forms to one column.
- Bottom navigation floats above the safe-area inset.
- Modal sheets use `dvh` sizing and safe-area padding.
- Telegram `themeChanged` is observed; a manual theme preference takes precedence.
- Theme toggle updates browser `theme-color` and has an accessible label/pressed state.
- Buttons retain native touch behavior and avoid relying on hover for essential actions.

## 7. Accessibility and performance checks

- Primary green on light paper: contrast ratio approximately 6.4:1.
- Supporting copy `#69766d` on paper: approximately 4.7:1.
- Burnt coral text accent `#b34b32` on warm paper: approximately 4.7:1.
- Dark-mode action/text colors were checked against dark surfaces; primary green and coral are high contrast.
- Focus-visible outline is 3px and uses the coral accent.
- Empty, loading, disabled, success and error states remain text-based and do not depend on color alone.
- Animation is CSS-only and respects reduced-motion settings; no new runtime or build dependency was added.

## 8. Files changed

- `miniapp/design-system.css` — full token and component layer, responsive rules, dark theme, motion and admin/course surfaces.
- `miniapp/design-system.js` — Telegram/OS-aware theme selection, manual persisted toggle and browser theme-color synchronization.
- `miniapp/index.html` — loads the new design layer and theme control; updates browser chrome color.
- `miniapp/script.js` — classifies existing toast messages into success/error feedback states without changing API or payment semantics.

## 9. Verification boundary

- Static checks: CSS braces balanced; no legacy purple hex palette remains in the new design layer; reduced-motion rule present; theme assets and toggle referenced from HTML.
- GitHub Actions workflow `APPNEST validation` passed for the implementation push. This validates repository CI checks, not a human visual review on every Android device.
- No browser screenshot/real Telegram WebView session was available in this repository session. Final pixel-level QA on actual Telegram Android devices remains an acceptance check before production release.
- No Worker, D1, R2, Cloudflare resource, production deployment or `main` merge was performed.

## 10. Stage 2 checklist

- [x] Independent visual concept defined and implemented.
- [x] Old purple visual palette removed from active design layer.
- [x] Typography, spacing, grid, cards, buttons, icons and hierarchy established.
- [x] Home, catalogue, categories, search, app-detail surfaces restyled.
- [x] Courses and paid-content cards restyled independently from app cards.
- [x] Admin control-room design layer implemented.
- [x] Page/loading/success/error motion and reduced-motion behavior added.
- [x] Mobile and Telegram safe-area behavior implemented.
- [x] Dark theme, Telegram theme listener and persistent manual toggle implemented.
- [x] Contrast/static consistency checks and CI performed.
- [ ] Physical-device screenshot review remains a release acceptance check, not a blocker for this source-level design-system stage.

**Stage result:** Stage 2 visual system and code layer are implemented on the existing branch. Existing business logic and API contracts were preserved.
