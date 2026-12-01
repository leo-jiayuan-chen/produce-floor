/**
 * Floor zones. Each zone has a rectangle on a 0-100 relative floor map so the
 * heat map (and the portal's zone picker) can draw it at any size.
 */

/**
 * @typedef {object} Rect
 * @property {number} x left edge, 0-100
 * @property {number} y top edge, 0-100
 * @property {number} w width
 * @property {number} h height
 *
 * @typedef {object} Zone
 * @property {string} id
 * @property {string} name short display name used in reasons
 * @property {string} [description]
 * @property {'floor'|'markdown'} kind "markdown" is the area where marked-down stock is sold
 * @property {Rect} rect
 */

export const ZONE_KINDS = Object.freeze(['floor', 'markdown']);

/** @param {Zone[]} zones @param {string} id */
export function getZone(zones, id) {
  return zones.find((z) => z.id === id);
}

/** Display name of a zone, falling back to its id. */
export function zoneName(zones, id) {
  return getZone(zones, id)?.name ?? id;
}

/** The store's markdown area, if it has one. */
export function markdownZone(zones) {
  return zones.find((z) => z.kind === 'markdown');
}

/** Do two rectangles overlap (touching edges do not count)? */
export function rectsOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * Zone under a map point, for tap-to-pick.
 * @param {Zone[]} zones
 * @param {number} x
 * @param {number} y
 */
export function zoneAt(zones, x, y) {
  return zones.find((z) => x >= z.rect.x && x < z.rect.x + z.rect.w && y >= z.rect.y && y < z.rect.y + z.rect.h);
}

/**
 * Validate zones: unique ids, known kind, rectangle inside 0-100, no overlaps.
 * @param {Zone[]} zones
 * @returns {string[]}
 */
export function validateZones(zones) {
  const errors = [];
  const seen = new Set();
  for (const z of zones) {
    if (!z.id) errors.push('zone without id');
    if (seen.has(z.id)) errors.push(`zone ${z.id}: duplicate id`);
    seen.add(z.id);
    if (!z.name) errors.push(`zone ${z.id}: missing name`);
    if (!ZONE_KINDS.includes(z.kind)) errors.push(`zone ${z.id}: unknown kind ${z.kind}`);
    const r = z.rect;
    const numeric = r && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && Number.isFinite(n));
    if (!numeric) {
      errors.push(`zone ${z.id}: rect needs numeric x, y, w, h`);
      continue;
    }
    if (r.w <= 0 || r.h <= 0) errors.push(`zone ${z.id}: rect must have positive size`);
    if (r.x < 0 || r.y < 0 || r.x + r.w > 100 || r.y + r.h > 100) errors.push(`zone ${z.id}: rect outside 0-100`);
  }
  for (let i = 0; i < zones.length; i += 1) {
    for (let j = i + 1; j < zones.length; j += 1) {
      if (zones[i].rect && zones[j].rect && rectsOverlap(zones[i].rect, zones[j].rect)) {
        errors.push(`zones ${zones[i].id} and ${zones[j].id} overlap`);
      }
    }
  }
  return errors;
}
