// Portal request form panel: structured floor report fields. Every change is
// handed to the portal with view.submit; Jira saves it on the request when
// the form is sent, and the issue trigger triages from it.

import { invoke, view } from '@forge/bridge';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const TYPES = [
  { key: 'damaged', label: 'Damaged stock', icon: 'i-damaged' },
  { key: 'gap', label: 'Empty shelf', icon: 'i-gap' },
  { key: 'price', label: 'Price tag', icon: 'i-price' },
  { key: 'hazard', label: 'Hazard', icon: 'i-drop' },
];
const GRADES = [
  { key: 'A', label: 'Cosmetic', sub: 'Grade A' },
  { key: 'B', label: 'Soft or near date', sub: 'Grade B' },
  { key: 'C', label: 'Mould or leaking', sub: 'Grade C' },
];
const ISSUES = [
  { key: 'missing', label: 'No tag' },
  { key: 'wrong_price', label: 'Wrong price' },
  { key: 'wrong_product', label: 'Tag for another product' },
];
const KINDS = [
  { key: 'spill', label: 'Spill' },
  { key: 'wet_floor', label: 'Wet floor' },
  { key: 'broken_crate', label: 'Broken crate' },
  { key: 'other', label: 'Something else' },
];
const UNIT = { kg: 'kg', each: 'each', bunch: 'bunches', punnet: 'punnets', bag: 'bags' };

const F = { type: null, zoneId: '', productId: '', qty: '', grade: null, facingsEmpty: '', issue: null, kind: null };
let catalog = { zones: [], products: [] };

const choice = (list, name, current) => list.map((o) => `
  <button type="button" class="opt${current === o.key ? ' on' : ''}" data-${name}="${esc(o.key)}" aria-pressed="${current === o.key}">
    ${o.icon ? `<svg class="ic" aria-hidden="true"><use href="#${o.icon}"/></svg>` : ''}<span>${esc(o.label)}</span>${o.sub ? `<em>${esc(o.sub)}</em>` : ''}
  </button>`).join('');

const product = () => catalog.products.find((p) => p.id === F.productId);
const show = (id, on) => { $(id).hidden = !on; };

// Buttons are drawn once and then only toggled, so keyboard focus stays on
// the button that was pressed.
function paint(id, list, name, current) {
  const box = $(id);
  if (!box.children.length) box.innerHTML = choice(list, name, current);
  for (const b of box.querySelectorAll('button')) {
    const on = b.dataset[name] === current;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
}

function render() {
  paint('#types', TYPES, 'type', F.type);
  paint('#grades', GRADES, 'grade', F.grade);
  paint('#issues', ISSUES, 'issue', F.issue);
  paint('#kinds', KINDS, 'kind', F.kind);

  const t = F.type;
  show('#whereField', !!t);
  show('#productField', !!t && t !== 'hazard');
  show('#qtyField', t === 'damaged');
  show('#gradeField', t === 'damaged');
  show('#facingsField', t === 'gap');
  show('#issueField', t === 'price');
  show('#kindField', t === 'hazard');

  $('#zone').innerHTML = `<option value="">Choose a zone</option>` +
    catalog.zones.map((z) => `<option value="${esc(z.id)}"${z.id === F.zoneId ? ' selected' : ''}>${esc(z.name)}</option>`).join('');
  const list = catalog.products.filter((p) => !F.zoneId || p.zoneId === F.zoneId).sort((a, b) => a.name.localeCompare(b.name));
  $('#product').innerHTML = `<option value="">${F.zoneId ? 'Choose a product' : 'Choose a zone first'}</option>` +
    list.map((p) => `<option value="${esc(p.id)}"${p.id === F.productId ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  $('#product').disabled = !F.zoneId;
  $('#qty').value = F.qty;
  $('#qtyUnit').textContent = UNIT[product()?.unit] ?? '';
  $('#facings').value = F.facingsEmpty;
  renderNeed();
}

function renderNeed() {
  const m = missing();
  $('#need').textContent = m.length ? `Still needed: ${m.join(', ')}` : '';
}

function report() {
  const out = { pd: 1, type: F.type, zoneId: F.zoneId };
  if (F.type !== 'hazard') out.productId = F.productId;
  if (F.type === 'damaged') {
    if (Number(F.qty) > 0) out.qty = Number(F.qty);
    out.grade = F.grade;
  }
  if (F.type === 'gap' && F.facingsEmpty !== '') out.facingsEmpty = Number(F.facingsEmpty);
  if (F.type === 'price') out.issue = F.issue;
  if (F.type === 'hazard') out.kind = F.kind;
  return out;
}

// One report is one crate or one shelf, not a pallet.
const MAX_QTY = { kg: 200, other: 300 }; // same as MAX_REPORT_QTY in src/domain/triage.js
const maxQty = () => (product()?.unit === 'kg' ? MAX_QTY.kg : MAX_QTY.other);
function qtyOk() {
  const n = Number(F.qty);
  if (!(n > 0) || n > maxQty()) return false;
  return product()?.unit === 'kg' || Number.isInteger(n);
}
const facingsOk = () => F.facingsEmpty === '' || (Number.isInteger(Number(F.facingsEmpty)) && Number(F.facingsEmpty) > 0 && Number(F.facingsEmpty) <= 50);

/** What the chosen report type still needs, in form order. */
function missing() {
  if (!F.type) return [];
  const out = [];
  if (!F.zoneId) out.push('where');
  if (F.type !== 'hazard' && !F.productId) out.push('product');
  if (F.type === 'damaged') {
    if (F.qty === '' || Number(F.qty) <= 0) out.push('how much');
    else if (!qtyOk()) out.push(product()?.unit === 'kg' ? `how much (up to ${MAX_QTY.kg} kg)` : `how much (a whole number up to ${MAX_QTY.other})`);
    if (!F.grade) out.push('how bad');
  }
  if (F.type === 'gap' && !facingsOk()) out.push('facings empty (a whole number up to 50)');
  if (F.type === 'price' && !F.issue) out.push("what's wrong with the tag");
  if (F.type === 'hazard' && !F.kind) out.push('what kind of hazard');
  return out;
}
const valid = () => !!F.type && missing().length === 0;

// Typing is saved 150 ms after the last key; a pick, or leaving the field, is
// saved at once, so pressing Send straight after never sends the older value.
let pending = null;
function submit(wait = 150) {
  clearTimeout(pending);
  pending = setTimeout(() => {
    // Nothing picked: leave the form alone so other request types still send.
    if (!F.type) {
      view.submit({ fields: [], isValid: true }).catch(() => {});
      return;
    }
    const r = report();
    const fields = Object.entries(r).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([key, value]) => ({ key, value }));
    view.submit({ fields, isValid: valid() }).catch((e) => { $('#err').textContent = `Could not save the report details: ${e?.message ?? e}`; });
  }, wait);
}

function update(patch) {
  Object.assign(F, patch);
  render();
  submit(0);
}

function stepQty(dir) {
  const unit = product()?.unit;
  const step = unit === 'kg' ? 0.5 : 1;
  const n = Math.min(maxQty(), Math.max(0, (Number(F.qty) || 0) + dir * step));
  update({ qty: n ? String(Math.round(n * 10) / 10) : '' });
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.type) {
    // Pressing the chosen type again takes the panel back out of the request.
    const type = F.type === d.type ? null : d.type;
    const keepProduct = type !== 'hazard';
    update({ type, productId: keepProduct ? F.productId : '', grade: null, issue: null, kind: null });
  } else if (d.grade) update({ grade: d.grade });
  else if (d.issue) update({ issue: d.issue });
  else if (d.kind) update({ kind: d.kind });
  else if (d.step) stepQty(Number(d.step));
  else if (d.facings) {
    const n = Math.max(0, (Number(F.facingsEmpty) || 0) + Number(d.facings));
    update({ facingsEmpty: n ? String(n) : '' });
  }
});
$('#zone').addEventListener('change', (e) => {
  const zoneId = e.target.value;
  const keep = catalog.products.some((p) => p.id === F.productId && p.zoneId === zoneId);
  update({ zoneId, productId: keep ? F.productId : '' });
});
$('#product').addEventListener('change', (e) => update({ productId: e.target.value }));
$('#qty').addEventListener('input', (e) => { F.qty = e.target.value; renderNeed(); submit(); });
$('#facings').addEventListener('input', (e) => { F.facingsEmpty = e.target.value; renderNeed(); submit(); });
$('#qty').addEventListener('change', () => submit(0));
$('#facings').addEventListener('change', () => submit(0));
$('#form').addEventListener('submit', (e) => e.preventDefault());

// Step out of the request: no fields, nothing that stops it being sent.
function standDown() {
  clearTimeout(pending);
  Object.assign(F, { type: null });
  $('#form').hidden = true;
  view.submit({ fields: [], isValid: true }).catch(() => {});
}

(async () => {
  render();
  try {
    const res = await invoke('portalOptions');
    if (res?.error) throw new Error(res.error);
    // Another project's portal: stay out of its form entirely.
    if (res?.show === false) { standDown(); return; }
    catalog = { zones: res.zones ?? [], products: res.products ?? [] };
  } catch (e) {
    standDown();
    $('#err').textContent = `The floor report fields did not load (${e?.message ?? e}). Describe the problem in the summary instead.`;
    return;
  }
  $('#form').classList.remove('is-loading');
  render();
  submit();
})();
