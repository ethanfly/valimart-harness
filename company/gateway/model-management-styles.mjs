// Scoped to model-management fragments; reuse the administrator light/dark semantic tokens.
export const modelManagementStyles = `
.endpoint-models { margin-top: 1.4rem; min-width: 0; }
.model-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; }
.model-toolbar h3 { font-size: var(--text-ui-base); font-weight: 550; margin: 0; }
.model-toolbar h3 .hint { margin-inline-start: .35rem; font-weight: 400; }
.model-capacity-hint, .model-auto-notice { margin-block: .65rem; }
.model-row-form { display: none !important; }
.model-table-wrap { min-width: 0; }
.model-table { table-layout: fixed; width: 100%; }
.model-id-col { width: 25%; }
.model-capacity-col { width: 16%; }
.model-reasoning-col { width: 24%; }
.model-actions-col { width: 19%; }
.model-table th, .model-table td { padding: .65rem .6rem .65rem 0; vertical-align: top; }
.model-table th:last-child, .model-table td:last-child { padding-inline-end: 0; }
.model-table td > code { display: block; padding-block: .45rem; overflow-wrap: anywhere; }
.model-table input[type="number"] { font-size: var(--text-ui-caption); padding-inline: .5rem; }
.model-row-actions { display: flex; flex-wrap: wrap; gap: .35rem; }
.model-row-actions button { font-size: var(--text-ui-caption); padding-inline: .5rem; }
.model-empty { padding-block: 1.25rem !important; }
.model-reasoning { min-width: 0; font-size: var(--text-ui-caption); }
.model-reasoning > summary { padding-block: .45rem !important; margin-bottom: 0 !important; }
.model-reasoning[open] > summary { margin-bottom: .7rem !important; }
.model-reasoning fieldset, .model-reasoning > label { margin-block-end: .7rem; }
.model-reasoning legend { font-size: var(--text-ui-caption); font-weight: 450; }
.model-reasoning-grades { display: grid; gap: .4rem; }
.model-reasoning-grades label { display: flex; gap: .45rem; align-items: center; font-weight: 400; }
.model-reasoning-grades input { width: 1rem; height: 1rem; margin: 0; accent-color: var(--brand); }
.model-reasoning select { font-size: var(--text-ui-caption); }
.endpoint-models .model-manual { display: flex; flex-wrap: wrap; align-items: flex-end; gap: .6rem; margin-top: .8rem; }
.model-manual-id { flex: 1 1 15rem; }
.model-capacity-defaults .form-grid { max-width: 48rem; }
.model-picker { color: var(--ink); background: var(--canvas); border: 1px solid var(--line); border-radius: .75rem; padding: 1.4rem; width: min(42rem, calc(100% - 2rem)); max-width: calc(100% - 2rem); max-height: calc(100dvh - 2rem); overflow: auto; overscroll-behavior: contain; }
.model-picker::backdrop { background: rgb(0 0 0 / .45); }
.model-picker-header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
.model-picker-header h2 { font-size: var(--text-ui-lg); margin: 0; }
.model-picker > .hint { margin-block: .75rem 1rem; }
.model-picker form { display: grid; gap: .8rem; min-width: 0; }
.model-picker-search { gap: .4rem; }
.model-picker-tools { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem 1rem; }
.model-picker-tools button { font-size: var(--text-ui-caption); }
.model-picker-tools [data-model-selection-count] { margin-inline-start: auto; }
.model-picker [data-model-discovery-status] { margin: 0; }
.model-picker-list { min-height: 3rem; max-height: min(25rem, 45dvh); overflow: auto; overscroll-behavior: contain; border-block: 1px solid var(--line); }
.model-picker-item { display: grid; grid-template-columns: 1.1rem minmax(0, 1fr) auto; align-items: center; gap: .65rem; min-width: 0; padding: .65rem .25rem; border-bottom: 1px solid var(--line); cursor: pointer; }
.model-picker-item:last-child { border: 0; }
.model-picker-item:hover { background: var(--sidebar); }
.model-picker-item:has(input:checked:not(:disabled)) { background: var(--selected); }
.model-picker-item:has(input:disabled) { color: var(--muted); cursor: default; }
.model-picker-item input { width: 1rem; height: 1rem; margin: 0; accent-color: var(--brand); }
.model-picker-item code { font-size: var(--text-ui-caption); overflow-wrap: anywhere; }
.model-picker-footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .6rem; padding-top: .4rem; }
.model-picker [hidden] { display: none !important; }
.model-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
@media (max-width: 65rem) {
  .model-id-col { width: 25%; }
  .model-capacity-col { width: 17%; }
  .model-reasoning-col { width: 22%; }
  .model-actions-col { width: 19%; }
}
@media (max-width: 50rem) {
  .model-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .model-table, .model-table tbody { display: block; }
  .model-table colgroup { display: none; }
  .model-table tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .75rem; padding-block: 1rem; border-bottom: 1px solid var(--line); }
  .model-table td { display: block; min-width: 0; padding: 0; border: 0; }
  .model-table td::before { content: attr(data-label); display: block; color: var(--muted); font-size: var(--text-ui-caption); margin-bottom: .3rem; }
  .model-table td:first-child, .model-table td:last-child { grid-column: 1 / -1; }
  .model-table td:first-child > code { padding-block: 0; }
  .model-table td[colspan]::before { display: none; }
  .model-table .model-row-actions { justify-content: flex-end; }
  .model-reasoning { grid-column: 1 / -1; }
  .model-table td:nth-child(4) { grid-column: 1 / -1; }
  .model-picker { padding: 1rem; }
  .model-picker-tools [data-model-selection-count] { margin-inline-start: 0; }
  .model-picker input:not([type="checkbox"]), .model-table input[type="number"], .model-reasoning select { font-size: var(--text-mobile-input-safe); }
}
`;
