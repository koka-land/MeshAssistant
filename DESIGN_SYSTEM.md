# KGC UI

KoKa · Gemini · Chat — Built together.

## KGC-001 / 0.1.0 (prototype)

A small reusable Vanilla CSS design system, developed initially beside MeshAssistant. No external dependencies and no change to the production UI in this step.

- Core: `app/css/kgc-ui/kgc-ui.css` (tokens, typography, buttons).
- Application adapter: `app/css/kgc-mesh-theme.css` (Manrope and Mesh palette).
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

The initial values are based on existing themes.css; proposed warning colors and new component dimensions are not yet visually approved. Do not remove legacy selectors until JS/HTML dependencies and visual regression are checked. Archived popup files are out of scope. Future stages: cards and badges, forms, layout, dialogs, progress, tables and print, then gradual migration.

No merge to main until review and approval.
