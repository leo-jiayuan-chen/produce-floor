// Turning a portal request into a domain report: first from the structured
// panel (issue property), else from the summary and description text.

import { formatNumber, formatQty } from '../domain/catalog.js';
import { GRADES } from '../domain/disposition.js';
import {
  HAZARD_KINDS, MAX_FACINGS, maxReportQty, PRICE_ISSUES, REPORT_TYPES, validateReport,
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
  hazardKind(report);
  return { report: prune(report), missing: missingFields(report, ctx) };
}

// Checked in this order: a clear hazard first (water reaching the floor is
// one, whatever is leaking), then price, gap and damage, and a loose wet or
// leaking last so "leaking punnets" stays damage. A tag or label alone is a
// price problem only when nothing is said to be damaged ("mouldy, best before
// on the label is today" is damage). "Out of the chiller" says where stock was
// taken from, not that the shelf is empty. Stock squashed on the floor is a
// spill to clean up first. "Gone" on its own is an empty shelf; gone soft,
// limp or off is damage.
// "Gone off the table" is sold out, not gone bad.
const OFF = String.raw`off(?! the (table|shelf|shelves|stand|display|rack|bench)\b)`;
const SOON = /\b(overripe|over-ripe|over ripe|ripe as|(really|very|too|super|so|going|getting) ripe|squishy|mushy|limp|floppy|rubbery|bendy|wilty|wrinkly|wrinkled|shrivell?ed|sprouting|sprouted|yellowing|browning|(going|gone|turning|turned) (brown|black|yellow)|going past it|near (its |their |the )?date|(hit|hits|reached|on|past) (its|their|the) date|(on )?(today|tomorrow)'?s date|date (is )?(today|tomorrow)|best before|use by|(need|needs|needing|to be) (marking|marked) down|flag(ged)? for markdown|(probably|for|to|needs?) markdown|mark (it|them|em|these|those) down)\b/;
const DAMAGE = new RegExp(`\\b(damaged?|bruised?|bruising|mould|mouldy|mold|moldy|rot|rotten|rotting|soft|wilted|wilting|slimy|squashed|crushed|split|leaking|leaky|weeping|ferment\\w*|(gone|went) ${OFF}|blemish\\w*|marked up|marks on|(black|brown|dark) spots|cosmetic|dent(s|ed)?|scuff\\w*|scratch(es|ed)?|misshapen|looks? (bad|ugly|rough))\\b|${SOON.source}`);
const GONE_BAD = new RegExp(`\\b(gone|going|went|turned|turning) (${OFF}|soft|bad|limp|mushy|brown|black|yellow|mouldy|moldy|rotten|slimy|wrinkly|squishy)\\b`);
const GAP = /\b(gap|gaps|empty|bare|out of stock|no stock|sold out|run out|ran out|none left|nothing left|no more|all gone|facings?|restock)\b|\bout of (?!(date|the|a|an|this|that|these|those|its|our|my|your|their)\b)[a-z]|\bno (more )?([a-z-]+ ){1,4}(left|on the (shelf|shelves|display|table|stand|multideck))\b/;
// A crate or pallet counts as broken only when something says so ("pallet
// wrap across the aisle" is a trip hazard). Stock someone dropped is a spill
// wherever it ended up; squashed or crushed stock only once it is on the floor
// ("crushed and leaking juice everywhere" is still a damaged punnet).
const BROKEN_CRATE = /\b(crates?|pallets?)\b[^.;]*\b(broken|broke|collapsed?|collapsing|cracked|smashed|split|fell|fallen|toppl\w*|falling apart)\b|\b(broken|collapsed|cracked|toppled)\b[^.;]*\b(crates?|pallets?)\b/;
const ON_THE_FLOOR = new RegExp(`\\b(dropped|smashed|splattered)\\b[^.;]*\\b(floor|ground|everywhere|all over)\\b|\\b(squashed|crushed|burst)\\b[^.;]*\\b(floor|ground)\\b|${BROKEN_CRATE.source}|\\b(sticking out|blocking (the )?([a-z]+ ){0,2}(aisle|walkway|way)|loose (shelf|bracket|tile|board|panel|cable|wire)|sharp (edge|corner)|(could|might|will|gonna) trip|trip(ping)? (over|on)|tripping|hanging (down|off|loose)|exposed (wire|cable)s?)\\b`);
const TYPE_WORDS = [
  ['hazard', /\b(spill|spilt|spilled|slip|slippery|puddle|broken crate|broken glass|glass|hazard|trip hazard|wet floor|floor is wet|floor's wet)\b|\b(water|leak\w*|drip\w*)\b[^.;]*\bfloor\b/],
  ['hazard', ON_THE_FLOOR],
  ['price', { test: (t) => /\b(price|priced|pricing|scans?|scanned|scanning|overcharged)\b/.test(t) || (/\b(tag|tags|label|labels|ticket|ticketed)\b/.test(t) && !DAMAGE.test(t)) }],
  ['gap', { test: (t) => !GONE_BAD.test(t) && (GAP.test(t) || (/\bgone\b/.test(t) && !DAMAGE.test(t))) }],
  ['damaged', DAMAGE],
  ['hazard', /\b(wet|leak|drip|dripping|water on the floor)\b/],
];

// "Off" alone is where it was taken from ("off the shelf"); gone off is C.
// Light bruising is A, though bruising on its own is B. Marks only on the
// skin, or "fine inside", are A whatever else is said.
const GRADE_WORDS = [
  ['C', /\b(mould|mouldy|mold|moldy|rot|rotten|rotting|slimy|leaking|weeping|unsellable|ferment\w*|stinks?|stinking|(gone|went|going|goes|smells?|smelling|turned) off)\b/],
  ['A', /\b(light|lightly|minor|slight|slightly|a bit of|a little|a few) (bruis\w*|marks?|marked|scuff\w*|blemish\w*)\b/],
  ['A', /\b(cosmetic|fine (inside|to eat|underneath)|nothing wrong (inside|with)|on the skin|skin only|just ugly|ugly)\b/],
  ['B', /\b(soft|wilted|wilting|bruised|bruising|split|marked|tired)\b/],
  ['B', SOON],
  ['A', /\b(scuff\w*|minor|slight|blemish\w*|dent(s|ed)?|scratch(es|ed)?|misshapen|looks? (bad|ugly|rough))\b/],
];

// What the floor calls things, on top of the product's own name.
const NICKNAMES = {
  strawberry: ['strawb'], raspberry: ['rasp'], avocado: ['avo'], banana: ['nana'],
  'roma-tomato': ['roma'], 'truss-tomato': ['truss', 'truss tom'], 'cherry-tomato': ['cherry tom'],
  cucumber: ['cuc', 'cuke', 'lebo', 'leb'], 'cripps-pink': ['pink lady', 'pink ladies'], pumpkin: ['butternut'],
  kiwifruit: ['kiwi'], broccoli: ['brocolli', 'brocoli'], potato: ['spud'], 'spring-onion': ['shallot'],
  capsicum: ['cap', 'capsicum'], orange: ['valencia'], 'sweet-potato': ['kumara', 'sweet spud'], 'bok-choy': ['pak choy'],
};

const singular = (w) => w.replace(/(ies)$/, 'y').replace(/(oes)$/, 'o').replace(/(ch|sh|x|ss)es$/, '$1').replace(/([^s])s$/, '$1');

/** Words a shopper or team member might use for a product. */
function productTerms(product) {
  const name = product.name.toLowerCase().replace(/\d+\s*g\b/g, '').replace(/\s+/g, ' ').trim();
  const terms = new Set([name, product.id.replace(/-/g, ' ')]);
  const words = name.split(' ');
  if (words.length > 1) terms.add(words.slice(-2).join(' '));
  // "Kensington prides", "royal galas": the name without its last word.
  if (words.length > 2) terms.add(words.slice(0, 2).join(' '));
  const last = words[words.length - 1];
  if (!['apples', 'pears', 'tomatoes', 'onions', 'potatoes', 'lettuce', 'leaves', 'mix', 'quarter'].includes(last)) terms.add(last);
  for (const t of [...terms]) terms.add(singular(t));
  for (const t of NICKNAMES[product.id] ?? []) terms.add(t);
  return [...terms].filter((t) => t.length >= 3);
}

/**
 * Every product named in the text, with the text before and after its longest
 * term. A term inside a longer one for another product does not count ("english
 * spinach" names one product, not the spinach bag too). With no exact name, one
 * typo is forgiven in a term of six letters or more ("rasberries", "pachkam").
 */
function productsNamed(text, products) {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9.\s-]/g, ' ').replace(/\s+/g, ' ')} `;
  const found = [];
  for (const p of products) {
    let best = null;
    for (const term of productTerms(p)) {
      const m = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(es|s)?\\b`).exec(t);
      if (m && (!best || term.length > best.len)) best = { product: p, len: term.length, start: m.index, end: m.index + m[0].length };
    }
    if (best) found.push(best);
  }
  const named = found.filter((a) => !found.some((b) => b !== a && b.len > a.len && b.start <= a.start && a.end <= b.end));
  if (!named.length) named.push(...nearlyNamed(t, products));
  return named.map(({ product, len, start, end }) => ({ product, len, before: t.slice(0, start), after: t.slice(end) }));
}

/** Restricted edit distance at most 1 (one letter added, dropped, changed or swapped). */
function oneTypo(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  if (a.length === b.length) {
    return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** Products named with one typo, compared word span by word span. */
function nearlyNamed(t, products) {
  const tokens = [];
  for (const m of t.matchAll(/[a-z-]+/g)) tokens.push({ w: m[0], start: m.index, end: m.index + m[0].length });
  const found = [];
  for (const p of products) {
    for (const term of productTerms(p)) {
      if (term.length < 6) continue;
      const k = term.split(' ').length;
      for (let i = 0; i + k <= tokens.length; i += 1) {
        const span = tokens.slice(i, i + k).map((x) => x.w).join(' ');
        if ([span, span.replace(/(es|s)$/, '')].some((s) => s.length >= 6 && oneTypo(s, term))) {
          found.push({ product: p, len: term.length, start: tokens[i].start, end: tokens[i + k - 1].end });
          break;
        }
      }
    }
  }
  // One product per typo: the longest term wins.
  return found.length ? [found.reduce((a, b) => (b.len > a.len ? b : a))] : [];
}

/** Longest product term found in the text wins. */
export function findProduct(text, products) {
  return productsNamed(text, products).reduce((a, b) => (!a || b.len > a.len ? b : a), null)?.product;
}

/**
 * On a price report naming two products, the one whose tag it is is not the
 * shelf it sits on. "The tag says brown onions" or "is for truss tomatoes"
 * says so plainly; "the spring onion tag" or "the nectarine one" usually does,
 * but "truss tomatoes tag is for the romas" is the truss shelf's tag.
 * @returns {{product?: object, two: boolean}}
 */
function priceProduct(text, products) {
  const named = productsNamed(text, products);
  const plainly = (n) => /\b(for|says|reads|shows|labell?ed|marked as|belongs to)( the| a| an)?\s*$/.test(n.before);
  const likely = (n) => /^\s*(s\s+)?(tag|label|ticket|sign|one)\b/.test(n.after);
  let shelf = named.filter((n) => !plainly(n));
  if (shelf.length > 1 && shelf.some((n) => !likely(n))) shelf = shelf.filter((n) => !likely(n));
  if (named.length < 2 || !shelf.length) shelf = named;
  const pick = shelf.reduce((a, b) => (!a || b.len > a.len ? b : a), null);
  return { product: pick?.product, two: named.length > 1 && named.some((n) => plainly(n) || likely(n)) };
}

// Words people use for a zone, most specific first: "salad veg" and "bagged
// salad" before a plain "salad", which means the herbs and salad multideck.
// A bare "chiller" or "multideck" could be any of four, so it names none.
const ZONE_WORDS = [
  ['z-leafy', /\b(leafy|lettuces?|greens|salad veg(etables)?|multideck a|bays? [123])\b/],
  ['z-prepacked', /\b(pre-?packed|bagged salads?|salad bags?|cut fruit|multideck c|bays? [789])\b/],
  ['z-herbs', /\b(herbs?|salad leaves|salads?|multideck b|bays? [456])\b/],
  ['z-tomato', /\b(tomato(es)?|toms|avocados?|avos?)\b/],
  ['z-berries', /\b(berry|berries|cherries|strawbs|punnet (chiller|fridge|cooler))\b/],
  ['z-citrus', /\b(citrus|kiwi(fruit)?s?)\b/],
  ['z-tropical', /\b(tropical|bananas?|nanas)\b/],
  ['z-apples', /\b(apples?|pears?|fruit run)\b/],
  ['z-ground', /\b(potato(es)?|onions?|pumpkins?|spuds|bulk bins?)\b/],
  ['z-entrance', /\b(entrance|seasonal|front table|stone fruit)\b/],
  ['z-markdown', /\b(markdown|yellow stickers?|reduced shelf)\b/],
];

const SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50 };

/**
 * Numbers said as words, as digits: "three punnets", "a dozen", "a couple of
 * bunches", "a kilo", "twenty five". "One" after "this", "the big" and the like
 * is a pronoun, not a count; "a" counts only before a unit ("a punnet", not "a
 * tray").
 */
function wordsToDigits(t) {
  return t
    .replace(/\bhalf an? dozen\b/g, ' 6 ')
    .replace(/\b(an?|one) dozen\b|\bdozen\b/g, ' 12 ')
    .replace(/\b(an? )?couple( of)?\b/g, ' 2 ')
    .replace(/\b(an?) (punnet|bag|bunch|kilo|kilogram|kg|head)\b/g, ' 1 $2')
    .replace(new RegExp(`\\b(${Object.keys(TENS).join('|')})(?:[ -](${SMALL.slice(1, 10).join('|')}))?\\b`, 'g'), (_, tens, one) => ` ${TENS[tens] + (one ? SMALL.indexOf(one) : 0)} `)
    .replace(new RegExp(`\\b(${SMALL.filter((w) => w !== 'one').join('|')})\\b`, 'g'), (w) => ` ${SMALL.indexOf(w)} `)
    .replace(/(?<!\b(this|that|the|which|any|every|each|no|another|other|a)\s+(?:[a-z]+\s+)?)\bone\b/g, ' 1 ');
}

/** "6 punnets", "2.5 kg", "4 items". */
const amount = (qty, unit) => (unit === 'each' ? `${formatNumber(qty)} items` : formatQty(qty, unit));

const KG_WORDS = /^(kg|kgs|kilos?|kilograms?)$/;
const COUNT_WORDS = /^(each|ea|x|pcs|pieces|bunch|bunches|punnets?|bags?|packs?)$/;

/**
 * The quantity in the product's own unit. A number with a unit that does not
 * fit ("8 hands" of something sold by the kg, "2 kg" of punnets) is not
 * turned into one: `said` keeps it so the question can quote it.
 * @returns {{qty?: number, said?: string}}
 */
function readQty(t, unit) {
  // Pack sizes in product names ("250 g") are not quantities; nor are bay or
  // aisle numbers, or times of day. "1,500" is one number, "1/2" a half,
  // "x4" four of them, "half a kilo" 0.5 kg.
  const clean = wordsToDigits(t.replace(/\bhalf an? (kilo|kg|kilogram)s?\b/g, ' 0.5 kg '))
    .replace(/\bx\s?(\d+)\b|\b(\d+)\s?x\b/g, (_, a, b) => ` ${a ?? b} each `)
    .replace(/\b\d+\s*g\b/g, ' ')
    .replace(/\b(bays?|aisle|row|multideck)\s+\d+/g, ' ')
    .replace(/\b\d{1,2}(:\d\d)?\s*(am|pm)\b|\b\d{1,2}:\d\d\b/g, ' ')
    .replace(/\b(\d{1,3}),(\d{3})\b/g, '$1$2')
    .replace(/\b(?:(\d+)\s+)?(\d+)\/(\d+)\b/g, (_, whole, a, b) => (Number(b) ? ` ${Number(whole ?? 0) + Number(a) / Number(b)} ` : ' '));
  let first;
  let said;
  for (const m of clean.matchAll(/(?<![a-z0-9.,])(\d+(?:[.,]\d+)?)\s*([a-z]+)?/g)) {
    const n = num(m[1]);
    const word = m[2] ?? '';
    const fits = unit === 'kg' ? !word || KG_WORDS.test(word) : !KG_WORDS.test(word) || !unit;
    if (!fits) {
      said ??= `${m[1]} ${word}`.trim();
      continue;
    }
    if (KG_WORDS.test(word) || COUNT_WORDS.test(word)) return { qty: n };
    first ??= n;
  }
  return first !== undefined ? { qty: first } : { said };
}

/** The quantity question, naming the unit when what was said did not fit it. */
function askQty(missing, report, ctx, said) {
  if (!said || report.qty !== undefined) return missing;
  const unit = ctx.products.find((p) => p.id === report.productId)?.unit;
  if (!unit) return missing;
  const ask = unit === 'kg' ? `how much in kg ("${said}" is not a weight)` : `how many ${amount(2, unit).slice(2)} ("${said}" is not a count)`;
  return missing.map((m) => (m === 'how much (quantity)' ? ask : m));
}

/**
 * Best-effort report from free text (summary and description).
 * @returns {{report: object, missing: string[]}}
 */
export function reportFromText(text, ctx) {
  const t = String(text ?? '').toLowerCase();
  /** @type {any} */
  const report = {};
  report.type = TYPE_WORDS.find(([, re]) => re.test(t))?.[0];
  const onPrice = report.type === 'price' ? priceProduct(t, ctx.products) : null;
  const product = onPrice ? onPrice.product : findProduct(t, ctx.products);
  if (product && report.type !== 'hazard') report.productId = product.id;
  const zoneId = ZONE_WORDS.find(([id, re]) => re.test(t) && ctx.zones.some((z) => z.id === id))?.[0];
  report.zoneId = product && report.type !== 'hazard' ? product.zoneId : (zoneId ?? product?.zoneId);
  // Stock is filed where the product is sold; say so when another zone was
  // named (not counting the product's own name, "salad" in a salad mix).
  let elsewhere;
  if (report.productId) {
    const rest = productTerms(product).reduce((s, term) => s.split(term).join(' '), t);
    elsewhere = ZONE_WORDS.find(([id, re]) => id !== product.zoneId && re.test(rest) && ctx.zones.some((z) => z.id === id))?.[0];
  }
  const zoneName = (id) => ctx.zones.find((z) => z.id === id)?.name ?? id;
  const note = elsewhere ? `Filed under ${zoneName(product.zoneId)}, the zone for ${product.name}, not ${zoneName(elsewhere)}.` : undefined;
  let said;
  if (report.type === 'damaged') {
    const g = /\bgrade\s*([abc])\b/.exec(t);
    // "Not soft" and "no mould" say what it is not.
    const stated = t.replace(/\b(not|no|isn'?t|aren'?t|never)\s+(too\s+|very\s+|that\s+)?\w+/g, ' ');
    report.grade = g ? g[1].toUpperCase() : GRADE_WORDS.find(([, re]) => re.test(stated))?.[0];
    const q = readQty(t, product?.unit);
    report.qty = q.qty;
    said = q.said;
  }
  if (report.type === 'gap') {
    const f = /(\d+)\s*(facings?|spots?|slots?|spaces?)\b/.exec(wordsToDigits(t));
    if (f) report.facingsEmpty = Number(f[1]);
  }
  if (report.type === 'price') {
    report.issue = /\b(missing|no (price|tag|label|ticket)|without a (price|tag|label))\b/.test(t)
      ? 'missing'
      : onPrice.two || /\bwrong (product|item|name|tag|label|ticket)\b|\b(tag|label|ticket) for (another|a different|the other)\b/.test(t)
        ? 'wrong_product'
        : 'wrong_price';
  }
  if (report.type === 'hazard') {
    report.kind = BROKEN_CRATE.test(t) || /\bbroken (crates?|pallets?)\b/.test(t)
      ? 'broken_crate'
      : /\b(spill|spilt|spilled|smashed|split open|squashed|crushed|splattered|burst)\b/.test(t)
        ? 'spill'
        : /\b(wet|water|leak|leaking|drip|dripping|puddle|mist)\b/.test(t)
          ? 'wet_floor'
          : 'other';
  }
  const clean = prune(report);
  return { report: clean, missing: askQty(missingFields(clean, ctx), clean, ctx, said), ...(note ? { note } : {}), ...(said ? { said } : {}) };
}

const prune = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

/** What a report still needs before it can be triaged, in plain words. */
export function missingFields(report, ctx) {
  const missing = [];
  if (!REPORT_TYPES.includes(report.type)) {
    missing.push('what happened (damaged stock, empty gap, price tag or hazard)');
    return missing;
  }
  if (!report.zoneId || !ctx.zones.some((z) => z.id === report.zoneId)) missing.push('which zone');
  if (report.type !== 'hazard' && (!report.productId || !ctx.products.some((p) => p.id === report.productId))) missing.push('which product');
  if (report.type === 'damaged') {
    const unit = ctx.products.find((p) => p.id === report.productId)?.unit;
    if (!(typeof report.qty === 'number' && report.qty > 0)) missing.push('how much (quantity)');
    else if (unit && report.qty > maxReportQty(unit)) {
      missing.push(`how much: ${amount(report.qty, unit)} is over the ${amount(maxReportQty(unit), unit)} one report can take, so check the number`);
    } else if (unit && unit !== 'kg' && !Number.isInteger(report.qty)) {
      missing.push('how many (a whole number)');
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
  // Damage picked on the panel, the amount only in the text ("8 kg"): read it in the panel product's unit.
  let said = fromText.said;
  if (merged.type === 'damaged' && merged.qty === undefined && (!fromText.report.type || fromText.report.type === 'damaged')) {
    const q = readQty(String(text ?? '').toLowerCase(), ctx.products.find((p) => p.id === merged.productId)?.unit);
    if (q.qty !== undefined) merged.qty = q.qty;
    said ??= q.said;
  }
  return { report: merged, missing: askQty(missingFields(merged, ctx), merged, ctx, said), source: 'panel+text' };
}

/** A hazard needs only a zone: one of an unknown kind is just a hazard. */
function hazardKind(report) {
  if (report.type === 'hazard' && !HAZARD_KINDS.includes(report.kind)) report.kind = 'other';
}
