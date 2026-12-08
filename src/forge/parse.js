// Turning a portal request into a domain report: first from the structured
// panel (issue property), else from the summary and description text.

import { GRADES } from '../domain/disposition.js';
import {
  HAZARD_KINDS, MAX_FACINGS, MAX_REPORT_QTY, maxReportQty, PRICE_ISSUES, REPORT_TYPES, validateReport,
} from '../domain/triage.js';

/** Fields the panel submits. Anything else is ignored. */
const PANEL_FIELDS = ['type', 'zoneId', 'productId', 'qty', 'grade', 'facingsEmpty', 'issue', 'kind'];

const num = (v) => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
};

/**
 * The panel's fields as one object. Jira stores what the panel submitted
 * ({ fields: [{ key, value }] }) under the app id; a plain object or
 * { report } is read as it is.
 */
export function panelFields(value) {
  if (!value || typeof value !== 'object') return {};
  if (Array.isArray(value.fields)) {
    return panelFields(Object.fromEntries(value.fields.filter((f) => f && f.key).map((f) => [f.key, f.value])));
  }
  if (value.report && typeof value.report === 'object') return { ...value.report, ...(value.pd ? { pd: value.pd } : {}) };
  return value;
}

/**
 * Draft report from the portal panel's issue property.
 * @returns {{report: object, missing: string[]}}
 */
export function reportFromPanel(value, ctx) {
  const src = panelFields(value);
  /** @type {any} */
  const report = {};
  for (const f of PANEL_FIELDS) if (src[f] !== undefined && src[f] !== null && src[f] !== '') report[f] = src[f];
  if (report.qty !== undefined) report.qty = num(report.qty);
  if (report.facingsEmpty !== undefined) report.facingsEmpty = num(report.facingsEmpty);
  if (report.productId && !report.zoneId) report.zoneId = ctx.products.find((p) => p.id === report.productId)?.zoneId;
  return { report: prune(report), missing: missingFields(report, ctx) };
}

// Checked in this order: a clear hazard first, then price, gap and damage,
// and a loose wet or leaking last so "leaking punnets" stays damage.
const TYPE_WORDS = [
  ['hazard', /\b(spill|spilt|spilled|slip|slippery|puddle|broken crate|broken glass|glass|hazard|trip hazard)\b/],
  ['price', /\b(price|priced|pricing|tag|tags|label|labels|ticket|ticketed|scans?|scanned|scanning|overcharged)\b/],
  ['gap', /\b(gap|gaps|empty|out of stock|no stock|sold out|run out|ran out|none left|facings?)\b/],
  ['damaged', /\b(damaged?|bruised?|bruising|mould|mouldy|mold|moldy|rot|rotten|rotting|soft|wilted|wilting|slimy|squashed|crushed|split|leaking|leaky)\b/],
  ['hazard', /\b(wet|leak|drip|dripping|water on the floor)\b/],
];

const GRADE_WORDS = [
  ['C', /\b(mould|mouldy|mold|moldy|rot|rotten|rotting|slimy|leaking|off|unsellable)\b/],
  ['B', /\b(soft|wilted|wilting|bruised|bruising|split|marked|near date|tired)\b/],
  ['A', /\b(cosmetic|scuffed|minor|light bruising|slight)\b/],
];

const UNIT_WORDS = 'kg|kgs|kilos?|each|ea|x|pcs|pieces|bunch|bunches|punnets?|bags?|packs?';

const singular = (w) => w.replace(/(ies)$/, 'y').replace(/(oes)$/, 'o').replace(/([^s])s$/, '$1');

/** Words a shopper or team member might use for a product. */
function productTerms(product) {
  const name = product.name.toLowerCase().replace(/\d+\s*g\b/g, '').replace(/\s+/g, ' ').trim();
  const terms = new Set([name, product.id.replace(/-/g, ' ')]);
  const words = name.split(' ');
  if (words.length > 1) terms.add(words.slice(-2).join(' '));
  const last = words[words.length - 1];
  if (!['apples', 'pears', 'tomatoes', 'onions', 'potatoes', 'lettuce', 'leaves', 'mix', 'quarter'].includes(last)) terms.add(last);
  for (const t of [...terms]) terms.add(singular(t));
  return [...terms].filter((t) => t.length >= 3);
}

/** Longest product term found in the text wins. */
export function findProduct(text, products) {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9.\s-]/g, ' ').replace(/\s+/g, ' ')} `;
  let best = null;
  for (const p of products) {
    for (const term of productTerms(p)) {
      const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(es|s)?\\b`);
      if (re.test(t) && (!best || term.length > best.len)) best = { product: p, len: term.length };
    }
  }
  return best?.product;
}

const ZONE_WORDS = [
  ['z-leafy', /\b(leafy|lettuce|greens|multideck a|bay [123])\b/],
  ['z-herbs', /\b(herbs?|salad leaves|bay [456])\b/],
  ['z-prepacked', /\b(pre-?packed|bagged salad|bay [789])\b/],
  ['z-tomato', /\b(tomato(es)?|avocados?|avos?)\b/],
  ['z-berries', /\b(berry|berries|cherries|punnet chiller)\b/],
  ['z-citrus', /\b(citrus|kiwi(fruit)?)\b/],
  ['z-tropical', /\b(tropical|bananas?)\b/],
  ['z-apples', /\b(apples?|pears?|fruit run)\b/],
  ['z-ground', /\b(potato(es)?|onions?|pumpkins?|bulk bins?)\b/],
  ['z-entrance', /\b(entrance|seasonal|front table|stone fruit)\b/],
  ['z-markdown', /\b(markdown|yellow sticker|reduced shelf)\b/],
];

/**
 * Best-effort report from free text (summary and description).
 * @returns {{report: object, missing: string[]}}
 */
export function reportFromText(text, ctx) {
  const t = String(text ?? '').toLowerCase();
  /** @type {any} */
  const report = {};
  report.type = TYPE_WORDS.find(([, re]) => re.test(t))?.[0];
  const product = findProduct(t, ctx.products);
  if (product && report.type !== 'hazard') report.productId = product.id;
  const zoneId = ZONE_WORDS.find(([id, re]) => re.test(t) && ctx.zones.some((z) => z.id === id))?.[0];
  report.zoneId = product && report.type !== 'hazard' ? product.zoneId : (zoneId ?? product?.zoneId);
  if (report.type === 'damaged') {
    const g = /\bgrade\s*([abc])\b/.exec(t);
    report.grade = g ? g[1].toUpperCase() : GRADE_WORDS.find(([, re]) => re.test(t))?.[0];
    const q = new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*(${UNIT_WORDS})\\b`).exec(t) ?? /\b(\d+(?:[.,]\d+)?)\b/.exec(t.replace(/\b\d+\s*g\b/g, ''));
    if (q) report.qty = num(q[1]);
  }
  if (report.type === 'gap') {
    const f = /(\d+)\s*(facings?|spots?|slots?)\b/.exec(t);
    if (f) report.facingsEmpty = Number(f[1]);
  }
  if (report.type === 'price') {
    report.issue = /\b(missing|no (price|tag|label|ticket)|without a (price|tag|label))\b/.test(t)
      ? 'missing'
      : /\bwrong (product|item|name)\b/.test(t)
        ? 'wrong_product'
        : 'wrong_price';
  }
  if (report.type === 'hazard') {
    report.kind = /\b(crate|pallet)\b/.test(t)
      ? 'broken_crate'
      : /\b(spill|spilt|spilled|smashed|split open)\b/.test(t)
        ? 'spill'
        : /\b(wet|water|leak|leaking|drip|dripping|puddle|mist)\b/.test(t)
          ? 'wet_floor'
          : 'other';
  }
  const clean = prune(report);
  return { report: clean, missing: missingFields(clean, ctx) };
}

const prune = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

/** What a report still needs before it can be triaged, in plain words. */
export function missingFields(report, ctx) {
  const missing = [];
  if (!REPORT_TYPES.includes(report.type)) {
    missing.push('what happened (damaged stock, empty gap, price tag or hazard)');
    return missing;
  }
  if (!report.zoneId || !ctx.zones.some((z) => z.id === report.zoneId)) missing.push('where on the floor');
  if (report.type !== 'hazard' && (!report.productId || !ctx.products.some((p) => p.id === report.productId))) missing.push('which product');
  if (report.type === 'damaged') {
    const unit = ctx.products.find((p) => p.id === report.productId)?.unit;
    if (!(typeof report.qty === 'number' && report.qty > 0)) missing.push('how much (quantity)');
    else if (unit && (report.qty > maxReportQty(unit) || (unit !== 'kg' && !Number.isInteger(report.qty)))) {
      missing.push(`how much (one report covers up to ${unit === 'kg' ? `${MAX_REPORT_QTY.kg} kg` : `${MAX_REPORT_QTY.other} whole items`}; split anything bigger)`);
    }
    if (!GRADES.includes(report.grade)) missing.push('how bad (grade A cosmetic, B soft, C mould or rot)');
  }
  if (report.type === 'gap' && report.facingsEmpty !== undefined
    && !(Number.isInteger(report.facingsEmpty) && report.facingsEmpty > 0 && report.facingsEmpty <= MAX_FACINGS)) {
    missing.push(`how many facings are empty (a whole number up to ${MAX_FACINGS})`);
  }
  if (report.type === 'price' && !PRICE_ISSUES.includes(report.issue)) missing.push('what is wrong with the tag');
  if (report.type === 'hazard' && !HAZARD_KINDS.includes(report.kind)) missing.push('what kind of hazard');
  if (missing.length === 0) {
    const errors = validateReport({ ...report, id: 'check', createdAt: new Date(0).toISOString() }, ctx);
    if (errors.length) missing.push(...errors);
  }
  return missing;
}

/** Panel first, then text; the panel wins field by field. */
export function reportFromRequest({ panel, text }, ctx) {
  const fromPanel = panel ? reportFromPanel(panel, ctx) : null;
  if (fromPanel && fromPanel.missing.length === 0) return { ...fromPanel, source: 'panel' };
  const fromText = reportFromText(text, ctx);
  if (!fromPanel) return { ...fromText, source: 'text' };
  const merged = { ...fromText.report, ...fromPanel.report };
  if (fromPanel.report.type && fromText.report.type !== fromPanel.report.type) {
    for (const k of ['grade', 'qty', 'issue', 'kind', 'facingsEmpty']) if (!(k in fromPanel.report)) delete merged[k];
  }
  return { report: merged, missing: missingFields(merged, ctx), source: 'panel+text' };
}
