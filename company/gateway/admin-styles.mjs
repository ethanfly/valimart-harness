import { automaticMemoryStyles } from "./memory/automatic-page.mjs";
import { modelManagementStyles } from "./model-management-styles.mjs";
const petal = "/desk/valimart-petal.png";

export const adminStylesheet =
  modelManagementStyles +
  automaticMemoryStyles +
  `
:root {
  color-scheme: light dark;
  --canvas: #fff;
  --sidebar: #f5f6f4;
  --ink: #202520;
  --muted: #58645c;
  --line: #dce1dc;
  --input-border: #849086;
  --selected: #e5eae5;
  --brand: #365e4c;
  --on-brand: #fff;
  --error: #94382e;
  --mark-filter: brightness(0) saturate(100%) invert(32%) sepia(17%) saturate(746%) hue-rotate(95deg);
  --ui-font-size: 14px;
  --text-ui-base: var(--ui-font-size);
  --text-ui-caption: calc(var(--ui-font-size) - 1px);
  --text-ui-sm: calc(var(--ui-font-size) - 2px);
  --text-ui-lg: calc(var(--ui-font-size) + 2px);
  --text-ui-xl: calc(var(--ui-font-size) + 4px);
  --text-ui-settings-title: calc(var(--ui-font-size) + 10px);
  --text-mobile-input-safe: 16px;
  font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei UI", sans-serif;
}
@media (prefers-color-scheme: dark) {
  :root {
    --canvas: #1b1f1c;
    --sidebar: #161a17;
    --ink: #e8ece8;
    --muted: #a5afa6;
    --line: #38413a;
    --input-border: #68756b;
    --selected: #2b342e;
    --brand: #b8d6c5;
    --on-brand: #152019;
    --error: #ffb4a7;
    --mark-filter: none;
  }
}
* { box-sizing: border-box; }
body {
  display: grid;
  grid-template-columns: 14rem minmax(0, 1fr);
  min-height: 100vh;
  margin: 0;
  color: var(--ink);
  background: var(--canvas);
  font-size: var(--text-ui-base);
  line-height: 1.55;
  overflow-wrap: anywhere;
}
a { color: var(--brand); text-underline-offset: .2em; }
button, input, select, textarea { font: inherit; }
button, summary { cursor: pointer; }
code { font-family: ui-monospace, Consolas, "Microsoft YaHei UI", monospace; }
:focus-visible { outline: 2px solid var(--brand); outline-offset: 3px; }
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
  align-self: start;
  position: sticky;
  top: 0;
  isolation: isolate;
  min-width: 0;
  height: 100vh;
  height: 100dvh;
  overflow: auto;
  padding: 1.5rem 1rem 1rem;
  border-inline-end: 1px solid var(--line);
  background: var(--sidebar);
}
.sidebar::after {
  content: "";
  position: absolute;
  z-index: -1;
  inset: auto 1.5rem 5rem auto;
  width: 6rem;
  height: 6rem;
  background: url("${petal}") center / contain no-repeat;
  filter: var(--mark-filter);
  opacity: .045;
  pointer-events: none;
}
.brand { display: inline-flex; align-items: center; gap: .6rem; padding-inline: .5rem; color: var(--ink); font-size: var(--text-ui-lg); font-weight: 650; text-decoration: none; }
.brand img { flex: none; filter: var(--mark-filter); }
.navigation, .progress ol { display: grid; gap: .25rem; }
.navigation a, .progress li { padding: .45rem .65rem; border-radius: .4rem; }
.navigation a { display: flex; align-items: center; gap: .65rem; color: var(--muted); text-decoration: none; }
.nav-group { margin: .75rem 0 .15rem; padding: 1rem .65rem .25rem; border-top: 1px solid var(--line); font-size: var(--text-ui-sm); color: var(--muted); }
.navigation a:hover { background: var(--canvas); color: var(--ink); }
.navigation a[aria-current], .progress [aria-current] { background: var(--selected); color: var(--brand); }
.navigation a[aria-current] { box-shadow: inset 3px 0 var(--brand); }
[aria-current] { font-weight: 650; }
.progress p { margin: 0 0 .5rem .65rem; color: var(--muted); font-size: var(--text-ui-sm); }
.progress ol { margin: 0; padding: 0; list-style-position: inside; color: var(--muted); }
.progress li::marker { font-variant-numeric: tabular-nums; }
.sidebar-footer { display: flex; align-items: center; justify-content: space-between; gap: .5rem; margin-top: auto; border-top: 1px solid var(--line); padding: .75rem .5rem 0; }
.sidebar-footer a, .text-button { color: var(--muted); font-size: var(--text-ui-caption); text-decoration: none; }
.sidebar-footer a:hover, .text-button:hover { color: var(--ink); text-decoration: underline; }
main { min-width: 0; width: 100%; max-width: 76rem; margin: 0; padding: 2.5rem clamp(1.25rem, 3.5vw, 3.75rem) 4rem; }
main.compact { max-width: 32rem; padding-top: clamp(2.5rem, 12vh, 7rem); }
h1, h2 { line-height: 1.35; font-weight: 650; }
h1 { margin: 0 0 1.5rem; font-size: var(--text-ui-settings-title); }
h2 { margin: 0 0 .85rem; font-size: var(--text-ui-lg); }
p, dl, ul { margin: 0; }
section + section, .facts + section, details + section { margin-top: 1.75rem; padding-top: 1.5rem; border-top: 1px solid var(--line); }
.hint, small, .state { color: var(--muted); font-size: var(--text-ui-caption); }
small { display: block; }
.state { margin-inline-start: .4rem; white-space: nowrap; }
.message { margin-bottom: 1rem; border-inline-start: 3px solid var(--brand); background: var(--sidebar); padding: .6rem .85rem; }
.message.error { border-color: var(--error); color: var(--error); }
.facts > div { display: grid; grid-template-columns: minmax(5rem, 9rem) minmax(0, 1fr); gap: .75rem; padding-block: .65rem; border-bottom: 1px solid var(--line); }
.facts dt { color: var(--muted); }
.facts dd { margin: 0; }
.service-shortcuts { display: grid; gap: .75rem; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.service-shortcuts a {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: .6rem;
  padding: 1rem 1.15rem;
  border: 1px solid var(--line);
  border-radius: .65rem;
  color: var(--muted);
  text-decoration: none;
}
.service-shortcuts a:is(:hover, :focus-visible) { background: var(--sidebar); color: var(--brand); border-color: var(--input-border); }
.service-shortcuts span { display: flex; align-items: center; gap: .5rem; }
.service-shortcuts span svg { color: var(--brand); }
.service-shortcuts a > svg { grid-area: 1 / 2 / 3; }
.service-shortcuts strong { font-weight: 600; font-size: var(--text-ui-lg); color: var(--ink); }
.overview-services + section { border: 0; padding-top: 0; }
.overview-services + section .facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-radius: .65rem;
  background: var(--sidebar);
  padding-block: 1.25rem;
}
.overview-services + section .facts > div { grid-template-columns: minmax(0, 1fr); gap: .35rem; border: 0; padding: 0 1.25rem; }
.overview-services + section .facts > div + div { border-inline-start: 1px solid var(--line); }
.overview-services + section .facts dd { font-size: var(--text-ui-xl); font-weight: 650; font-variant-numeric: tabular-nums; }
.fields { display: grid; gap: .85rem; width: 100%; }
section form { display: grid; gap: .75rem; }
form > input[type="hidden"] { display: none; }
label { display: grid; gap: .3rem; min-width: 0; }
input:not(:where([type="checkbox"], [type="hidden"])), select, textarea {
  width: 100%;
  min-width: 0;
  min-height: 2.4rem;
  padding: .4rem .65rem;
  border: 1px solid var(--input-border);
  border-radius: .4rem;
  background: var(--canvas);
  color: var(--ink);
}
textarea { resize: vertical; font-family: ui-monospace, Consolas, "Microsoft YaHei UI", monospace; font-size: var(--text-ui-caption); line-height: 1.65; }
input[readonly] { color: var(--muted); background-color: var(--sidebar); }
fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
fieldset legend { margin-bottom: .55rem; font-weight: 550; }
legend { padding: 0; }
.protocols { display: flex; flex-wrap: wrap; gap: .45rem .65rem; }
.protocols label { display: inline-flex; align-items: center; gap: .5rem; min-height: 2.25rem; cursor: pointer; border: 1px solid var(--line); border-radius: .4rem; padding: .25rem .7rem; }
.protocols label:has(input:checked) { border-color: var(--input-border); background: var(--selected); }
.protocols input { width: 1rem; height: 1rem; accent-color: var(--brand); margin: 0; }
button {
  width: fit-content;
  max-width: 100%;
  min-height: 2.15rem;
  padding: .3rem .75rem;
  border: 1px solid transparent;
  border-radius: .4rem;
  background: var(--brand);
  color: var(--on-brand);
  font-weight: 600;
}
button:hover { filter: brightness(.92); }
button.secondary, button.quiet { color: var(--ink); border-color: var(--input-border); background: var(--canvas); }
button.secondary:hover, button.quiet:hover { background: var(--sidebar); filter: none; }
button.danger { color: var(--error); background: transparent; border-color: var(--line); }
button.text-button { padding: .25rem 0; background: transparent; color: var(--muted); font-weight: 400; }
.actions { margin-top: .85rem; }
:is(.actions, .form-actions, .model-row-actions, .model-picker-tools, .model-picker-footer) {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: .4rem .55rem;
  min-width: 0;
}
:is(.actions, .form-actions) > form { display: flex; margin: 0; }
:is(.actions, .form-actions, .model-row-actions, .model-picker-tools, .model-picker-footer) :is(button, a) { white-space: nowrap; }
summary { padding-block: .35rem; font-weight: 550; }
summary::marker { color: var(--muted); }
main nav { display: flex; flex-wrap: wrap; gap: .4rem 1.25rem; margin-block: 1rem; border-bottom: 1px solid var(--line); }
main nav a { padding-block: .35rem; text-decoration: none; }
main nav [aria-current] { border-bottom: 2px solid var(--brand); color: var(--ink); }
main > p + section, section form + form, form + details { margin-top: 1rem; }
.entries, .task-list { list-style: none; padding: 0; }
.task-list .row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: start; gap: .75rem; }
.entries li, .task-list li, th, td { padding: .55rem 0; border-bottom: 1px solid var(--line); }
.entries details[open] { padding-bottom: .5rem; }
.hint + .fields, .hint + form, .facts + label, .facts + form, .fields + form, .hint + details, .entries + details, details > form, .entries + .hint { margin-top: .85rem; }
section > label { max-width: 40rem; }
.create-employee { padding: .25rem .8rem; border: 1px solid var(--line); border-radius: .4rem; }
.create-employee[open] { padding-bottom: 1rem; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; text-align: start; }
th { color: var(--muted); font-size: var(--text-ui-caption); font-weight: 550; }
th, td { padding-inline-end: .75rem; text-align: start; vertical-align: top; }
.employee-table :is(th, td), .usage-table :is(th, td) { overflow-wrap: anywhere; padding-inline: .5rem; }
:is(.employee-table, .usage-table) th { background: var(--sidebar); vertical-align: middle; }
:is(.employee-table, .usage-table) tbody tr:is(:hover, :focus-within) { background: var(--sidebar); }
.employee-table :is(th, td):last-child { width: 3.75rem; padding-inline-end: 0; }
.employee-table td { vertical-align: middle; }
.employee-table td:last-child a { display: inline-flex; align-items: center; justify-content: center; min-height: 2rem; padding-inline: .4rem; }
.next-page { display: inline-block; margin-top: 1rem; }
/* 使用量页（specs/huilima/gateway-usage-statistics.md）：行内筛选、右对齐计数列；
   终态列在窄屏隐藏，避免表格横向溢出。 */
.usage-controls { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: .8rem 1.2rem; }
main .usage-controls nav { margin: 0; }
.usage-filter { display: flex; flex: 0 1 26rem; flex-wrap: wrap; align-items: end; gap: .65rem; }
.usage-filter > label { flex: 1 1 10rem; max-width: 20rem; }
.usage-filter > button { flex: none; min-height: 2.4rem; }
.usage-report dl[class="facts"] { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: .25rem 1rem; margin-top: .5rem; }
.usage-report dl[class="facts"] > div { grid-template-columns: minmax(0, 1fr); align-content: start; gap: .2rem; }
.usage-report dl[class="facts"] dt { font-size: var(--text-ui-caption); }
.usage-report dl[class="facts"] dd { font-weight: 600; font-variant-numeric: tabular-nums; }
.usage-summary {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: .55rem .8rem;
  margin-top: .85rem;
  font-variant-numeric: tabular-nums;
}
.usage-summary > div { grid-template-columns: minmax(0, 1fr); gap: .12rem; padding: .35rem .15rem .5rem; }
.usage-highlights > div {
  align-content: start;
  padding: .65rem .8rem;
  border: 1px solid var(--line);
  border-radius: .55rem;
  background: var(--sidebar);
}
.usage-highlights dd { font-size: var(--text-ui-lg); font-weight: 650; }
.usage-token-detail {
  display: flex;
  flex-wrap: wrap;
  gap: .05rem .9rem;
  margin-top: .18rem;
  color: var(--muted);
  font-size: var(--text-ui-caption);
  font-weight: 400;
}
.usage-token-detail > span { min-width: 0; }
.usage-summary dt { font-size: var(--text-ui-caption); }
.usage-charts {
  --usage-success: #407653;
  --usage-failure: #a34435;
  --usage-cancelled: #66717f;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: .85rem;
  margin-top: 1.4rem;
  font-variant-numeric: tabular-nums;
}
@media (prefers-color-scheme: dark) {
  .usage-charts { --usage-success: #8ac39e; --usage-failure: #efa095; --usage-cancelled: #a7b5c6; }
}
.usage-chart { min-width: 0; margin: 0; padding: 1rem 1.15rem; border: 1px solid var(--line); border-radius: .65rem; }
.usage-chart:has(.usage-plot) { grid-column: 1 / -1; }
.usage-chart h2 { margin-bottom: .2rem; }
.usage-chart figcaption { margin-bottom: 1rem; }
.usage-plot {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: .4rem .7rem;
  color: var(--muted);
  font-size: var(--text-ui-caption);
}
.usage-axis { display: flex; flex-direction: column; justify-content: space-between; align-items: end; }
.usage-trend-bars {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  justify-items: center;
  gap: clamp(2px, .6vw, 8px);
  height: 10rem;
  border-block: 1px solid var(--line);
  background: repeating-linear-gradient(to top, transparent 0 calc(25% - 1px), var(--line) calc(25% - 1px) 25%);
}
.usage-dates { grid-column: 2; display: flex; justify-content: space-between; gap: .4rem; }
.usage-dates time:only-child { margin-inline: auto; }
.usage-bars { display: grid; gap: .75rem; padding: 0; list-style: none; }
.usage-bar-caption { display: flex; justify-content: space-between; align-items: baseline; gap: .45rem; margin-bottom: .25rem; }
.usage-bar-caption strong { flex: none; font-weight: 650; }
.usage-bar-caption small { display: inline; }
.usage-meter {
  --usage-fill: var(--brand);
  --usage-track: var(--selected);
  display: block;
  appearance: none;
  width: 100%;
  height: .45rem;
  border: 0;
  border-radius: .3rem;
  background: var(--usage-track);
}
.usage-meter.is-success { --usage-fill: var(--usage-success); }
.usage-meter.is-failure { --usage-fill: var(--usage-failure); }
.usage-meter.is-cancelled { --usage-fill: var(--usage-cancelled); }
.usage-meter::-webkit-meter-inner-element { block-size: 100%; }
.usage-meter::-webkit-meter-bar { height: 100%; border: 0; border-radius: inherit; background: transparent; }
.usage-meter::-webkit-meter-optimum-value { border-radius: inherit; background: var(--usage-fill); }
.usage-meter::-moz-meter-bar { border-radius: inherit; background: var(--usage-fill); }
.usage-trend-bars .usage-meter {
  --usage-track: transparent;
  writing-mode: vertical-lr;
  direction: rtl;
  height: 100%;
  max-width: 2rem;
  border-radius: .22rem .22rem 0 0;
}
.usage-trend-bars .usage-meter:hover { --usage-track: var(--selected); }
.usage-table { font-variant-numeric: tabular-nums; }
.usage-table th:first-child { width: 23%; }
/* 通用状态标签禁止换行，长协议名会溢出到请求数列。协议是模型的附属说明，单独占行并允许折行。 */
.usage-table .state { display: block; white-space: normal; margin: .15rem 0 0; padding: 0; border: 0; font-size: var(--text-ui-sm); }
.usage-table .num { text-align: end; }
@media (max-width: 44rem) {
  .usage-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .usage-highlights > div:nth-child(3) { grid-column: 1 / -1; }
  .usage-charts { grid-template-columns: minmax(0, 1fr); }
  .usage-chart { padding-inline: .75rem; }
  .usage-report dl[class="facts"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .usage-table :is(th, td) { padding-inline: .2rem; }
  .usage-table th:first-child { width: 32%; }
  .usage-table th:nth-child(2) { width: 13%; }
  .usage-table .usage-outcome { display: none; }
  /* 原有五等分布局会把员工标识断成多行。保留原生表头供读屏使用，窄屏固定每人两组字段。 */
  .employee-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .employee-table, .employee-table tbody { display: block; }
  .employee-table tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)) auto; gap: .65rem; border-bottom: 1px solid var(--line); padding-block: .85rem; }
  .employee-table td { min-width: 0; border: 0; padding: 0; }
  .employee-table td[data-label]::before { content: attr(data-label) / ""; display: block; margin-bottom: .2rem; color: var(--muted); font-size: var(--text-ui-sm); }
  .employee-table td:last-child { grid-area: 1 / 3 / 3; }
  .employee-table td:last-child a { min-height: 2.75rem; width: 100%; }
}
/* 服务页共享表单语言：安静分组、明确帮助文字与完整的操作区域。 */
.page-description { color: var(--muted); margin: -.5rem 0 1.75rem; max-width: 60rem; }
.section-header, .resource-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem; margin-bottom: 1rem; }
.section-header h2 { margin: 0; }
.section-header h3, .resource-header h3 { margin: 0; min-width: 0; }
.section-header > .actions, .resource-header > .actions { margin: 0; }
.endpoint-card .section-header > h3 { flex: 1 1 12rem; }
.resource-header .resource-label { flex: 1 1 10rem; min-width: 0; }
.service-card { border: 1px solid var(--line); border-radius: .65rem; padding: 1.25rem; min-width: 0; }
.service-card + .service-card, .add-resource, .model-options, .context-help { margin-top: 1rem; }
.service-card details > summary, .service-card > summary { padding: .1rem 0; }
.service-card details[open] > summary, .service-card[open] > summary { margin-bottom: 1.25rem; }
.service-card .facts + .hint { margin-top: 1rem; }
.resource-list { list-style: none; padding: 0; display: grid; gap: .85rem; }
.resource-row { border-block-end: 1px solid var(--line); padding: .85rem 0; min-width: 0; }
.resource-row > summary { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; }
.resource-row > summary::before { content: "+"; color: var(--muted); }
.resource-row[open] > summary::before { content: "−"; }
.resource-row .hint { margin-inline-start: auto; }
.resource-row[open] > summary { margin-bottom: 1rem; }
.resource-row > form { margin-top: .75rem; }
.badge, .state { display: inline-flex; align-items: center; border: 1px solid var(--line); border-radius: 99px; padding: .1rem .55rem; color: var(--muted); font-size: var(--text-ui-caption); font-weight: 450; vertical-align: middle; }
.field { display: flex; flex-direction: column; gap: .45rem; font-weight: 550; }
.field small { font-weight: 400; line-height: 1.5; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.1rem; }
.check-field { display: flex; flex-direction: row; align-items: center; gap: .6rem; color: var(--muted); font-size: var(--text-ui-caption); }
.check-field input { width: 1rem; height: 1rem; accent-color: var(--brand); }
.scope-list { list-style: none; padding: 0; }
.scope-list li { display: grid; grid-template-columns: 5rem minmax(0,1fr); gap: 1rem; padding: 1rem 0; border-bottom: 1px solid var(--line); }
.scope-list li span { color: var(--muted); }
.scope-list + .hint { margin-top: 1rem; }
button:disabled { opacity: .55; cursor: not-allowed; }
input:focus-visible, textarea:focus-visible, select:focus-visible { border-color: var(--brand); outline-offset: 2px; }
input[type="file"] { font-size: var(--text-ui-caption); }
input[type="file"]::file-selector-button { font: inherit; color: var(--ink); background: var(--selected); border: 0; border-radius: .25rem; padding: .2rem .55rem; margin-inline-end: .65rem; cursor: pointer; }
.resource-list:empty { display: none; }
.context-help p, .model-options > p { margin-block: .75rem; }
.task-connection { gap: .8rem; }
.task-field-grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(7rem, 1fr); gap: .8rem 1rem; }
.task-field-grid > *, .task-mapping-row > * { min-width: 0; }
.task-advanced > .fields { margin-top: .65rem; }
.task-map-heading, .task-channel { display: flex; flex-wrap: wrap; align-items: end; gap: .65rem; }
.task-map-heading { align-items: center; margin-bottom: .6rem; }
.task-map-heading h2 { margin: 0; }
.task-channel > label { width: min(100%, 16rem); }
.task-mapping-list { border-top: 1px solid var(--line); }
.task-mapping-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr); gap: 1rem; align-items: center; padding: .5rem 0; border-bottom: 1px solid var(--line); }
.task-mapping-row strong, .task-mapping-row small { display: block; overflow-wrap: anywhere; }
.task-mapping-row small { color: var(--muted); }
@media (max-width: 60rem) {
  .form-grid { grid-template-columns: minmax(0, 1fr); }
  .service-shortcuts { grid-template-columns: minmax(0, 1fr); gap: .5rem; }
  .service-shortcuts a { grid-template-columns: minmax(7rem, 1fr) auto auto; padding: .8rem; }
  .service-shortcuts strong { font-size: var(--text-ui-base); text-align: end; }
  .service-shortcuts a > svg { grid-area: auto; }
}
@media (max-width: 44rem) {
  .task-field-grid { grid-template-columns: minmax(0, 1fr); }
  .task-mapping-row { gap: .5rem; }
  body { display: block; }
  .sidebar { position: static; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: .5rem; height: auto; padding: .65rem 1rem; overflow: visible; border: 0; border-bottom: 1px solid var(--line); }
  .sidebar::after { display: none; }
  .brand { grid-column: 1; grid-row: 1; padding: 0; font-size: var(--text-ui-base); }
  .navigation, .progress { grid-column: 1 / -1; grid-row: 2; }
  .navigation { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .navigation:has(a:nth-of-type(9)) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .navigation svg, .nav-group { display: none; }
  .navigation a { justify-content: center; padding: .25rem 0; min-height: 2.75rem; font-size: var(--text-ui-caption); }
  .navigation a[aria-current] { box-shadow: inset 0 -2px var(--brand); }
  .progress ol { display: flex; flex-wrap: wrap; }
  .progress p { margin: 0 0 .25rem; }
  .progress li { padding: .4rem .5rem; }
  .sidebar-footer { grid-column: 2; grid-row: 1; gap: .75rem; margin: 0; border: 0; padding: 0; }
  main, main.compact { padding: 1.5rem 1rem 2.5rem; }
  input:not([type="checkbox"]), select, textarea { font-size: var(--text-mobile-input-safe); }
  button, .usage-filter > button, .protocols label { min-height: 2.75rem; }
  .service-card { padding: 1rem; }
  .overview-services + section .facts > div { padding-inline: .9rem; }
}
@media (max-width: 23rem) {
  .navigation { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
.admin-login {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto 1fr;
  min-height: 100dvh;
  background: var(--sidebar);
}
.admin-login .sidebar {
  position: static;
  display: flex;
  flex-direction: row;
  justify-content: space-between;
  align-items: center;
  gap: .75rem;
  height: auto;
  padding: 1rem clamp(1rem, 3.5vw, 3rem);
  border: 0;
}
.admin-login .sidebar::after { display: none; }
.admin-login .brand, .admin-login .sidebar-footer { border: 0; margin: 0; padding: 0; }
.admin-login .sidebar-footer a { display: inline-flex; min-height: 2.75rem; align-items: center; }
.admin-login main {
  align-self: center;
  width: min(26rem, calc(100% - 2rem));
  margin: 1rem auto clamp(2rem, 10vh, 7rem);
  padding: clamp(1.25rem, 4vw, 2rem);
  border: 1px solid var(--line);
  border-radius: .75rem;
  background: var(--canvas);
}
.admin-login .fields { gap: 1.1rem; }
.admin-login button { width: 100%; min-height: 2.75rem; margin-top: .5rem; }
`;
