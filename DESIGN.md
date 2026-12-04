# KGC UI — DESIGN.md

KoKa · Gemini · Chat — Built together.

Status: living design standard for KGC UI v0.1.0 (prototype, through KGC-006).
Scope: the reusable UI kit and its future MeshAssistant integration. This is not a claim that the existing production UI has been migrated.

## 1. Design direction

**User Friendly is a requirement, not an optional feature.** Teachers should spend their attention on their work, not on learning the interface.

Our style is calm, compact, readable and practical: restrained surfaces, soft accents, consistent rounded corners, clear hierarchy, and meaningful feedback. Preserve this identity across Light, Mesh and Dark. Avoid decorative noise, unnecessary motion, oversized headings, and color used without a purpose. Make the most important action easy to recognize, without making every element compete for attention.

- Intuitive: explicit labels, visible actions, familiar native interactions. Do not require keyboard shortcuts; for example, expose a visible Copy action when users need to copy data.
- Predictable: the same component and interaction should look and behave alike throughout the application.
- Readable: use adequate contrast, modest typography hierarchy, wrapping text, and spacing that scales with font size.
- Efficient: minimize unnecessary actions; keep useful context visible and avoid modal interruptions for routine tasks.
- Safe: explain consequences, offer cancellation and recovery where feasible, and confirm destructive actions.
- Accessible: keyboard interaction and screen-reader semantics are supported, but never required as the only way to accomplish a task.
- Truthful: never imply a successful operation when only a technical intermediate event is confirmed. Distinguish errors, skipped work and unknown results.

## 2. Source of truth and scope

This file defines design intent and the public design contract. CSS in `app/css/kgc-ui/` and the optional application adapters define actual implementation values. `app/ui-kit.html` is the live component catalogue. `DESIGN_SYSTEM.md` records technical architecture, implementation history and acceptance checklists.

When design intent, documentation and implementation disagree, report the discrepancy rather than silently choosing a new palette, token or component. Update documentation alongside approved component changes. A prototype example is not evidence that an application feature is implemented or tested.

For external design references, including [Refero Styles](https://styles.refero.design), use the reference to study hierarchy, clarity, accessibility, layout and interaction patterns. Adapt useful ideas to KGC UI; do not copy another product's visual identity or import its token set without explicit approval. External DESIGN.md files are inspiration, not KGC specifications.

## 3. Themes and color

Core supplies Light (default/fallback) and Dark. Mesh is an application adapter, not a dependency of core components. Component styles consume semantic variables, not theme names or literal palette values.

Current palette snapshot (from the CSS, not a proposed redesign):

| Token suffix (all prefixed `--kgc-`) | Light | Mesh | Dark |
| --- | --- | --- | --- |
| bg | #faf7f2 | #f4f6fa | #031830 |
| surface | #fff | #fff | #0a2943 |
| text | #1f2428 | #202124 | #ede3e4 |
| muted | #687078 | #5f6368 | #a4b2ba |
| primary | #3f5c7a | #2f80ed | #83bdf9 |
| primary-hover | #2f465e | #1c6bd6 | #a8d2ff |
| on-primary | #fff | #fff | #031830 |
| success | #1e7e46 | #188038 | #6ee7a8 |
| warning | #a16207 | #a16207 | #fbbf24 |
| danger | #c93b2b | #d93025 | #f28b82 |
| border | #e2dcd2 | #d8dee9 | #576e7d |
| track | #efeae1 | #e4e9f2 | #072038 |
| divider | #f3efe8 | #eef2f7 | #153652 |

Primary is for key actions and active states. Success, warning and danger are reserved for meaningful states, paired with clear text or another non-color cue. Use muted text for supporting information, not essential instructions. Use surface/background, subtle borders and existing shadow tokens to separate groups. Use the existing primary-soft, secondary-hover, danger-soft, danger-hover, success-soft, success-hover, warning-soft, warning-hover and muted-soft tokens rather than inventing tints in each component. Use the backdrop token for modal dimming.

Known contrast issue: current Mesh primary (#2f80ed) with white text is approximately 3.87:1, below the 4.5:1 target for normal text. The palette is intentionally unchanged; verify and resolve before production migration with an approved accessible color treatment. Do not claim full accessibility compliance from this palette snapshot. Check real text/background combinations in all themes, including semantic soft backgrounds, focus and disabled states.

## 4. Typography and dimensions

Core font: system-ui, sans-serif. MeshAssistant adapter: local Manrope, with system-ui fallback, across all three themes. Use existing weights 400, 600 and 700 for body, emphasis and headings; avoid introducing new font files or weights without a need.

| Role | Token | Value |
| --- | --- | --- |
| Caption / small hint | fs-xs | .75rem |
| Secondary text | fs-sm | .82rem |
| Body / control text | fs-md | .9rem |
| Section heading | fs-lg | 1.15rem |
| Page heading | fs-xl | 1.5rem |

Body line height 1.5; heading line height 1.25, weight 700. Use `kgc-heading` and size modifiers, `kgc-text` and semantic modifiers, `kgc-caption` for short uppercase captions, `kgc-numeric` for tabular digits. Do not use uppercase for paragraphs or long labels. Preserve browser text scaling; do not assume a fixed root font size.

Spacing uses `--kgc-space-1` through `--kgc-space-6`: .25, .5, .75, 1, 1.5 and 2rem (4, 8, 12, 16, 24 and 32px at a 16px root).
Corners: radius-sm .45rem, radius-md .6rem, radius-lg .75rem, radius-pill 999px.
Control minimum heights: control-h 2.15rem, control-h-lg 2.75rem, compact/icon size icon-btn-sm 1.75rem. Compact controls must remain usable; enlarge hit areas if testing identifies problems.
Borders: border-w 1.5px, border-w-thin 1px. Focus: focus-w 2px, focus-offset 3px (component-specific offset where needed).
Transitions: tr-fast .15s ease, tr-base .2s ease. Respect reduced motion.

## 5. Layout and components

Prefer composition from existing primitives. Every public selector and token belongs to the kgc namespace. Keep components independent of MeshAssistant business logic and data.

| Component | Existing contract | Usage rule |
| --- | --- | --- |
| Buttons | kgc-btn; primary, secondary, outline, ghost, danger, success, warning; sm, lg, icon, block | Choose clear verbs. One primary action per local decision group where practical. Label icon-only controls accessibly; keep unfamiliar actions visible as text. |
| Cards | kgc-card; compact, muted, raised, accent; header/body/footer | Group related content, not every line of text. Use restraint with elevation. |
| Badges | kgc-badge; primary, success, warning, danger, outline, square | Short status labels. Standard padding space-1 vertically and space-3 horizontally; square variant uses space-2 horizontally. Not a substitute for action buttons. |
| Dividers | kgc-divider; spaced, vertical | Separate related sections only when spacing alone is insufficient. |
| Forms | kgc-field, kgc-label, kgc-field__hint/error, kgc-input, kgc-select, kgc-textarea, kgc-choice, kgc-checkbox, kgc-radio, kgc-switch, kgc-range, kgc-stepper, kgc-fieldset | Use associated labels, native form semantics, clear errors and explicit disabled/read-only state. |
| Layout | kgc-stack, kgc-row, kgc-grid, kgc-grow, kgc-gap-1–6, alignment and stretch modifiers | Prefer intrinsic sizing and wrapping. Grid minimum 16rem; columns reflow to available width. Avoid fixed content heights and horizontal overflow. |
| Lists | kgc-list, plain/divided modifiers, kgc-list__title/description | Keep ordered/unordered list semantics. Use plain/divided lists for short groups with descriptions. |
| Dialogs | kgc-dialog, wide/top/warning/danger modifiers, header/body/footer | Native modal behavior; explicit dismissal and confirmation. Base width 24rem, wide 42rem, constrained by viewport. |
| Accordions | kgc-accordion, kgc-accordion__summary, kgc-accordion__body | Native details/summary. Use independent sections by default; exclusive groups only if useful. |
| Progress and charts | kgc-progress, kgc-progress--lg, kgc-ring, kgc-chart and parts | Label values and units, distinguish unknown from zero, provide text equivalents. See section 7. |

For modifiers use the complete CSS class name, e.g. `kgc-btn--primary` or `kgc-dialog--wide`. Consult the lab and module files for markup examples and exact supported combinations. The optional `kgc-mesh-select.css` profile is shared across Light, Mesh and Dark, with native fallback for browsers lacking customizable select support or in forced-colors mode. Do not replace native selects with custom JS widgets merely for appearance.

## 6. Interaction and content rules

- Actions: name what happens, e.g. “Сохранить”, “Отмена”, “Копировать”, “Удалить отчёт”. Avoid vague confirmation labels when the outcome matters.
- Destructive actions: show the object and consequence, provide a safe alternative, use explicit confirmation, and initially focus cancellation. Escape and dismissal never imply approval. Native dialog opening uses showModal(); reset the return value before reuse. No business actions are performed by component CSS.
- Forms: use aria-invalid and aria-describedby for errors and hints. Do not rely on color, placeholders or hover-only text as the only label. Explain how to fix an input.
- Accordions: make the full summary target clickable; show direction/state with a chevron. Put controls inside the body, not the summary. Exclusive grouping can use native name on supported browsers.
- Async work: provide meaningful status feedback; avoid unexplained disabled states. Distinguish an empty result from a loading or storage error. Only claim confirmed success.
- Reports: distinguish confirmed timer completion, opening failure, interrupted/unknown, skipped and legacy unknown. Scenario selection is independent of opening or timer completion. Do not label technical events as proof of completed teaching. Keep student/teacher data out of examples; use synthetic fixtures.
- Language: use natural Russian for MeshAssistant user-facing copy. Avoid internal codes and English technical labels in user messages when a plain-language description is available.

## 7. Progress, charts and next components

KGC-006 prototype — progress and charts: use native `progress.kgc-progress` with an associated label and visible value, omit the value attribute for unknown progress, use `kgc-progress--lg` only where a stronger hierarchy is useful. A static pattern distinguishes indeterminate progress without fabricating a percentage. `kgc-ring` shows a measured proportion (not a success claim). `kgc-chart` groups a caption, scale, bars or SVG plot, and accessible text values. Use `kgc-chart__bar--unknown` and explicit missing-data text; break line segments for missing values. Use a common zero-based scale for comparable non-negative values and label units. No charting dependency or additional palette. Geometry and text must be updated together by the application; the lab uses synthetic values only. Visual acceptance pending.

KGC-006 follow-up — staged gauges (KoKa's original Mesh concept): opt-in `kgc-gauge--animate` reveals the reference minimum first (.30s), then the actual value (.46s starting at .54s). Reuse this sequence for semi-circle or full-circle SVG paths with pathLength=100. The target and actual are separate values on the same scale; never fill a minimum as though it had been achieved. Keep the actual value and threshold visible as text, distinguish unknown from zero, and retain a visible threshold marker even when actual exceeds it. Semantic colors require corresponding text, not color alone. Reveal once at a meaningful moment, never loop. Reduced motion and default static rendering show final values directly. Use existing theme tokens; timings are local component defaults, not new global tokens. Provisional pending visual acceptance.

The following stages remain planned, not implemented:

KGC-007 — tables and print: readable numeric alignment, stable headings, accessible table semantics, clear empty states, predictable filtering. Print is a separate profile; preserve legibility and information without relying solely on color. Validate actual browser print output before migration.

KGC-008 — integration: migrate production UI gradually, after component review. Preserve existing behavior and distinguish presentation from the underlying business state. Archived popup files remain outside migration until their dependencies are checked.

These are design constraints, not new component APIs. Exact markup and tokens will be decided when the relevant stage is implemented.

## 8. Collaboration and acceptance

For KoKa, Gemini and Chat (and any other contributor):
1. Read this file before designing or changing UI; inspect the current CSS and lab examples.
2. Reuse an existing component/token before introducing another one. Propose necessary new tokens or component variants explicitly, with a reason and a reusable example.
3. Keep changes in the agreed branch and scope. No production migration or merge to main without approval. Update this file only for approved design decisions; record implementation history in DESIGN_SYSTEM.md.
4. Check all three palettes, narrow and wide layouts, enlarged text, long labels, native keyboard navigation, visible focus, disabled/invalid states, reduced motion and forced colors where applicable. Dialogs require explicit confirmation/cancellation, Escape, focus return and scroll checks. Print needs its own acceptance.
5. Distinguish static checks from actual browser tests. Document unresolved limitations and obtain visual acceptance before calling a component ready for integration.

Current state: KGC-004 visually accepted by KoKa. KGC-005 and KGC-006 implemented; browser acceptance pending. KGC-006 component contracts are provisional until visual review.

