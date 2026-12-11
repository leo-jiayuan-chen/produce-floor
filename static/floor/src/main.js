// Floor map page. Draws the isometric produce floor from the getFloor
// resolver and sends decisions back; every change returns the fresh floor.

import { invoke, router, rovo, view } from '@forge/bridge';
import { AGENT_KEY, APP_NAME } from '../../shared/brand.js';
import { afterPortalCheck, waitsForPortal } from '../../shared/setup-note.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (c) => '$' + (c / 100).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const icon = (id, cls = '') => `<svg class="ic ${cls}" aria-hidden="true"><use href="#${id}"/></svg>`;
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

const STATE = {
  ok: { label: 'Clear', icon: 'i-ok', rank: 1, plate: '#D3F1E2', line: '#4BCE97', kick: '#4BCE97' },
  p3: { label: 'P3', icon: 'i-p3', rank: 2, plate: '#FFF0B3', line: '#E2B203', kick: '#E2B203' },
  p2: { label: 'P2', icon: 'i-p2', rank: 3, plate: '#FFD2B3', line: '#F38A3F', kick: '#E56910' },
  p1: { label: 'P1 hazard', icon: 'i-p1', rank: 4, plate: '#FFC7C2', line: '#C9372C', kick: '#C9372C' },
};
const TYPE = {
  hazard: { label: 'Hazard', icon: 'i-drop' },
  damaged: { label: 'Damaged', icon: 'i-damaged' },
  gap: { label: 'Gap', icon: 'i-gap' },
  price: { label: 'Price tag', icon: 'i-price' },
};
const ACTION = {
  markdown30: { cls: 'stk-m30', icon: 'i-percent' },
  markdown50: { cls: 'stk-m50', icon: 'i-percent' },
  value_bag: { cls: 'stk-bag', icon: 'i-bag' },
  juicing: { cls: 'stk-juice', icon: 'i-juice' },
  dump: { cls: 'stk-dump', icon: 'i-bin' },
};
const REASON = {
  near_expiry: { label: 'Near expiry', cls: 'why-expiry', icon: 'i-hourglass' },
  expired: { label: 'Expired', cls: 'why-expired', icon: 'i-hourglass' },
  slow_seller: { label: 'Slow seller', cls: 'why-slow', icon: 'i-slow' },
};
const AVATAR = ['#6E5DC6', '#0C66E4', '#1F845A', '#227D9B', '#943D73', '#A54800', '#5E4DB2', '#206A83'];

/* ---------- state ---------- */
let D = null;            // adapted floor payload
let ME = { staffId: null };
// What the page last loaded: the store's revision and when, so the minute
// check can skip reloading the whole floor when nothing changed.
// rev: last change seen; gen: which demo store the page shows (sent with each decision).
const SEEN = { rev: null, at: 0, gen: null };
const seen = (res) => { SEEN.rev = res.rev ?? null; SEEN.at = Date.now(); if (res.gen !== undefined) SEEN.gen = res.gen; };
const UI = {
  view: 'status', selected: null, busy: false, rovo: false, setupOpen: false, projects: null, resetArmed: false, error: null,
  flash: null,       // { where, text }: the short message after an action
  setupBusy: null,   // what set-up is doing right now
  setupDraft: null,  // what was typed in the set-up form
  setupDone: null,   // what set-up found, shown until dismissed
  siteUrl: null,
};

/* ---------- messages after an action ---------- */
const DONE_VERB = {
  markdown30: 'Marked down 30%', markdown50: 'Marked down 50%', value_bag: 'Value bagged', juicing: 'Bagged for juicing',
  dump: 'Dumped', restock: 'Restocked', out_until_delivery: 'Out until delivery', duplicate: 'Closed as a duplicate',
};
const DONE_LABEL = { 'Reprint tag': 'Tag reprinted', 'Make safe': 'Made safe' };
/** "Marked down 30%: 8 bunches Basil. $6.20 recovered, $14.48 shrink." */
function doneText(d, batch) {
  const verb = DONE_VERB[d.decision] ?? DONE_LABEL[d.label] ?? `${d.label} done`;
  let s = `${verb}: ${d.what ?? d.ref}${batch ? '' : ` (${d.ref})`}.`;
  if (d.recoveredCents > 0) s += ` ${money(d.recoveredCents)} recovered, ${money(d.shrinkCents ?? 0)} shrink.`;
  else if (d.shrinkCents > 0) s += ` ${money(d.shrinkCents)} shrink at cost.`;
  else if (d.decision === 'duplicate') s += ' Nothing booked twice.';
  if (d.closedInJira) s += ' Closed in Jira.';
  return s;
}
// Screen readers hear every message from one polite live region.
function announce(text) {
  const el = $('#announce');
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 60);
}
function setFlash(where, text) {
  const f = { where, text };
  UI.flash = f;
  announce(text);
  setTimeout(() => {
    if (UI.flash !== f) return;
    UI.flash = null;
    document.querySelectorAll('.flash').forEach((el) => { el.classList.add('is-out'); setTimeout(() => el.remove(), 200); });
  }, 5000);
}
const flashBar = (where) => (UI.flash?.where === where
  ? `<div class="flash" aria-hidden="true">${icon('i-ok')}<span>${esc(UI.flash.text)}</span></div>` : '');

/* ---------- what set-up found, kept until dismissed ---------- */
const NOTE_KEY = 'produce-floor:setup-note';
function loadSetupNote() {
  try { return JSON.parse(localStorage.getItem(NOTE_KEY) ?? 'null'); } catch { return null; }
}
function saveSetupNote(v) {
  UI.setupDone = v;
  try { if (v) localStorage.setItem(NOTE_KEY, JSON.stringify(v)); else localStorage.removeItem(NOTE_KEY); } catch { /* storage blocked */ }
}
UI.setupDone = loadSetupNote();
const sitePath = (path) => (UI.siteUrl ? UI.siteUrl.replace(/\/$/, '') : '') + path;
const portalPath = (p) => (p?.portalId ? `/servicedesk/customer/portal/${p.portalId}` : null);
// A request type the app added waits under Unassigned until it has a category.
const requestTypesPath = (p, unassigned) => `/jira/servicedesk/projects/${encodeURIComponent(p.key)}/settings/request-types${unassigned ? '/unassigned' : ''}`;
function setupSummary(p, s) {
  const rt = s.requestType;
  const head = `${p.name} (${p.key}) is ${s.created ? 'set up' : 'connected'}.`;
  return [head, rt?.id ? `Floor reports go to the request type "${rt.name}".` : '', rt?.note ? `Next step: ${rt.note}` : ''].filter(Boolean).join(' ');
}

function adapt(f) {
  const staff = Object.fromEntries(Object.entries(f.staff).map(([id, s], k) => [id, { ...s, color: AVATAR[k % AVATAR.length] }]));
  return {
    ...f,
    staff,
    items: f.items.map((i) => ({ ...i, n: Number(String(i.pri).slice(1)) || 4 })),
    zoneById: Object.fromEntries(f.zones.map((z) => [z.id, z])),
  };
}

const ZONE = (id) => D.zoneById[id] ?? { id, name: id, pin: id, code: '', fixtureName: '', open: 0, overdue: 0, cents: 0, risk: 'ok' };
const PRODUCT = (id) => D.products[id] ?? { name: id, color: '#8CC05A', r: 0.13 };
// The app sends items most urgent first (priority, then due time). Keep that
// order; within a priority, items waiting for a delivery go last. Sorting on
// the shown "HH:MM" would put 00:05 tomorrow before 23:42 tonight.
const zoneItems = (id) => D.items.filter((i) => i.zone === id).sort(waitingLast);
const waitingLast = (a, b) => a.n - b.n || (a.due.s === 'paused') - (b.due.s === 'paused');
const hasGap = (zoneId, pid) => D.items.some((i) => i.zone === zoneId && i.type === 'gap' && i.product === pid);
const itemTitle = (i) => i.productName ?? i.title;

function itemDetail(i) {
  if (i.type === 'damaged') return `${i.qty ?? ''} · Grade ${i.grade}${i.note ? ` (${i.note})` : ''}`;
  if (i.type === 'gap') {
    if (i.status === 'waiting') return 'Out until the next delivery';
    const m = /gap, (.*)$/.exec(i.title);
    return m ? cap(m[1]) : 'Shelf empty';
  }
  if (i.type === 'price') {
    const m = /: (.*)$/.exec(i.title);
    return m ? cap(m[1]) : 'Price tag';
  }
  return i.note ? cap(i.note) : i.title;
}
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function avatar(id) {
  const s = D.staff[id];
  if (!s) return '';
  return `<span class="av" style="background:${s.color}">${esc(s.name.split(' ').map((w) => w[0]).join('').slice(0, 2))}</span>`;
}
function who(id) {
  const s = D.staff[id];
  return s ? `<span class="it-who">${avatar(id)}${esc(s.name)}</span>` : '<span class="it-who">Opening shift</span>';
}
const priClass = (n) => 'p' + Math.min(n, 3);
const priBadge = (n, extra = '') => `<span class="pb ${priClass(n)}">${icon('i-p' + Math.min(n, 3))}P${n}${extra}</span>`;
function stateTag(state) {
  const st = STATE[state];
  return `<span class="pb ${state}">${icon(st.icon)}${st.label}</span>`;
}
function dueChip(d) {
  if (d.s === 'over') return `<span class="due due-over">${icon('i-clock')}Overdue ${esc(d.lateText ?? `${d.late} min`)}</span>`;
  if (d.s === 'paused' && d.due) return `<span class="due due-soon">${icon('i-clock')}Delivery was due ${d.at} · restocked?</span>`;
  if (d.s === 'paused') return `<span class="due due-paused">${d.at ? `Next delivery ${d.at}` : 'Waiting for delivery'}</span>`;
  if (d.s === 'soon') return `<span class="due due-soon">${icon('i-clock')}Due ${d.at} · ${d.left} min left</span>`;
  return `<span class="due">Due ${d.at}</span>`;
}
function reasonNote(r) {
  if (r.reason === 'slow_seller') return `${r.daysToSell} days of stock · ${plural(r.daysRemaining, 'day')} left`;
  if (r.reason === 'expired') return 'Past shelf life';
  return r.daysRemaining === 0 ? 'Last day on shelf' : `${plural(r.daysRemaining, 'day')} left`;
}

/* ---------- map colours: status or money at risk ---------- */
const HEAT = ['#FFF1C9', '#FFD480', '#FBA54A', '#EC6A3A', '#D2412F'];
const HEAT_ZERO = { plate: '#EEF1F4', line: '#B3B9C4', kick: '#8590A2' };
const mix = (a, b, t) => {
  const x = parseInt(a.slice(1), 16), y = parseInt(b.slice(1), 16);
  const c = [16, 8, 0].map((sh) => Math.round(((x >> sh) & 255) + (((y >> sh) & 255) - ((x >> sh) & 255)) * t));
  return '#' + ((1 << 24) | (c[0] << 16) | (c[1] << 8) | c[2]).toString(16).slice(1);
};
const heatMax = () => Math.max(0, ...D.zones.map((z) => z.cents));
function heatColor(cents) {
  const t = Math.min(1, cents / Math.max(1, heatMax())) * (HEAT.length - 1), k = Math.min(HEAT.length - 2, Math.floor(t));
  return mix(HEAT[k], HEAT[k + 1], t - k);
}
/** Plate, outline and kick-band colours for a zone in the current view. */
function zoneLook(z) {
  if (UI.view !== 'heat') return { ...STATE[z.risk], hatch: z.risk === 'p1', bold: z.risk === 'p1' };
  if (!z.cents) return HEAT_ZERO;
  const c = heatColor(z.cents);
  return { plate: c, line: mix(c, '#5C1A10', 0.38), kick: mix(c, '#5C1A10', 0.22) };
}

/* ---------- backend ---------- */
async function call(name, payload = {}) {
  try {
    const res = await invoke(name, payload);
    return res ?? { error: 'No answer from the app' };
  } catch (e) {
    return { error: e?.message ?? String(e) };
  }
}
function take(res) {
  if (res.error) { UI.error = res.error; renderError(); return false; }
  UI.error = res.done?.jira ? `Saved here, but the Jira request was not updated: ${res.done.jira}` : null;
  if (res.floor) { D = adapt(res.floor); ME = res.me ?? ME; seen(res); }
  renderAll();
  return true;
}
let version = 0;   // bumped by every action, so an older refresh never lands on top
async function refresh() {
  if (!D || UI.busy) return;
  const v = version;
  const res = await call('getFloor');
  if (res.error || !res.floor || v !== version || UI.busy) return;
  seen(res);
  D = adapt(res.floor);
  ME = res.me ?? ME;
  const keep = focusKey(document.activeElement);
  renderAll();
  if (keep && (!document.activeElement || document.activeElement === document.body)) $(keep)?.focus({ preventScroll: true });
}
// A refresh redraws the page; keep the keyboard on the same pin or control.
function focusKey(el) {
  if (!el || el === document.body) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  if (el.matches('#panel h2')) return '#panel h2';
  if (el.matches('.pin') && el.dataset.zone) return `.pin${el.classList.contains('pin-hz') ? '.pin-hz' : ':not(.pin-hz)'}[data-zone="${CSS.escape(el.dataset.zone)}"]`;
  if (el.dataset.view) return `#viewTog [data-view="${CSS.escape(el.dataset.view)}"]`;
  if (el.dataset.act && (el.dataset.ref || el.dataset.batch)) {
    const own = el.dataset.ref ? `[data-ref="${CSS.escape(el.dataset.ref)}"]` : `[data-batch="${CSS.escape(el.dataset.batch)}"]`;
    return `[data-act="${CSS.escape(el.dataset.act)}"]${own}[data-decision="${CSS.escape(el.dataset.decision ?? '')}"]`;
  }
  return null;
}
// After an action the page re-renders; put focus back where the user was
// working instead of dropping it to the top of the page.
function restoreFocus(where) {
  if (!where || (document.activeElement && document.activeElement !== document.body)) return;
  const target = where === 'panel' ? $('#panel h2') : where === 'markdown' ? $('#mdTitle') : null;
  if (!target) return;
  target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
}
async function act(btn, name, payload, { say, where: at } = {}) {
  if (UI.busy) return undefined;
  UI.busy = true;
  version += 1;
  const where = at ?? (btn?.closest('#panel') ? 'panel' : btn?.closest('#mdList') ? 'markdown' : null);
  document.body.classList.add('is-busy');
  btn?.classList.add('is-busy');
  if (btn) btn.disabled = true;
  const res = await call(name, payload);
  UI.busy = false;
  document.body.classList.remove('is-busy');
  // Set before the page redraws, so the message is drawn with it.
  const text = !res.error && say ? say(res) : null;
  if (text) setFlash(where ?? 'setup', text);
  if (take(res)) restoreFocus(where);
  else {
    if (btn) { btn.disabled = false; btn.classList.remove('is-busy'); }
    // The floor may have moved on (closed in Jira, done by someone else).
    refresh();
  }
  return res;
}

/* ---------- header, alerts, errors ---------- */
function renderHeader() {
  $('#appName').textContent = APP_NAME;
  $('#storeName').textContent = D.store.name;
  $('#storeNow').textContent = D.store.now;
  document.title = `${APP_NAME} · Floor map`;
  const open = D.items.filter((i) => i.status === 'open');
  const damaged = sum(D.items.filter((i) => i.type === 'damaged'), (i) => i.counted);
  const lost = sum(D.items.filter((i) => i.type === 'gap'), (i) => i.counted);
  const md = sum(D.markdown, (m) => m.cents);
  const count = (n) => open.filter((i) => Math.min(i.n, 3) === n).length;
  const over = open.filter((i) => i.due.s === 'over');
  $('#kpis').innerHTML = `
    <div class="kpi kpi-risk"><span class="kpi-l">At risk today</span><span class="kpi-v">${D.kpis.atRisk.text}</span>
      <span class="kpi-split" aria-hidden="true">${[['dmg', damaged], ['lost', lost], ['md', md]].map(([k, v]) => (v ? `<i class="sp-${k}" style="flex-grow:${v}"></i>` : '')).join('')}</span>
      <span class="kpi-s"><span><i class="sp-dmg"></i>Damaged <b>${money(damaged)}</b></span><span><i class="sp-lost"></i>Lost sales <b>${money(lost)}</b></span><span><i class="sp-md"></i>Markdown <b>${money(md)}</b></span></span></div>
    <div class="kpi"><span class="kpi-l">Open items</span><span class="kpi-v">${D.kpis.open}</span>
      <span class="kpi-s">${[1, 2, 3].filter((n) => count(n)).map((n) => priBadge(n, ' ' + count(n))).join(' ')}</span></div>
    <div class="kpi kpi-over${over.length ? ' is-over' : ''}"><span class="kpi-l">Overdue</span><span class="kpi-v">${icon('i-clock')}${D.kpis.overdue}</span><span class="kpi-s">${over.length ? `<span>Longest <b>${esc(D.kpis.longestOverdue)}</b></span>` : ''}</span></div>`;
}

function renderAlerts() {
  $('#alerts').innerHTML = D.items.filter((i) => i.n === 1 && i.status === 'open' && !i.heldBack).map((i) => `
    <div class="alert" role="alert">
      ${icon('i-p1', 'big')}
      <div class="alert-t"><b>P1 ${TYPE[i.type].label.toLowerCase()} · ${esc(itemTitle(i))}</b><span>${esc(ZONE(i.zone).name)}${i.note ? ` · ${esc(i.note)}` : ''}</span></div>
      ${D.staff[i.who] ? `<span class="alert-who">${avatar(i.who)}${esc(D.staff[i.who].name)}</span>` : ''}
      ${dueChip(i.due)}
      <button type="button" data-zone="${esc(i.zone)}" data-reveal="1">Show zone</button>
    </div>`).join('');
}

function renderError() {
  const button = D
    ? '<button type="button" class="btn btn-sm" data-act="dismiss">Dismiss</button>'
    : '<button type="button" class="btn btn-sm" data-act="retry">Try again</button>';
  $('#err').innerHTML = UI.error
    ? `<div class="err" role="alert">${icon('i-p2')}<span>${esc(UI.error)}</span>${button}</div>`
    : '';
}

/* ---------- project setup ---------- */
function setupNote(p) {
  const s = UI.setupDone;
  if (!s || !p || s.key !== p.key) return '';
  const rt = s.requestType;
  const portal = portalPath(p);
  return `<div class="pj-done">
      <div class="pj-done-t">
        <p>${icon('i-ok')}<span><b>${esc(p.name)} (${esc(p.key)}) is ${s.created ? 'set up' : 'connected'}.</b>${rt?.id ? ` Floor reports go to the request type <b>${esc(rt.name)}</b>${rt.onPortal ? ', which is on the customer portal' : ''}.` : ''}</span></p>
        ${portal ? `<p class="pj-link"><span>Customer portal:</span><button type="button" class="lnk" data-act="open" data-url="${esc(portal)}">${esc(sitePath(portal))}</button></p>` : ''}
        ${rt?.note ? `<p class="pj-next"><b>Next step:</b> <span>${esc(rt.note)}</span> <button type="button" class="lnk" data-act="open" data-url="${esc(requestTypesPath(p, rt.unassigned))}">Open request types</button></p>` : ''}
      </div>
      <button type="button" class="btn btn-sm" data-act="dismissSetup">Dismiss</button>
    </div>`;
}

function renderSetup() {
  const p = D.project;
  const busy = UI.setupBusy;
  const off = busy ? ' disabled' : '';
  const draft = UI.setupDraft ?? {};
  const staffOptions = ['<option value="">Not on the roster</option>']
    .concat(Object.entries(D.staff).map(([id, s]) => `<option value="${esc(id)}"${ME.staffId === id ? ' selected' : ''}>${esc(s.name)}</option>`)).join('');
  const reset = UI.resetArmed
    ? `<span class="pj-confirm">Rebuild the demo data up to now? Requests from Jira are kept.</span><button type="button" class="btn btn-danger" data-act="loadDemo">Load demo store</button><button type="button" class="btn" data-act="disarm">Cancel</button>`
    : `<button type="button" class="btn" data-act="armReset"${off}>Load demo store</button>`;
  const bar = p ? `
    <div class="pj">
      <div class="pj-name">${icon('i-list')}<span>Floor reports</span><b>${esc(p.name)}</b><span class="pj-key">${esc(p.key)}</span></div>
      <div class="pj-acts">
        <button type="button" class="btn btn-primary" data-act="queue">Open queue</button>
        <label class="pj-me"><span>I'm on the roster as</span><select data-act="linkMe">${staffOptions}</select></label>
        <button type="button" class="btn" data-act="toggleSetup"${off}>${UI.setupOpen ? 'Close' : 'Change project'}</button>
        ${reset}
      </div>
    </div>` : `
    <div class="pj pj-none">
      <div class="pj-name">${icon('i-list')}<b>Connect a service project for floor reports</b></div>
      <div class="pj-acts">${reset}</div>
    </div>`;
  const form = !p || UI.setupOpen || busy ? `
    <div class="su">
      ${busy ? `<div class="su-busy"><span class="spin" aria-hidden="true"></span><span>${esc(busy)}</span></div>` : ''}
      <form class="su-row" data-form="create">
        <span class="su-l">New project</span>
        <input name="name" value="${esc(draft.name ?? 'Produce Floor')}" aria-label="Project name" maxlength="80" required${off}>
        <input name="key" value="${esc(draft.key ?? 'PF')}" aria-label="Project key" maxlength="10" pattern="[A-Za-z][A-Za-z0-9]{1,9}" required class="su-key"${off}>
        <button type="submit" class="btn btn-primary"${off}>Set up project</button>
      </form>
      <form class="su-row" data-form="use">
        <span class="su-l">Or use</span>
        <select name="id" aria-label="Existing service project"${off}>${UI.projects == null ? '<option value="">Loading projects</option>'
          : UI.projects.length ? UI.projects.map((x) => `<option value="${esc(x.id)}"${(draft.useId ?? p?.id) === x.id ? ' selected' : ''}>${esc(x.name)} (${esc(x.key)})</option>`).join('')
            : '<option value="">No service projects yet</option>'}</select>
        <button type="submit" class="btn"${UI.projects?.length && !busy ? '' : ' disabled'}>Use project</button>
      </form>
    </div>` : '';
  $('#setup').innerHTML = `<section class="setup">${bar}${setupNote(p)}${form}${flashBar('setup')}</section>`;
  if (form && UI.projects === null) {
    UI.projects = undefined;
    call('listProjects').then((res) => {
      UI.projects = res.projects ?? [];
      if (res.error) { UI.error = res.error; renderError(); }
      renderSetup();
    });
  }
}

// The next step asks for the request type on the portal, which is done in
// Jira. Look whether it is done when the page opens, when someone comes back
// to it (the note's link opens Jira in another tab) and each minute, at most
// every 15 seconds and only while the note waits for it.
let portalCheckAt = 0;
async function recheckPortal() {
  if (!waitsForPortal(UI.setupDone, D?.project) || Date.now() - portalCheckAt < 15_000) return;
  portalCheckAt = Date.now();
  const res = await call('requestTypeStatus');
  if (res.error) return;
  // Read the note again: it may have been dismissed or replaced meanwhile.
  const next = afterPortalCheck(UI.setupDone, res);
  if (next === UI.setupDone) return;
  saveSetupNote(next);
  announce(`"${next.requestType.name}" is on the customer portal now.`);
  // Redrawing the set-up form would drop what is being typed into it.
  if (!UI.setupOpen && !UI.setupBusy) renderSetup();
}

/** Set up or connect a project; it can take about a minute, so say so. */
async function setUpProject(kind, payload) {
  if (UI.busy) return;
  if (kind === 'create') UI.setupDraft = { name: payload.name, key: payload.key };
  UI.setupBusy = kind === 'create' ? 'Creating the service project... This takes up to a minute.' : 'Connecting the project...';
  announce(UI.setupBusy);
  renderSetup();
  const res = await act(null, kind === 'create' ? 'createProject' : 'useProject', payload);
  UI.setupBusy = null;
  if (res && !res.error && D.project) {
    UI.setupOpen = false;
    UI.setupDraft = null;
    if (kind === 'create') UI.projects = null;
    saveSetupNote({ key: D.project.key, created: kind === 'create', requestType: res.requestType ?? null });
    announce(setupSummary(D.project, UI.setupDone));
  }
  renderSetup();
}

/* ---------- zone panel ---------- */
function decisionButtons(list, attrs) {
  return list.map((d, k) => `<button type="button" class="btn btn-sm${k === 0 ? ' btn-primary' : ''}" ${attrs} data-decision="${esc(d.key)}">${k === 0 ? icon('i-arrow') : ''}${esc(d.label)}</button>`).join('');
}

function itemRow(i) {
  const amount = !i.cents ? ''
    : i.heldBack ? `<b>${money(i.cents)}</b><span class="k">not counted</span>`
      : `<b>${money(i.cents)}</b><span class="k">${i.type === 'gap' ? 'lost sales' : 'stock'}</span>`;
  const key = i.issueKey
    ? `<button type="button" class="it-key lnk" data-act="issue" data-key="${esc(i.issueKey)}">${esc(i.issueKey)}</button>`
    : `<span class="it-key">${esc(i.key)}</span>`;
  const why = i.reasons.length
    ? `<details class="it-why"><summary>Why P${i.n}</summary><ul>${i.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></details>` : '';
  return `<li class="it it-${priClass(i.n)}">
    <div>${priBadge(i.n)}</div>
    <div>
      <div class="it-type">${icon(TYPE[i.type].icon)}${TYPE[i.type].label}${key}</div>
      <div class="it-p">${esc(itemTitle(i))}</div>
      <div class="it-d">${esc(itemDetail(i))}</div>
      <div class="it-f">${who(i.who)}${dueChip(i.due)}${i.duplicateOf ? `<span class="due dup">Possible duplicate of ${esc(i.duplicateOf)}</span>` : ''}</div>
    </div>
    <div class="it-r">${amount}</div>
    <div class="it-acts">${decisionButtons(i.decisions, `data-act="decide" data-ref="${esc(i.key)}"`)}</div>
    ${why}
  </li>`;
}

function batchRow(m) {
  const first = m.decisions[0];
  const style = ACTION[first?.key] ?? { cls: 'stk-dump', icon: 'i-arrow' };
  const rest = m.decisions.slice(1);
  return `<li class="bt-row">
    <div class="bt-t"><b>${esc(m.productName)}</b><span>${esc(m.qty)} · ${esc(reasonNote(m))}</span></div>
    <div class="bt-r"><b>${money(m.cents)}</b>
      <span class="bt-acts">${first ? `<button type="button" class="stk ${style.cls}" data-act="batch" data-batch="${esc(m.batchId)}" data-decision="${esc(first.key)}">${icon(style.icon)}${esc(first.label)}</button>` : ''}
      ${rest.map((d) => `<button type="button" class="alt" data-act="batch" data-batch="${esc(m.batchId)}" data-decision="${esc(d.key)}">${esc(d.label)}</button>`).join('')}</span>
    </div>
  </li>`;
}

function renderPanel(id) {
  const z = ZONE(id);
  const items = zoneItems(id);
  const batches = D.markdown.filter((m) => m.zone === id);
  const ask = UI.rovo ? `<button type="button" class="btn" data-act="askZone">${icon('i-chat')}Ask ${esc(APP_NAME)}</button>` : '';
  const queue = D.project ? '<button type="button" class="btn btn-primary" data-act="queue">Open in queue</button>' : '';
  const total = D.kpis.atRisk.cents, share = total ? Math.round((100 * z.cents) / total) : 0;
  $('#panel').innerHTML = `
    <div class="pn-head st-${z.risk}">
      <div><div class="pn-code">${esc(z.code)} · ${esc(z.fixtureName)}</div><h2>${esc(z.name)}</h2></div>
      ${stateTag(z.risk)}
    </div>
    <div class="pn-stats">
      <div class="pn-risk"><span>At risk</span><b>${money(z.cents)}</b>${z.cents ? `<span class="pn-share"><i><i style="width:${share}%"></i></i><em>${share}% of floor</em></span>` : ''}</div>
      <div><span>Open</span><b>${z.open}</b></div>
      <div class="${z.overdue ? 'is-over' : ''}"><span>Overdue</span><b>${z.overdue ? icon('i-clock') : ''}${z.overdue}</b></div>
    </div>
    ${flashBar('panel')}
    ${items.length ? `<ol class="pn-items">${items.map(itemRow).join('')}</ol>` : `<div class="pn-empty">${icon('i-ok')}No open items</div>`}
    ${batches.length ? `<div class="pn-sec">${icon('i-hourglass')}Markdown here</div><ul class="pn-batches">${batches.map(batchRow).join('')}</ul>` : ''}
    ${queue || ask ? `<div class="pn-actions">${queue}${ask}</div>` : ''}`;
}

/* ---------- markdown, shrink, handover ---------- */
function renderMarkdown() {
  const rows = D.markdown;
  $('#mdNote').innerHTML = flashBar('markdown');
  $('#mdSum').innerHTML = `<span><b>${rows.length}</b> ${rows.length === 1 ? 'batch' : 'batches'}</span><span><b>${money(sum(rows, (r) => r.cents))}</b> at risk</span><span>Recovers <b>${money(sum(rows, (r) => r.recoveredCents))}</b></span>`;
  if (!rows.length) { $('#mdList').innerHTML = `<div class="pn-empty">${icon('i-ok')}Nothing to mark down</div>`; return; }
  $('#mdList').innerHTML = '<div class="md-row md-head"><span>Product</span><span>Batch</span><span>Action</span><span>Reason</span><span class="r">At risk</span></div>' +
    rows.map((r) => {
      const first = r.decisions[0];
      const a = ACTION[first?.key] ?? { cls: 'stk-dump', icon: 'i-arrow' };
      const w = REASON[r.reason] ?? REASON.near_expiry;
      return `<div class="md-row">
        <span class="md-prod"><b>${esc(r.productName)}</b><span>${esc(ZONE(r.zone).name)}<span class="q"> · ${esc(r.qty)}</span></span></span>
        <span class="md-qty">${esc(r.qty)}</span>
        <span class="md-act">${first ? `<button type="button" class="stk ${a.cls}" data-act="batch" data-batch="${esc(r.batchId)}" data-decision="${esc(first.key)}">${icon(a.icon)}${esc(first.label)}</button>` : ''}${r.decisions.slice(1).map((d) => `<button type="button" class="alt" data-act="batch" data-batch="${esc(r.batchId)}" data-decision="${esc(d.key)}">${esc(d.label)}</button>`).join('')}</span>
        <span class="md-why"><span class="why ${w.cls}">${icon(w.icon)}${w.label}</span><span class="why-n">${esc(reasonNote(r))}</span></span>
        <span class="md-amt">${money(r.cents)}</span>
      </div>`;
    }).join('');
}

function change(c, goodWhenDown = true) {
  if (!c || c.pct === null || c.pct === undefined || !Number.isFinite(c.pct)) return '';
  const good = goodWhenDown ? c.pct <= 0 : c.pct >= 0;
  return `<span class="chg ${good ? 'chg-good' : 'chg-bad'}">${esc(c.change)}</span>`;
}

function renderShrink() {
  const s = D.shrink;
  const max = Math.max(1, ...s.byZone.map((z) => z.shrink.cents + z.lostSales.cents));
  // The app sends last week while nothing is booked yet this week.
  const last = s.period === 'last week';
  const day = (t) => t.replace(/ \d\d:\d\d$/, '');
  // The map's short names: the full ones start alike ("Multideck: ...") and get cut off.
  const shortZone = (name) => D.zones.find((z) => z.name === name)?.pin ?? name;
  $('#shrink').innerHTML = `
    <header class="card-h"><h2>${icon('i-slow')}Shrink ${last ? 'last week' : 'this week'}</h2><span class="card-meta">${last ? `${esc(day(s.from))} – ${esc(day(s.to))}` : `Since ${esc(day(s.from))}`}</span></header>
    <div class="sh-kpis">
      <div><span>Shrink at cost</span><b>${s.shrinkAtCost.now.text}</b>${change(s.shrinkAtCost)}</div>
      <div><span>Lost sales</span><b>${s.lostSales.now.text}</b>${change(s.lostSales)}</div>
      <div><span>Recovered</span><b>${s.recovered.text}</b></div>
    </div>
    <div class="sh-vs">Against ${esc(s.comparedWith)}: shrink ${s.shrinkAtCost.before.text}, lost sales ${s.lostSales.before.text}</div>
    <h3 class="card-s">Where it went</h3>
    <ul class="bars">${s.byZone.map((z) => `<li>
      <span class="bar-l" title="${esc(z.zone)}">${esc(shortZone(z.zone))}</span>
      <span class="bar"><i class="bar-s" style="width:${(100 * z.shrink.cents) / max}%"></i><i class="bar-ls" style="width:${(100 * z.lostSales.cents) / max}%"></i></span>
      <span class="bar-v">${z.shrink.text}<em>${z.lostSales.cents ? ` + ${z.lostSales.text}` : ''}</em></span></li>`).join('')}</ul>
    <div class="bars-key"><span><i class="bar-s"></i>Shrink at cost</span><span><i class="bar-ls"></i>Lost sales</span></div>
    <h3 class="card-s">Top products</h3>
    <ol class="tops">${s.topProducts.map((p) => `<li><span>${esc(p.product)}</span><b>${p.shrink.text}</b></li>`).join('')}</ol>`;
}

function renderHandover() {
  const h = D.handover;
  const onShift = h.onShift.map((line) => {
    const m = /^(.*) \((\w+), (.*)\)$/.exec(line);
    return m ? `<li><b>${esc(m[1])}</b><span>${m[2] === 'lead' ? 'Lead · ' : ''}${esc(m[3])}</span></li>` : `<li><b>${esc(line)}</b></li>`;
  }).join('');
  const since = h.shiftStarted ? h.shiftStarted.replace(/^\w+ \d+ \w+ /, '') : null;
  $('#handover').innerHTML = `
    <header class="card-h"><h2>${icon('i-time')}Shift handover</h2>${since ? `<span class="card-meta">Since ${esc(since)}</span>` : ''}</header>
    <div class="sh-kpis">
      <div><span>Open</span><b>${h.openCount}</b></div>
      <div><span>Done this shift</span><b>${h.doneThisShift.length}</b></div>
      <div><span>Shrink this shift</span><b>${h.shrinkThisShift.text}</b></div>
    </div>
    <h3 class="card-s">Do first</h3>
    ${h.doFirst.length ? `<ol class="ho-first">${h.doFirst.map((r) => `<li>
      ${priBadge(Number(r.priority.slice(1)))}
      <div><b>${esc(r.what)}</b><span>${esc(r.zone)} · ${esc(r.assignee)}</span></div>
      <span class="ho-due${/^overdue/.test(r.due) ? ' is-over' : ''}">${esc(cap(r.due))}</span></li>`).join('')}</ol>` : `<div class="pn-empty">${icon('i-ok')}Nothing open</div>`}
    ${h.waitingForDelivery.length ? `<h3 class="card-s">Waiting for delivery</h3><ul class="ho-list">${h.waitingForDelivery.map((x) => `<li><b>${esc(x.product)}</b> · ${esc(x.ref)}${x.expected ? ` · next delivery ${esc(x.expected)}` : ''}</li>`).join('')}</ul>` : ''}
    <h3 class="card-s">On shift</h3>
    <ul class="ho-staff">${onShift || '<li><b>Nobody on shift</b></li>'}</ul>
    ${UI.rovo ? `<div class="card-f"><button type="button" class="btn" data-act="askHandover">${icon('i-chat')}Write it up in ${esc(APP_NAME)}</button></div>` : ''}`;
}

/* ---------- isometric floor renderer ---------- */
const MapView = (() => {
  const S = 40;
  const CX = Math.cos(Math.PI / 6);
  const SY = 0.5;
  const PAD = 30, SLAB = 0.35;
  let fl, ox, oy, VB;
  const P = (x, y, z = 0) => [(x - y) * CX * S + ox, (x + y) * SY * S - z * S + oy];
  const n1 = (v) => Math.round(v * 10) / 10;
  const pts = (a) => a.map((p) => n1(p[0]) + ',' + n1(p[1])).join(' ');
  const poly = (a, attr = '') => `<polygon points="${pts(a)}" ${attr}/>`;
  const top = (x, y, w, d, z) => [P(x, y, z), P(x + w, y, z), P(x + w, y + d, z), P(x, y + d, z)];
  const front = (x, Y, w, z0, z1) => [P(x, Y, z0), P(x + w, Y, z0), P(x + w, Y, z1), P(x, Y, z1)];
  const side = (X, y, d, z0, z1) => [P(X, y, z0), P(X, y + d, z0), P(X, y + d, z1), P(X, y, z1)];
  const EDGE = 'stroke="rgba(9,30,66,.25)" stroke-width=".8" stroke-linejoin="round"';
  const gid = (pid) => 'pg-' + String(pid).replace(/[^a-z0-9_-]/gi, '_');

  function shade(hex, k) {
    const n = parseInt(hex.slice(1), 16), t = k < 0 ? 0 : 255, a = Math.abs(k);
    const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v + (t - v) * a));
    return '#' + ((1 << 24) | (c[0] << 16) | (c[1] << 8) | c[2]).toString(16).slice(1);
  }
  function box(x, y, w, d, z0, h, c) {
    const z1 = z0 + h;
    return poly(top(x, y, w, d, z1), `fill="${c.top}" ${EDGE}`) +
      poly(front(x, y + d, w, z0, z1), `fill="${c.front}" ${EDGE}`) +
      poly(side(x + w, y, d, z0, z1), `fill="${c.side}" ${EDGE}`);
  }
  const band = (x, y, w, d, z0, z1, col) =>
    poly(front(x, y + d, w, z0, z1), `fill="${col}"`) + poly(side(x + w, y, d, z0, z1), `fill="${shade(col, -0.18)}"`);
  const emptyTray = (x, y, w, d, z) =>
    poly(top(x, y, w, d, z + 0.01), 'fill="#5E6C84" fill-opacity=".22" stroke="#44546F" stroke-width="1.3" stroke-dasharray="4 3"');

  // Each piece picks one of three tones, the same one on every render.
  const TONE = ['', '', '-l', '-d', '', '-d', '-l'];
  const tone = (i, j, L = 0) => TONE[((((i + 1) * 73856093) ^ ((j + 1) * 19349663) ^ ((L + 1) * 83492791)) >>> 0) % TONE.length];
  function fruit(pid, x, y, z, r, v = '') {
    const p = PRODUCT(pid), [px, py] = P(x, y, z + r * 0.75);
    if (p.shape === 'long')
      return `<ellipse cx="${n1(px)}" cy="${n1(py)}" rx="${n1(r * S * 1.9)}" ry="${n1(r * S * 0.8)}" transform="rotate(30 ${n1(px)} ${n1(py)})" fill="url(#${gid(pid)}${v})"/>`;
    return `<circle cx="${n1(px)}" cy="${n1(py)}" r="${n1(r * S)}" fill="url(#${gid(pid)}${v})"/>`;
  }
  const seg = (a, b, attr) => `<line x1="${n1(a[0])}" y1="${n1(a[1])}" x2="${n1(b[0])}" y2="${n1(b[1])}" ${attr}/>`;
  /** Shelf-edge price ticket on a front face, centred on cx. */
  function ticket(pid, cx, Y, zTop, tw = 0.5) {
    const x = cx - tw / 2;
    return poly(front(x, Y, tw, zTop - 0.2, zTop), 'fill="#FFFFFF" stroke="rgba(9,30,66,.4)" stroke-width=".6"') +
      poly(front(x + 0.04, Y, 0.11, zTop - 0.16, zTop - 0.04), `fill="${PRODUCT(pid).color}"`) +
      poly(front(x + 0.19, Y, tw - 0.24, zTop - 0.12, zTop - 0.07), 'fill="#172B4D"');
  }
  function pile(pid, x, y, w, d, z, layers = 2) {
    const p = PRODUCT(pid), r = p.r || 0.15, long = p.shape === 'long';
    let s = '';
    for (let L = 0; L < layers; L++) {
      const ins = L * r * 0.95, zz = z + L * r * 1.05, ww = w - 2 * ins, dd = d - 2 * ins;
      if (ww < r * 2 || dd < r * 2) break;
      const nx = Math.max(1, Math.floor(ww / (long ? r * 3.9 : r * 2.02))), ny = Math.max(1, Math.floor(dd / (r * 2.02)));
      const gx = ww / nx, gy = dd / ny;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) s += fruit(pid, x + ins + gx * (i + 0.5), y + ins + gy * (j + 0.5), zz, r, tone(i, j, L));
    }
    return s;
  }
  function punnetGrid(pid, x, y, w, d, z) {
    const nx = Math.max(1, Math.floor(w / 0.3)), ny = Math.max(1, Math.floor(d / 0.24)), gw = w / nx, gd = d / ny;
    const col = PRODUCT(pid).color;
    let s = '';
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const px = x + i * gw + 0.02, py = y + j * gd + 0.02, pw = gw - 0.04, pd = gd - 0.04;
      s += poly(top(px, py, pw, pd, z + 0.1), `fill="${shade(col, -0.25)}" stroke="rgba(255,255,255,.75)" stroke-width=".8"`);
      for (const [u, v] of [[0.28, 0.3], [0.72, 0.3], [0.3, 0.72], [0.7, 0.74], [0.5, 0.5]]) {
        const [cx, cy] = P(px + pw * u, py + pd * v, z + 0.12);
        s += `<circle cx="${n1(cx)}" cy="${n1(cy)}" r="${n1(0.045 * S)}" fill="url(#${gid(pid)})"/>`;
      }
      s += poly(front(px, py + pd, pw, z, z + 0.1), 'fill="rgba(255,255,255,.6)"');
    }
    return s;
  }
  function fillSegment(zone, pid, x, y, w, d, z) {
    if (hasGap(zone.id, pid)) return emptyTray(x, y, w, d, z);
    return PRODUCT(pid).shape === 'punnet' ? punnetGrid(pid, x, y, w, d, z) : pile(pid, x, y, w, d, z);
  }

  const TIMBER = { top: '#B8986B', front: '#C9A97C', side: '#A88A5E' };
  const BIN = { top: '#626F86', front: '#44546F', side: '#2C3E5D' };
  const WHITE = { top: '#F7F8F9', front: '#E9EBEE', side: '#CDD2D9' };

  function table(z, st) {
    const [x, y, w, d] = z.fixture.at, h = z.fixture.h, n = z.stock.length, sw = w / Math.max(1, n);
    let s = box(x, y, w, d, 0, h, TIMBER);
    const SLAT = 'stroke="rgba(70,45,15,.2)" stroke-width="1"';
    for (const f of [0.36, 0.68]) {
      const zs = 0.16 + (h - 0.16) * f;
      s += seg(P(x, y + d, zs), P(x + w, y + d, zs), SLAT) + seg(P(x + w, y, zs), P(x + w, y + d, zs), SLAT);
    }
    for (let k = 1; k < n; k++) s += seg(P(x + k * sw, y + d, 0.16), P(x + k * sw, y + d, h), 'stroke="rgba(70,45,15,.35)" stroke-width="1"');
    s += band(x, y, w, d, 0, 0.16, st.kick);
    s += poly(top(x + 0.06, y + 0.06, w - 0.12, d - 0.12, h + 0.004), 'fill="#9C7E55"');
    z.stock.forEach((pid, k) => { s += fillSegment(z, pid, x + k * sw + 0.08, y + 0.1, sw - 0.16, d - 0.2, h); });
    z.stock.forEach((pid, k) => { s += ticket(pid, x + (k + 0.5) * sw, y + d + 0.004, h - 0.07, Math.min(0.5, sw - 0.2)); });
    return s;
  }
  function punnetChiller(z, st) {
    const [x, y, w, d] = z.fixture.at, h = z.fixture.h, n = z.stock.length, sw = w / Math.max(1, n);
    let s = box(x, y, w, d, 0, h, WHITE);
    s += band(x, y, w, d, 0, 0.16, st.kick);
    s += poly(front(x + 0.1, y + d, w - 0.2, 0.3, 0.42), 'fill="#B3B9C4"');
    s += poly(top(x + 0.08, y + 0.08, w - 0.16, d - 0.16, h + 0.004), 'fill="#CFE1F3"');
    z.stock.forEach((pid, k) => { s += fillSegment(z, pid, x + k * sw + 0.1, y + 0.14, sw - 0.18, d - 0.28, h); });
    z.stock.forEach((pid, k) => { s += ticket(pid, x + (k + 0.5) * sw, y + d + 0.004, h - 0.08, Math.min(0.5, sw - 0.2)); });
    return s;
  }
  function bins(z, st) {
    const [x, y, w, d] = z.fixture.at, h = z.fixture.h, { cols, rows } = z.fixture;
    let s = box(x, y, w, d, 0, 0.14, { top: st.kick, front: st.kick, side: shade(st.kick, -0.18) });
    const bw = w / cols, bd = d / rows, g = 0.06;
    let k = 0;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const pid = z.stock.length ? z.stock[k++ % z.stock.length] : null, bx = x + c * bw + g, by = y + r * bd + g, ww = bw - 2 * g, dd = bd - 2 * g;
      s += box(bx, by, ww, dd, 0.14, h - 0.14, BIN);
      s += poly(top(bx + 0.06, by + 0.06, ww - 0.12, dd - 0.12, h + 0.002), 'fill="#1D2125"');
      s += seg(P(bx, by + dd, h), P(bx + ww, by + dd, h), 'stroke="#8C9BB5" stroke-width="1.2"') + seg(P(bx + ww, by, h), P(bx + ww, by + dd, h), 'stroke="#6B7A94" stroke-width="1.2"');
      if (!pid) continue;
      s += hasGap(z.id, pid) ? emptyTray(bx + 0.08, by + 0.08, ww - 0.16, dd - 0.16, h - 0.1)
        : pile(pid, bx + 0.08, by + 0.08, ww - 0.16, dd - 0.16, h - 0.14, 2);
      if (r === rows - 1) s += ticket(pid, bx + ww / 2, by + dd + 0.004, h - 0.12);
    }
    return s;
  }
  function shelfItems(pid, x, Y, w, zl) {
    const p = PRODUCT(pid);
    let s = '';
    if (p.shape === 'pack') {
      const n = Math.max(1, Math.floor(w / 0.22)), gw = w / n;
      for (let i = 0; i < n; i++) {
        s += poly(front(x + i * gw + 0.02, Y, gw - 0.04, zl + 0.01, zl + 0.27), `fill="url(#${gid(pid)})" stroke="rgba(255,255,255,.55)" stroke-width=".6"`);
        s += poly(front(x + i * gw + 0.05, Y, gw - 0.1, zl + 0.15, zl + 0.21), 'fill="#fff" fill-opacity=".85"');
      }
      return s;
    }
    const r = p.r || 0.13, n = Math.max(1, Math.floor(w / (r * 1.75))), gw = w / n;
    for (let row = 0; row < 2; row++) for (let i = 0; i < n; i++) {
      const [cx, cy] = P(x + gw * (i + 0.5) + row * gw * 0.3, Y - 0.28 + row * 0.26, zl + r * (row ? 0.9 : 1.3));
      s += `<circle cx="${n1(cx)}" cy="${n1(cy)}" r="${n1(r * S * 0.95)}" fill="url(#${gid(pid)}${tone(i, row)})"/>`;
    }
    return s;
  }
  function multideck(z, st) {
    const [x, y, w, d] = z.fixture.at, h = z.fixture.h, F = y + d, bays = z.fixture.bays, bw = w / bays;
    const levels = [0.42, 0.8, 1.17, 1.52];
    let s = box(x, y, w, d, 0, h, { top: '#F4F5F7', front: 'url(#interior)', side: '#D9DDE3' });
    s += poly(front(x, F, w, 0, 0.42), 'fill="#626F86"') + band(x, y, w, d, 0, 0.16, st.kick);
    for (let l = 0; l < levels.length; l++) {
      const zl = levels[l];
      s += poly([P(x, F, zl), P(x + w, F, zl), P(x + w, F + 0.12, zl - 0.03), P(x, F + 0.12, zl - 0.03)], 'fill="#C7D1DB"');
      for (let b = 0; b < bays && z.stock.length; b++) {
        const pid = z.stock[(b * 2 + (l < 2 ? 1 : 0)) % z.stock.length], bx = x + b * bw + 0.08, bww = bw - 0.16;
        if (hasGap(z.id, pid)) s += poly(front(bx, F - 0.02, bww, zl + 0.03, zl + 0.3), 'fill="none" stroke="#B3B9C4" stroke-width="1.2" stroke-dasharray="4 3"');
        else s += shelfItems(pid, bx, F - 0.02, bww, zl);
      }
      // Price rail on the shelf edge, one ticket per facing.
      s += poly(front(x, F + 0.12, w, zl - 0.11, zl - 0.03), 'fill="#F7F8F9" stroke="rgba(9,30,66,.18)" stroke-width=".5"');
      for (let b = 0; b < bays && z.stock.length; b++) for (const u of [0.28, 0.72])
        s += poly(front(x + (b + u) * bw - 0.16, F + 0.12, 0.32, zl - 0.1, zl - 0.04), 'fill="#FFE380"');
    }
    for (let b = 1; b < bays; b++) {
      const a = P(x + b * bw, F, 0.42), c = P(x + b * bw, F, h - 0.36);
      s += `<line x1="${n1(a[0])}" y1="${n1(a[1])}" x2="${n1(c[0])}" y2="${n1(c[1])}" stroke="#8590A2" stroke-width="2"/>`;
    }
    s += box(x, y, w, d + 0.12, h - 0.36, 0.36, { top: '#FAFBFC', front: '#FFFFFF', side: '#E4E7EB' });
    const l0 = P(x, F + 0.12, h - 0.37), l1 = P(x + w, F + 0.12, h - 0.37);
    s += `<line x1="${n1(l0[0])}" y1="${n1(l0[1])}" x2="${n1(l1[0])}" y2="${n1(l1[1])}" stroke="#85B8FF" stroke-width="2.5"/>`;
    for (let b = 0; b < bays; b++) {
      const [tx, ty] = P(x + b * bw + bw / 2 - 0.3, F + 0.12, h - 0.25);
      s += `<text transform="matrix(${CX},${SY},0,1,${n1(tx)},${n1(ty)})" font-size="10" font-weight="700" letter-spacing="1" fill="#44546F" font-family="var(--font)">BAY ${z.fixture.firstBay + b}</text>`;
    }
    return s;
  }
  function markdownShelf(z, st) {
    const [x, y, w, d] = z.fixture.at, h = z.fixture.h, F = y + d;
    let s = box(x, y, w, d, 0, h, { top: '#DCDFE4', front: '#EEF1F4', side: '#B3B9C4' });
    s += band(x, y, w, d, 0, 0.16, st.kick);
    const BAGS = [['#D8BC8E', '#C4A574', '#A98A5D'], ['#F08A3C', '#D9732A', '#B85E1F'], ['#D5463A', '#BC382D', '#9E2D24'], ['#8CBF4F', '#77A93D', '#5F8C2F']];
    [0.18, 0.62, 1.04].forEach((zl, li) => {
      s += poly(front(x, F, w, zl - 0.04, zl), 'fill="#8590A2"');
      const n = Math.floor((w - 0.2) / 0.42);
      for (let i = 0; i < n; i++) {
        const c = BAGS[(i + li * 2) % BAGS.length], bx = x + 0.12 + i * 0.42;
        s += box(bx, F - 0.36, 0.32, 0.3, zl, 0.3, { top: c[0], front: c[1], side: c[2] });
        s += poly(front(bx + 0.08, F - 0.06, 0.16, zl + 0.12, zl + 0.23), 'fill="#FFE01B" stroke="#946F00" stroke-width=".5"');
      }
    });
    s += box(x, F - 0.04, w, 0.08, h, 0.28, { top: '#E2B203', front: '#FFE380', side: '#E2B203' });
    const [tx, ty] = P(x + 0.3, F + 0.04, h + 0.06);
    s += `<text transform="matrix(${CX},${SY},0,1,${n1(tx)},${n1(ty)})" font-size="10" font-weight="800" letter-spacing="1.5" fill="#533F04" font-family="var(--font)">MARKDOWN</text>`;
    return s;
  }
  const FIXTURE = { multideck, table, punnet: punnetChiller, bins, shelf: markdownShelf };

  function room() {
    const { w: W, d: Dp, wallH: H } = fl, t = 0.18;
    let s = poly(front(0, Dp, W, -SLAB, 0), 'fill="#CDD2D9"') + poly(side(W, 0, Dp, -SLAB, 0), 'fill="#B3B9C4"');
    s += poly(top(0, 0, W, Dp, 0), 'fill="#F6F7F9"');
    // Checker floor tiles, one metre each.
    let tiles = '';
    for (let j = 0; j < Dp; j++) for (let i = (j % 2 ? 0 : 1); i < W; i += 2) {
      const q = top(i, j, Math.min(1, W - i), Math.min(1, Dp - j), 0);
      tiles += `M${pts(q).replace(/ /g, 'L')}Z`;
    }
    s += `<path d="${tiles}" fill="#EBEEF2"/>`;
    s += poly(top(0, 0, W, Dp, 0), 'fill="url(#floorLight)"');
    s += poly(front(0, 0, W, 0, H), 'fill="url(#wallA)"') + poly(side(0, 0, Dp, 0, H), 'fill="url(#wallB)"');
    s += poly(front(0, 0, W, H - 0.62, H - 0.4), 'fill="#1F845A"') + poly(side(0, 0, Dp, H - 0.62, H - 0.4), 'fill="#19704C"');
    s += poly(front(0, 0, W, 0, 0.14), 'fill="#B3B9C4"') + poly(side(0, 0, Dp, 0, 0.14), 'fill="#A5ADBA"');
    s += poly([P(-t, -t, H), P(W, -t, H), P(W, 0, H), P(0, 0, H), P(0, Dp, H), P(-t, Dp, H)], 'fill="#C1C7D0"');
    s += poly(side(W, -t, t, 0, H), 'fill="#A5ADBA"') + poly(front(-t, Dp, t, 0, H), 'fill="#B3B9C4"');
    const [e0, e1] = fl.entrance;
    s += poly(top(e0, Dp - 0.62, e1 - e0, 0.5, 0.003), 'fill="#44546F" fill-opacity=".9"');
    const [tx, ty] = P(e0 + 0.45, Dp - 0.22, 0.01);
    s += `<text transform="matrix(${CX},${SY},${-CX},${SY},${n1(tx)},${n1(ty)})" font-size="13" font-weight="700" letter-spacing="2" fill="#FFFFFF" font-family="var(--font)">ENTRANCE</text>`;
    return s;
  }
  function plate(z) {
    const [x, y, w, d] = z.plate, st = zoneLook(z), q = top(x, y, w, d, 0.006);
    // Keyboard and screen readers use the pin buttons; the plate is for the mouse.
    return `<g class="plate" data-zone="${esc(z.id)}">` +
      poly(q, `class="pl" fill="${st.plate}" fill-opacity="${UI.view === 'heat' ? 0.9 : 1}" stroke="${st.line}" stroke-width="${st.bold ? 2.5 : 1.5}"`) +
      (st.hatch ? poly(q, 'fill="url(#hatch)" pointer-events="none"') : '') + '</g>';
  }
  function shadow(z) {
    const [x, y, w, d] = z.fixture.at;
    return poly(top(x + 0.12, y + 0.16, w, d, 0), 'fill="rgba(9,30,66,.22)" filter="url(#soft)"');
  }
  function puddle(it) {
    const [hx, hy] = it.spot, ptsA = [];
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2, rr = 0.72 * (1 + 0.16 * Math.sin(k * 2.3) + 0.08 * Math.cos(k * 3.7));
      ptsA.push(P(hx + Math.cos(a) * rr, hy + Math.sin(a) * rr * 0.62, 0.01));
    }
    const [cx, cy] = P(hx, hy, 0.01), rx = 1.2247 * 0.95 * S, ry = 0.7071 * 0.95 * S;
    return poly(ptsA, 'fill="#579DFF" fill-opacity=".42" stroke="#1D7AFC" stroke-opacity=".6" stroke-width="1.2" stroke-linejoin="round"') +
      `<ellipse class="hz-ring" cx="${n1(cx)}" cy="${n1(cy)}" rx="${n1(rx)}" ry="${n1(ry)}" fill="none" stroke="#C9372C" stroke-width="3"/>` +
      `<ellipse class="hz-ring r2" cx="${n1(cx)}" cy="${n1(cy)}" rx="${n1(rx)}" ry="${n1(ry)}" fill="none" stroke="#C9372C" stroke-width="3"/>`;
  }
  function wetSign(it) {
    const [hx, hy] = it.spot, x = hx + 0.95, y = hy + 0.05, hw = 0.24, hd = 0.2, H = 0.85;
    const frontP = [P(x - hw, y + hd, 0), P(x + hw, y + hd, 0), P(x + hw, y + 0.02, H), P(x - hw, y + 0.02, H)];
    const sideP = [P(x + hw, y - hd, 0), P(x + hw, y + hd, 0), P(x + hw, y + 0.02, H)];
    const [ix, iy] = P(x, y + hd * 0.55, H * 0.48);
    return poly(sideP, 'fill="#CF9F02" stroke="#533F04" stroke-width=".8"') +
      poly(frontP, 'fill="#F5CD47" stroke="#533F04" stroke-width=".8" stroke-linejoin="round"') +
      `<path d="M${n1(ix)} ${n1(iy - 9)} l8 13 h-16 z" fill="#172B4D"/><rect x="${n1(ix - 1)}" y="${n1(iy - 4.5)}" width="2" height="5" fill="#F5CD47"/>`;
  }
  function defs() {
    const grads = Object.entries(D.products).map(([id, p]) =>
      [['', 0], ['-l', 0.14], ['-d', -0.13]].map(([v, k]) => { const c = k ? shade(p.color, k) : p.color; return `<radialGradient id="${gid(id)}${v}" cx=".36" cy=".3" r=".78"><stop offset="0" stop-color="${shade(c, 0.4)}"/><stop offset=".55" stop-color="${c}"/><stop offset="1" stop-color="${shade(c, -0.34)}"/></radialGradient>`; }).join('')).join('');
    return `<defs>${grads}
      <linearGradient id="interior" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1D2125"/><stop offset="1" stop-color="#38414A"/></linearGradient>
      <linearGradient id="wallA" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E9ECF0"/><stop offset="1" stop-color="#DDE1E6"/></linearGradient>
      <linearGradient id="wallB" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#DCDFE4"/><stop offset="1" stop-color="#CED3DA"/></linearGradient>
      <linearGradient id="floorLight" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#091E42" stop-opacity=".05"/></linearGradient>
      <pattern id="hatch" patternUnits="userSpaceOnUse" width="12" height="12" patternTransform="rotate(30)"><rect width="5" height="12" fill="#C9372C" fill-opacity=".32"/></pattern>
      <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="4"/></filter></defs>`;
  }

  let anchors = [];
  function render(svg) {
    fl = D.floor;
    ox = fl.d * CX * S + PAD; oy = fl.wallH * S + PAD;
    VB = { w: (fl.w + fl.d) * CX * S + PAD * 2, h: (fl.wallH + (fl.w + fl.d) * SY + SLAB) * S + PAD * 2 };
    svg.setAttribute('viewBox', `0 0 ${n1(VB.w)} ${n1(VB.h)}`);
    const hazards = D.items.filter((i) => i.spot);
    let s = defs() + room();
    s += D.zones.map(plate).join('');
    s += hazards.map(puddle).join('');
    s += D.zones.map(shadow).join('');
    const solids = D.zones.map((z) => ({ key: z.fixture.at[0] + z.fixture.at[1], svg: `<g class="fx" data-zone="${esc(z.id)}">${(FIXTURE[z.fixture.kind] ?? table)(z, zoneLook(z))}</g>` }))
      .concat(hazards.map((i) => ({ key: i.spot[0] + i.spot[1], svg: `<g class="fx" data-zone="${esc(i.zone)}">${wetSign(i)}</g>` })))
      .sort((a, b) => a.key - b.key);
    s += solids.map((o) => o.svg).join('');
    svg.innerHTML = s;

    const frac = (pt) => ({ x: pt[0] / VB.w, y: pt[1] / VB.h });
    anchors = D.zones.map((z) => {
      const [x, y, w, d] = z.fixture.at, h = z.fixture.h, px = x + w * (z.fixture.pinX ?? 0.5);
      const pt = z.fixture.kind === 'multideck' ? P(px, y + d + 0.12, h) : P(px, y + d / 2, h + (z.fixture.kind === 'shelf' ? 0.34 : 0.3));
      return { kind: 'zone', zone: z.id, ...frac(pt) };
    }).concat(hazards.map((i) => {
      const [hx, hy] = i.spot, c = P(hx, hy, 0.01), rx = 1.2247 * 0.95 * S, ry = 0.7071 * 0.95 * S, sg = P(hx + 0.95, hy + 0.05, 0.95);
      const k0 = frac([Math.min(c[0] - rx, sg[0] - 12), Math.min(c[1] - ry, sg[1])]), k1 = frac([Math.max(c[0] + rx, sg[0] + 12), c[1] + ry]);
      return { kind: 'hazard', zone: i.zone, item: i.key, ...frac(c), keep: { x0: k0.x, y0: k0.y, x1: k1.x, y1: k1.y } };
    }));
    return anchors;
  }
  function highlight(svg, id) {
    svg.querySelectorAll('[data-zone]').forEach((g) => g.classList.toggle('sel', g.dataset.zone === id));
  }
  function hover(svg, id) {
    svg.querySelectorAll('[data-zone]').forEach((g) => g.classList.toggle('hov', g.dataset.zone === id));
  }
  return { render, highlight, hover };
})();

/* ---------- pins over the map ---------- */
const Pins = (() => {
  let host, stage, anchors = [];
  const CANDIDATES = [];
  for (let lift = 12; lift <= 120; lift += 6) for (const dx of [0, -36, 36, -72, 72, -108, 108, -144, 144]) CANDIDATES.push([lift, dx]);
  CANDIDATES.sort((a, b) => (a[0] + Math.abs(a[1]) * 0.5) - (b[0] + Math.abs(b[1]) * 0.5));
  const rankOf = (el) => (el.classList.contains('pin-hz') ? 9 : STATE[ZONE(el.dataset.zone).risk].rank);

  function pinHTML(a, idx) {
    if (a.kind === 'hazard') {
      const it = D.items.find((i) => i.key === a.item);
      return `<button type="button" class="pin pin-hz" data-zone="${esc(a.zone)}" data-i="${idx}" aria-label="P1 hazard: ${esc(itemTitle(it))}, ${esc(ZONE(a.zone).name)}">${icon('i-p1')}${esc(itemTitle(it))}</button>`;
    }
    const z = ZONE(a.zone), st = STATE[z.risk];
    const label = `${z.name}: ${z.open} open, ${z.overdue} overdue, ${money(z.cents)} at risk`;
    if (UI.view === 'heat') {
      return `<button type="button" class="pin pin-heat${z.cents ? '' : ' is-zero'}" data-zone="${esc(a.zone)}" data-i="${idx}" aria-label="${esc(label)}">` +
        `<i class="pin-sw" style="background:${zoneLook(z).plate};box-shadow:inset 0 0 0 1.5px ${zoneLook(z).line}"></i><span class="pin-l">${esc(z.pin)}</span>` +
        (z.cents ? `<b class="pin-m">${money(z.cents)}</b>` : '') + '</button>';
    }
    return `<button type="button" class="pin st-${z.risk}" data-zone="${esc(a.zone)}" data-i="${idx}" aria-label="${esc(label)}">` +
      `<span class="pin-n">${icon(st.icon)}${z.open || ''}</span><span class="pin-l">${esc(z.pin)}</span>` +
      (z.cents ? `<span class="pin-a">${money(z.cents)}</span>` : '') +
      (z.overdue ? `<span class="pin-o">${icon('i-clock')}${z.overdue}</span>` : '') + '</button>';
  }
  // Pins drop in the first time they appear and pop when a zone gains a report.
  let seen = null;
  function mount(hostEl, stageEl, list) {
    host = hostEl; stage = stageEl; anchors = list;
    host.innerHTML = '<svg class="stems"></svg>' + anchors.map(pinHTML).join('');
    const now = new Map(anchors.map((a) => [a.item ?? a.zone, a.kind === 'hazard' ? 1 : ZONE(a.zone).open]));
    host.querySelectorAll('.pin').forEach((el, k) => {
      const a = anchors[+el.dataset.i], key = a.item ?? a.zone;
      if (!seen) { el.classList.add('drop'); el.style.animationDelay = `${60 + k * 45}ms`; }
      else if (!seen.has(key)) el.classList.add('drop');
      else if (now.get(key) > seen.get(key)) el.classList.add('bump');
    });
    host.classList.toggle('first', !seen);
    seen = now;
    layout();
  }
  function hover(id) {
    host?.querySelectorAll('.pin').forEach((p) => p.classList.toggle('hov', p.dataset.zone === id));
  }
  function layout() {
    if (!host) return;
    const W = stage.clientWidth, H = stage.clientHeight, stems = [];
    if (!W || !H) return;
    const placed = anchors.filter((a) => a.keep).map((a) => ({ x: a.keep.x0 * W, y: a.keep.y0 * H, w: (a.keep.x1 - a.keep.x0) * W, h: (a.keep.y1 - a.keep.y0) * H }));
    const els = [...host.querySelectorAll('.pin')].sort((a, b) => rankOf(b) - rankOf(a));
    const hit = (r, q) => r.x < q.x + q.w + 4 && q.x < r.x + r.w + 4 && r.y < q.y + q.h + 4 && q.y < r.y + r.h + 4;
    for (const el of els) {
      const a = anchors[+el.dataset.i], ax = a.x * W, ay = a.y * H, w = el.offsetWidth, h = el.offsetHeight;
      let best = null;
      for (const [lift, dx] of CANDIDATES) {
        const cx = Math.min(Math.max(ax + dx, w / 2 + 4), W - w / 2 - 4);
        const r = { x: cx - w / 2, y: ay - lift - h, w, h };
        if (r.y < 2) continue;
        if (!placed.some((q) => hit(r, q))) { best = { cx, lift, r }; break; }
      }
      if (!best) { const cx = Math.min(Math.max(ax, w / 2 + 4), W - w / 2 - 4); best = { cx, lift: 12, r: { x: cx - w / 2, y: ay - 12 - h, w, h } }; }
      placed.push(best.r);
      el.style.left = best.cx + 'px';
      el.style.top = (ay - best.lift) + 'px';
      const col = el.classList.contains('pin-hz') ? '#C9372C' : zoneLook(ZONE(el.dataset.zone)).line;
      stems.push(`<line x1="${ax}" y1="${ay}" x2="${best.cx}" y2="${ay - best.lift}" stroke="${col}" stroke-width="2"/><circle cx="${ax}" cy="${ay}" r="4" fill="${col}" stroke="#fff" stroke-width="2"/>`);
    }
    const sv = host.querySelector('.stems');
    sv.setAttribute('width', W); sv.setAttribute('height', H);
    sv.innerHTML = stems.join('');
  }
  function highlight(id) { host?.querySelectorAll('.pin').forEach((p) => p.classList.toggle('sel', p.dataset.zone === id && !p.classList.contains('pin-hz'))); }
  function center(id) {
    const sc = $('#stageScroll'), pins = [...host.querySelectorAll(`.pin[data-zone="${CSS.escape(id)}"]`)];
    if (!pins.length || sc.scrollWidth <= sc.clientWidth) return;
    const l = Math.min(...pins.map((p) => p.offsetLeft - p.offsetWidth / 2)), r = Math.max(...pins.map((p) => p.offsetLeft + p.offsetWidth / 2));
    sc.scrollLeft = r - l > sc.clientWidth - 16 ? l - 8 : (l + r) / 2 - sc.clientWidth / 2;
  }
  return { mount, layout, highlight, center, hover };
})();

/* ---------- boot ---------- */
function defaultZone() {
  const ranked = [...D.zones].sort((a, b) => STATE[b.risk].rank - STATE[a.risk].rank || b.cents - a.cents);
  return ranked[0]?.id ?? null;
}
function select(id, opts = {}) {
  if (!id) return;
  UI.selected = id;
  renderPanel(id);
  MapView.highlight($('#map'), id);
  Pins.highlight(id);
  if (opts.reveal) { Pins.center(id); $('#stage').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }
}
function renderLegend() {
  $('#viewTog').innerHTML = [['status', 'Status'], ['heat', 'Money at risk']].map(([k, label]) =>
    `<button type="button" data-act="view" data-view="${k}" aria-pressed="${UI.view === k}">${label}</button>`).join('');
  $('#legend').classList.toggle('is-heat', UI.view === 'heat');
  if (UI.view === 'heat') {
    $('#legend').innerHTML = `<b>At risk now</b><span class="lg-scale">${money(0)}<i style="background:linear-gradient(90deg,${HEAT.join(',')})"></i>${money(heatMax())}</span>` +
      '<span class="lg-zero"><i></i>Nothing at risk</span>';
    return;
  }
  $('#legend').innerHTML = ['ok', 'p3', 'p2', 'p1'].map((k) => `<span class="lg-${k}">${icon(STATE[k].icon)}${STATE[k].label}</span>`).join('') +
    `<span class="lg-over"><b>${icon('i-clock')}</b>Overdue</span>`;
}
function renderAll() {
  $('#app').classList.remove('is-loading');
  renderHeader();
  renderError();
  renderSetup();
  renderAlerts();
  renderLegend();
  renderMarkdown();
  renderShrink();
  renderHandover();
  renderMap();
  if (!UI.selected || !D.zoneById[UI.selected]) UI.selected = defaultZone();
  select(UI.selected);
}
function renderMap() {
  Pins.mount($('#pins'), $('#stage'), MapView.render($('#map')));
}
function setView(view) {
  if (UI.view === view) return;
  UI.view = view;
  renderLegend();
  renderMap();
  MapView.highlight($('#map'), UI.selected);
  Pins.highlight(UI.selected);
  $('#stage').classList.remove('swap');
  void $('#stage').offsetWidth;
  $('#stage').classList.add('swap');
  $(`#viewTog [data-view="${view}"]`)?.focus();
}
// Pointing at a fixture, its floor plate or its pin lights up all three.
let hovered = null;
function setHover(id) {
  if (hovered === id) return;
  hovered = id;
  MapView.hover($('#map'), id);
  Pins.hover(id);
}
$('#stage').addEventListener('pointerover', (e) => setHover(e.target.closest('[data-zone]')?.dataset.zone ?? null));
$('#stage').addEventListener('pointerleave', () => setHover(null));

function openRovo(prompt) {
  rovo.open({ type: 'forge', agentKey: AGENT_KEY, agentName: APP_NAME, prompt }).catch((e) => {
    UI.error = `Could not open Rovo chat: ${e?.message ?? e}`;
    renderError();
  });
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (btn && btn.tagName !== 'SELECT') {
    const a = btn.dataset.act;
    if (a === 'decide') return act(btn, 'decide', { ref: btn.dataset.ref, decision: btn.dataset.decision, gen: SEEN.gen }, { say: (r) => (r.done ? doneText(r.done, false) : null) });
    if (a === 'batch') return act(btn, 'decideBatch', { batchId: btn.dataset.batch, decision: btn.dataset.decision, gen: SEEN.gen }, { say: (r) => (r.done ? doneText(r.done, true) : null) });
    if (a === 'view') return setView(btn.dataset.view);
    if (a === 'dismiss') { UI.error = null; return renderError(); }
    if (a === 'retry') { UI.error = null; renderError(); return boot(); }
    if (a === 'queue' && D.project) return router.open(`/jira/servicedesk/projects/${D.project.key}/queues`);
    if (a === 'issue') return router.open(`/browse/${btn.dataset.key}`);
    if (a === 'open') return router.open(btn.dataset.url);
    if (a === 'dismissSetup') { saveSetupNote(null); return renderSetup(); }
    if (a === 'toggleSetup') { UI.setupOpen = !UI.setupOpen; return renderSetup(); }
    if (a === 'armReset') { UI.resetArmed = true; return renderSetup(); }
    if (a === 'disarm') { UI.resetArmed = false; return renderSetup(); }
    if (a === 'loadDemo') {
      UI.resetArmed = false;
      return act(btn, 'loadDemo', {}, { where: 'setup', say: () => 'Demo store loaded up to now. Requests from Jira were kept.' });
    }
    if (a === 'askZone') return openRovo(`What is open in ${ZONE(UI.selected).name} and what should we do first?`);
    if (a === 'askHandover') return openRovo('Write my shift handover');
    return undefined;
  }
  const t = e.target.closest('[data-zone]');
  if (t) select(t.dataset.zone, { reveal: !!t.dataset.reveal });
  return undefined;
});
// Keep what is typed or picked in the set-up forms; any redraw of the page
// (an action, the minute refresh) builds them again from this.
document.addEventListener('input', (e) => {
  const form = e.target.closest?.('#setup form[data-form]');
  if (!form) return;
  const data = Object.fromEntries(new FormData(form));
  UI.setupDraft = { ...UI.setupDraft, ...(form.dataset.form === 'create' ? { name: data.name, key: data.key } : { useId: data.id }) };
});
document.addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-act="linkMe"]');
  if (!sel) return;
  // Busy or refused: put the picker back to what the app has saved.
  if (UI.busy) { renderSetup(); return; }
  const staffId = sel.value || null;
  const res = await act(null, 'linkMe', { staffId }, {
    where: 'setup',
    say: () => {
      const name = D.staff[staffId]?.name;
      return name ? `You are on the roster as ${name}. Work routed to ${name.split(' ')[0]} is assigned to you in Jira.` : 'You are no longer on the roster.';
    },
  });
  if (!res || res.error) renderSetup();
  // The page was redrawn; keep the keyboard on the picker.
  $('select[data-act="linkMe"]')?.focus();
});
document.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const btn = form.querySelector('button[type="submit"]');
  const data = Object.fromEntries(new FormData(form));
  if (!btn || btn.disabled) return;
  if (form.dataset.form === 'create') setUpProject('create', { name: data.name, key: data.key });
  else if (data.id) setUpProject('use', { id: data.id });
});
new ResizeObserver(() => Pins.layout()).observe($('#stage'));

// Keep due times and new reports current without a reload, but never while
// someone is in the middle of something on the page.
// Typing in a field or reading an open details box counts; a pin or button
// that kept focus after a click does not, or the page would stop updating.
function quiet() {
  const a = document.activeElement;
  const typing = a?.matches?.('input, select, textarea, [contenteditable="true"]');
  return !document.hidden && !UI.busy && !typing && !document.querySelector('details[open]');
}
// Each minute: one tiny read to see whether anything changed; the whole floor
// is read again only then, or every five minutes so due times stay right.
setInterval(async () => {
  recheckPortal();
  if (!quiet()) return;
  if (Date.now() - SEEN.at < 5 * 60_000 && SEEN.rev !== null) {
    const r = await call('floorRev');
    if (r.error || r.rev === SEEN.rev) return;
  }
  refresh();
}, 60_000);
// Back on the tab: reload only if it has been a while or something changed.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  recheckPortal();
  if (Date.now() - SEEN.at < 60_000) return;
  const r = await call('floorRev');
  if (!r.error && r.rev === SEEN.rev && Date.now() - SEEN.at < 5 * 60_000) return;
  refresh();
});

async function boot() {
  const res = await call('getFloor');
  if (res.error || !res.floor) {
    // Stay in the loading state so empty boxes are not shown as the store.
    UI.error = res.error ?? 'No answer from the app';
    renderError();
    return;
  }
  seen(res);
  D = adapt(res.floor);
  ME = res.me ?? ME;
  renderAll();
  recheckPortal();
}
view.getContext().then((c) => { UI.siteUrl = c?.siteUrl ?? null; if (D && UI.setupDone) renderSetup(); }).catch(() => {});
rovo.isEnabled().then((on) => { UI.rovo = !!on; if (D) { renderHandover(); renderPanel(UI.selected); } }).catch(() => {});
boot();
