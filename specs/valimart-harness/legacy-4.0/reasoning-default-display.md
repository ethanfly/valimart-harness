# Composer reasoning default display

## Scope and root cause

The provider preserves its configured default by placing that entry last. The Composer
previously treated every entry as an ordinal intensity: `default` at the last index
therefore appeared as the strongest setting, including a full track and bubbles.
This is a presentation defect, not a provider default-selection defect.

## Contract

- Only Composer presentation separates the `default` sentinel from explicit strength.
- `default` is labelled **跟随上游** (zh-CN) / **Upstream default** (en-US).
- A compact independent toggle selects `default`; it is not a strength stop.
- Preserve provider order for every other value, including custom values. Do not
  mutate `options.levels`, provider defaults, persisted values, or Ctrl+T cycling.
- Default selection shows zero compact-meter progress, no maximum fill/bubbles, and
  an unfilled slider at the start. Explicit range interaction selects an explicit
  level through the existing `onValueChange` owner callback.
- If only `default` is available, show its label without a slider or shortcut hint.
- Explicit strongest levels (including real `max`) retain 100% and maximum visuals.
- Disabled/pending/unselected provider state cannot submit a default or strength.
- Reuse semantic tokens and existing Button, heading, Intl and reduced-motion CSS.

## Ownership and event order

Provider levels/value → Composer derived display (no reorder/persistence)
→ default button or range → existing onValueChange → owner supplies accepted value.
Ctrl+T → existing getNextThoughtLevelValue over unmodified provider values.

## Verification

`node packages/desktop/test/huilima-reasoning-default-smoke.mjs` bundles the real
Composer components and Intl provider, serves them with repo CSS via Vite, and runs
real Chrome. It checks default at the tail, genuine max, only-default, custom order,
callback values and keyboard boundaries, disabled state, locales, reduced motion,
light/dark and narrow layouts. No App unit tests or desktop build are added.
