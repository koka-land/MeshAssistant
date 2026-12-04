# KGC UI

KoKa · Gemini · Chat — Built together.

This file records technical architecture, implementation history and acceptance checklists. For the living design standard (visual intent, usage rules and token reference), see [DESIGN.md](DESIGN.md). The live component catalogue is [app/ui-kit.html](app/ui-kit.html).

## KGC-001 / 0.1.0 (prototype)

A small reusable Vanilla CSS design system, developed initially beside MeshAssistant. No external dependencies and no change to the production UI in this step.

- Core: `app/css/kgc-ui/kgc-ui.css` (tokens, themes, typography, buttons, cards, badges, dividers, forms, layout, lists, dialogs, accordions, progress, charts).
- Application adapters: `app/css/app-themes/mesh.css` (Manrope and Mesh palette; old path remains a compatibility import), `app/css/kgc-mesh-select.css` (shared single-choice select styling in all three themes).
- Laboratory: `app/ui-kit.html`, `app/css/ui-kit.css`, `app/js/ui-kit.js`. Open the HTML directly in a modern browser; no login or extension APIs needed.
- Three laboratory themes: Light, Mesh, Dark. The core itself provides Light (default) and Dark; Mesh is an application adapter.
- The class `kgc` and `data-theme` belong on the application root. Public CSS classes and variables use `kgc-` and `--kgc-` respectively. The core must not depend on MeshAssistant-specific data, CSS, or JS.
- Native HTML semantics and keyboard focus are preserved; visual state must not be used as evidence of business events.

Example:
```html
<html class="kgc" data-theme="light">
<!-- Link kgc-ui.css in head. -->
<button type="button" class="kgc-btn kgc-btn--primary">Action</button>
```

## Acceptance checklist

- [ ] Open the laboratory with no missing resources or console errors.
- [ ] Switch all three themes, check text contrast and native keyboard focus.
- [ ] Check all button variants, sizes, hover/active/disabled states and reduced motion.
- [ ] Check narrow and wide viewport and enlarged browser font.
- [ ] Verify production sidepanel, report, popup and manifest are unchanged.

The initial values are based on existing themes.css; proposed warning colors and new component dimensions are not yet visually approved. Do not remove legacy selectors until JS/HTML dependencies and visual regression are checked. Archived popup files are out of scope. Future stages: layout, dialogs, progress, tables and print, then gradual migration.

No merge to main until review and approval.

## KGC-002 / component catalogue extension

- Dark primary: `#83bdf9`, muted remains `#a4b2ba`. Light and Mesh palettes unchanged.
- All button heights use size tokens, including `--kgc-control-h-lg`.
- Component hover styles consume named semantic tokens; theme definitions own the values. Success and warning hover are derived in tokens.css. A theme may override them, just as it overrides danger hover.
- New components: `kgc-card` with optional compact/muted/raised/accent modifiers and header/body/footer parts; `kgc-badge` with semantic variants and outline/square modifiers; `kgc-divider` with spaced/vertical modifiers. Classes are visual only and carry no business meaning.
- [ ] Visually verify new components in all three themes, narrow viewport and enlarged text. Check long badge labels, keyboard focus inside cards and decorative separators.
- [ ] Review contrast of existing Mesh accent with white and soft semantic backgrounds before production migration; palette intentionally preserved for this step.

## KGC-003 / native form controls

- Increase standard badge horizontal padding from space-2 to space-3; square badges retain the compact horizontal padding.
- `forms.css`: field layout, labels/hints/errors, input/select/textarea, native checkbox/radio/range, styled native checkbox switch, fieldset and stepper layout. A label must be associated with every input. Use `aria-invalid` and `aria-describedby` for validation messages; never use color alone.
- Native select deliberately replaces no existing custom select yet. A custom widget requires a separate keyboard/accessibility design before migration.
- Stepper buttons, email example and range output are laboratory JS only. No library JS dependency; consuming applications own interaction and validation. The range example displays a value, not actual font scaling.
- [ ] Verify keyboard Tab/Space/arrow behavior, disabled/read-only, indeterminate checkbox, min/max stepper limits, editable input, range output and the three themes.
- [ ] Verify forced-colors, reduced motion and narrow viewport. Review existing contrast concerns before migration.

## KGC-003 follow-up / MeshAssistant select profile

- Load `kgc-mesh-select.css` after the core and the theme adapter. No additional modifier or JS is needed for single-choice `select.kgc-select` controls.
- The profile is inspired by the existing period selector in controls.css: rounded trigger and picker, softly highlighted options, selected checkmark and compact spacing. It is intentionally independent of the selected color theme.
- Progressive enhancement: `appearance: base-select` and `::picker(select)` are supported in Chrome 135+. Older browsers and forced-colors mode retain a native dropdown. Multiple selection and listbox controls are outside the profile.
- [ ] Check the two sample dropdowns in all themes, including keyboard focus, arrow keys, Escape, disabled options, long labels and narrow viewport. Verify native fallback on an older browser if supported.
- Existing production controls and their JS are untouched until integration. No change to minimum browser version.

## KGC-004 / theme architecture, layout and lists

**User Friendly is a requirement, not an optional feature.** MeshAssistant is designed first for teachers. Users should focus on their work, not learn the interface.

- Intuitive: clear names and visible actions, including a visible Copy action where applicable; never require memorized shortcuts.
- Predictable: identical controls look and behave alike.
- Readable: clear hierarchy, adequate contrast, spacing and text that adapts to narrow screens and enlarged fonts.
- Efficient: minimize unnecessary actions; keep useful context visible.
- Safe: explain errors in plain language; confirm destructive operations and allow recovery where feasible.
- Accessible: native semantics, keyboard access and focus remain available without requiring users to know keyboard navigation.
- Truthful: report confirmed technical facts, explicitly mark missing or uncertain evidence.

Architecture:
- `kgc-ui/tokens.css`: shared typography, spacing, dimensions, and derived semantic tokens; no concrete color palette.
- `kgc-ui/themes/light.css`: default palette, including fallback for an omitted or unknown theme.
- `kgc-ui/themes/dark.css`: dark palette overrides.
- `app-themes/mesh.css`: application-owned palette and local Manrope font declarations; typography applies across the application's three themes.
- `kgc-mesh-select.css`: separate optional application appearance profile, independent of selected palette.
- Components consume semantic tokens, not concrete colors or theme names. Density/layout and print profiles are separate concerns; do not introduce them until needed. Existing palette values are deliberately unchanged.
- `layout.css`: `kgc-stack`, wrapping `kgc-row`, responsive `kgc-grid`, alignment modifiers and `kgc-gap-1`–`kgc-gap-6` for local spacing. Grid columns adapt to available space; default minimum is `--kgc-grid-min: 16rem`. Use `kgc-grow` on a flexible row child.
- `lists.css`: native ordered/unordered lists, optional plain/divided modifiers and title/description parts. Preserve list semantics (use role="list" for unmarked unordered lists if needed).
- The lab uses these primitives for its own layout rather than maintaining duplicate row/grid rules. Production markup, JS and CSS are not migrated yet.
- [ ] Verify all palettes match the previous laboratory, fonts load, select profile works unchanged.
- [ ] Verify narrow/wide layouts, nested gap modifiers, long text, enlarged text, grid reflow and lists. Test pointer and keyboard access. Check production files unchanged.

## KGC-005 / native dialogs and accordions

- `dialogs.css`: native `dialog.kgc-dialog` with header/body/footer, warning/danger header accents, optional wide and top-aligned layouts. The backdrop uses a semantic palette token; existing colors remain unchanged. The entire dialog scrolls when content exceeds the viewport, with wrapping actions and no fixed content height.
- Use `showModal()` rather than manually toggling the open attribute for modal interaction. Provide an accessible name, a visible dismissal action and a meaningful initial focus target. For destructive confirmations, focus the non-destructive action, name the affected object and require explicit confirmation. Escape cancels, backdrop clicks do not confirm or dismiss by default. Reset returnValue before each opening; only the explicit confirmation result can trigger the application's action. Focus restoration and background inertness are native browser behavior; verify them during integration.
- For simple choices use a form with `method="dialog"` and named button values; application code handles actual changes after confirmation. Dialog styles do not implement business logic, persistence or custom focus traps. The lab only simulates actions; nothing is deleted or saved to application storage.
- `accordions.css`: native `details.kgc-accordion` and direct `summary.kgc-accordion__summary`, with `kgc-accordion__body` and an open-state chevron. Independent sections work without JS. A shared native `name` provides exclusive grouping on supporting browsers; otherwise sections may remain independently open. Do not put interactive controls inside summary; put them in the body.
- Preserve the User Friendly principles: visible close/cancel, specific action labels, plain-language warnings, native accessibility, no unnecessary animation. Use separate dialogs only when a decision or focused task requires one.
- [ ] Verify all dialog variants in Light, Mesh and Dark, explicit buttons, Escape, Tab, focus return, backdrop behavior, repeated opening and scrolling with enlarged text/narrow viewport.
- [ ] Verify independent and exclusive accordion groups, long summary labels, nested controls, pointer and keyboard interaction, reduced motion and forced colors.
- [ ] Check that no production UI or business logic is changed. Browser acceptance is pending.

## Documentation split / after KGC-005

- Added `DESIGN.md` as the living design contract for human and AI contributors. Preserve the KGC identity; external references (including Refero Styles) are inspiration only.
- This file remains the technical architecture and stage-by-stage record. Existing acceptance checklists are preserved. No palettes, component CSS, laboratory behavior or production files change in this documentation-only step.

## KGC-006 / progress, indicators and charts

- `progress.css`: labelled native progress in two thicknesses using existing spacing tokens. Explicit zero and full scale are distinct from indeterminate (no value attribute). Indeterminate uses a static pattern, no simulated percentage or added animation; forced colors restore native progress rendering.
- `charts.css`: measured-share ring, horizontal bars with an explicit scale and unknown state, and a single-series SVG line plot with missing-data gaps. Geometry is decorative (`aria-hidden`); accessible names, numeric values and units remain in HTML. The bar's local `--kgc-chart-value` is a percentage of the shared maximum, not a raw count. Ring stroke dash values use a 100-unit path length. SVG geometry is supplied by the consuming application, not computed by CSS. Keep visual and textual data synchronized.
- The lab adds sections 12 and 13 with synthetic data. A range input adjusts only the sample progress, not any application operation. No new palette, global design token, dependency, production code, or business logic.
- [ ] Verify 0/42/100%, indeterminate progress, ring value, chart scale, missing vs zero, visible labels and keyboard access to values.
- [ ] Check all three palettes, narrow and wide layouts, enlarged text, forced colors, reduced motion and accessible names. Check native progress and SVG rendering in the target Chrome version.
- [ ] Confirm production files unchanged; visual acceptance pending.

## KGC-006 follow-up / staged gauge reveal

- `gauges.css`: optional `kgc-gauge--animate`, default static final state, normalized SVG paths and independent target/actual offsets (100 minus the displayed percentage). Preserve the original Mesh sequence: target .30s, actual .46s with .54s delay, original cubic-bezier easing. A visible threshold marker stays on the common scale. Text values remain visible throughout; missing actual data has no actual path.
- Laboratory section 14 demonstrates below-minimum, above-minimum, unknown and circular variants with synthetic data. IntersectionObserver plays once on first appearance, visible Replay button restarts explicitly, without changing data. Reduced-motion disables all three animations.
- [ ] Verify first reveal and repeated replay in all themes; compare below, above, zero, exactly at target, 100% and unknown values; check marker and forced colors. Check reduced-motion and JS-free static rendering.
- No production metrics CSS/JS, palette, global token or dependency changes. Browser acceptance pending.
