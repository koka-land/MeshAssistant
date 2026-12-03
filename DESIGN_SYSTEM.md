# KGC UI

KoKa · Gemini · Chat — Built together.

## KGC-001 / 0.1.0 (prototype)

A small reusable Vanilla CSS design system, developed initially beside MeshAssistant. No external dependencies and no change to the production UI in this step.

- Core: `app/css/kgc-ui/kgc-ui.css` (tokens, typography, buttons, cards, badges, dividers, forms).
- Application adapters: `app/css/kgc-mesh-theme.css` (Manrope and Mesh palette), `app/css/kgc-mesh-select.css` (shared single-choice select styling in all three themes).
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
