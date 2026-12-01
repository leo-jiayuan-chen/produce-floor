// Floor-map geometry and produce colours for the isometric map. This is
// presentation only: the domain keeps zones as rectangles on a 0-100 grid,
// the map needs fixtures in metres. Zones without an entry here fall back to
// a plain table drawn from their rectangle, so a store with other zones still
// renders.

export const FLOOR = Object.freeze({ w: 20, d: 13.2, wallH: 2.4, entrance: [0.5, 3.9] });

/** plate = floor area [x, y, w, d] in metres; fixture.at = fixture footprint; h = height. */
export const ZONE_LAYOUT = Object.freeze({
  'z-leafy': {
    code: 'CH-A', pin: 'Leafy greens', fixtureName: 'Multideck chiller · bays 1–3',
    plate: [0.3, 0.3, 6.35, 2.95], fixture: { kind: 'multideck', at: [0.45, 0.35, 6.05, 1.15], h: 2.1, bays: 3, firstBay: 1, pinX: 0.6 },
  },
  'z-herbs': {
    code: 'CH-B', pin: 'Herbs & salad', fixtureName: 'Multideck chiller · bays 4–6',
    plate: [6.75, 0.3, 6.35, 2.95], fixture: { kind: 'multideck', at: [6.9, 0.35, 6.05, 1.15], h: 2.1, bays: 3, firstBay: 4 },
  },
  'z-prepacked': {
    code: 'CH-C', pin: 'Pre-packed', fixtureName: 'Multideck chiller · bays 7–9',
    plate: [13.2, 0.3, 6.5, 2.95], fixture: { kind: 'multideck', at: [13.35, 0.35, 6.2, 1.15], h: 2.1, bays: 3, firstBay: 7, pinX: 0.45 },
  },
  'z-apples': {
    code: 'F-1', pin: 'Apples & pears', fixtureName: 'Fruit table',
    plate: [0.3, 3.65, 8.45, 2.85], fixture: { kind: 'table', at: [0.75, 4.0, 7.55, 2.15], h: 0.85, pinX: 0.3 },
  },
  'z-citrus': {
    code: 'F-2', pin: 'Citrus', fixtureName: 'Fruit table',
    plate: [0.3, 6.85, 4.05, 2.6], fixture: { kind: 'table', at: [0.7, 7.2, 3.25, 1.9], h: 0.85 },
  },
  'z-berries': {
    code: 'F-3', pin: 'Berries', fixtureName: 'Punnet chiller',
    plate: [4.7, 6.85, 4.05, 2.6], fixture: { kind: 'punnet', at: [5.1, 7.2, 3.25, 1.9], h: 0.95 },
  },
  'z-entrance': {
    code: 'T-2', pin: 'Seasonal', fixtureName: 'Entrance display table',
    plate: [0.3, 9.85, 4.05, 2.45], fixture: { kind: 'table', at: [0.75, 10.2, 3.15, 1.7], h: 0.9 },
  },
  'z-tropical': {
    code: 'F-4', pin: 'Bananas', fixtureName: 'Low table',
    plate: [4.7, 9.85, 4.05, 2.45], fixture: { kind: 'table', at: [5.1, 10.2, 3.25, 1.7], h: 0.7 },
  },
  'z-tomato': {
    code: 'T-1', pin: 'Tomatoes', fixtureName: 'Display table',
    plate: [9.25, 4.2, 3.5, 3.7], fixture: { kind: 'table', at: [9.65, 4.6, 2.7, 2.9], h: 0.9 },
  },
  'z-ground': {
    code: 'B-1', pin: 'Potatoes & onions', fixtureName: 'Bulk bins',
    plate: [13.25, 3.65, 6.45, 5.95], fixture: { kind: 'bins', at: [13.6, 3.95, 5.8, 5.3], h: 0.8, cols: 3, rows: 2 },
  },
  'z-markdown': {
    code: 'M-1', pin: 'Markdown', fixtureName: 'Markdown shelf',
    plate: [13.25, 10.05, 6.45, 2.25], fixture: { kind: 'shelf', at: [13.7, 10.6, 5.6, 0.85], h: 1.45, pinX: 0.8 },
  },
});

/** Produce colour, size (radius in metres) and how it sits on the fixture. */
export const PRODUCT_LOOK = Object.freeze({
  iceberg: { color: '#B9DC8C', r: 0.16 },
  cos: { color: '#6FAE3E', r: 0.15 },
  spinach: { color: '#3C7A2C', r: 0.13 },
  'bok-choy': { color: '#A2CE6E', r: 0.14 },
  broccoli: { color: '#3F6B36', r: 0.13 },
  celery: { color: '#A8C97A', shape: 'long', r: 0.1 },
  coriander: { color: '#3A7B2B', r: 0.11 },
  parsley: { color: '#2D6A27', r: 0.11 },
  basil: { color: '#4B9B3B', r: 0.11 },
  'spring-onion': { color: '#8AC151', r: 0.1 },
  'salad-leaves': { color: '#7DB84E', r: 0.12 },
  'salad-bag': { color: '#8CC05A', shape: 'pack' },
  'spinach-bag': { color: '#4C8C30', shape: 'pack' },
  'truss-tomato': { color: '#E0402E', r: 0.15 },
  'cherry-tomato': { color: '#D8352A', shape: 'punnet' },
  'roma-tomato': { color: '#C8352A', r: 0.13 },
  cucumber: { color: '#3F7E3A', shape: 'long', r: 0.09 },
  capsicum: { color: '#D93A2B', r: 0.14 },
  avocado: { color: '#3B4A2B', r: 0.12 },
  orange: { color: '#F28B27', r: 0.17 },
  lemon: { color: '#F4D23B', r: 0.14 },
  gala: { color: '#D2453A', r: 0.16 },
  'cripps-pink': { color: '#E05468', r: 0.16 },
  'granny-smith': { color: '#9CC63F', r: 0.16 },
  packham: { color: '#CDD46C', r: 0.16 },
  strawberry: { color: '#D7363B', shape: 'punnet' },
  blueberry: { color: '#3D4FA6', shape: 'punnet' },
  raspberry: { color: '#C21B5B', shape: 'punnet' },
  peach: { color: '#F5B356', r: 0.14 },
  nectarine: { color: '#E8743B', r: 0.13 },
  cherry: { color: '#7A1F2E', r: 0.07 },
  banana: { color: '#F2D23F', shape: 'long', r: 0.13 },
  mango: { color: '#F2B13D', r: 0.16 },
  kiwifruit: { color: '#8B6B3A', r: 0.1 },
  potato: { color: '#D8BC8B', r: 0.12 },
  'brown-onion': { color: '#A9692F', r: 0.12 },
  'red-onion': { color: '#7C2E58', r: 0.12 },
  'sweet-potato': { color: '#B3553B', shape: 'long', r: 0.11 },
  pumpkin: { color: '#E2AE66', shape: 'long', r: 0.15 },
  carrot: { color: '#EE8A24', shape: 'long', r: 0.07 },
  watermelon: { color: '#E0505A', shape: 'pack' },
  lychee: { color: '#C8444F', r: 0.07 },
});

const DEFAULT_LOOK = { color: '#8CC05A', r: 0.13 };

/**
 * Map geometry for a zone. Unknown zones become a plain table scaled from
 * their 0-100 rectangle.
 * @param {{id: string, name: string, kind: string, rect: {x: number, y: number, w: number, h: number}}} zone
 */
export function zoneGeometry(zone) {
  const known = ZONE_LAYOUT[zone.id];
  if (known) return known;
  const sx = FLOOR.w / 100;
  const sy = FLOOR.d / 100;
  const { x, y, w, h } = zone.rect;
  const plate = [x * sx, y * sy, Math.max(1, w * sx), Math.max(1, h * sy)];
  const inset = 0.3;
  return {
    code: zone.kind === 'markdown' ? 'M' : 'Z',
    pin: zone.name,
    fixtureName: zone.kind === 'markdown' ? 'Markdown shelf' : 'Display table',
    plate,
    fixture: {
      kind: zone.kind === 'markdown' ? 'shelf' : 'table',
      at: [plate[0] + inset, plate[1] + inset, Math.max(0.6, plate[2] - 2 * inset), Math.max(0.6, plate[3] - 2 * inset)],
      h: zone.kind === 'markdown' ? 1.45 : 0.85,
    },
  };
}

/** @param {string} productId */
export function productLook(productId) {
  return PRODUCT_LOOK[productId] ?? DEFAULT_LOOK;
}

/**
 * Where a hazard puddle is drawn: on the floor in front of the zone's fixture.
 * @param {ReturnType<typeof zoneGeometry>} geo
 * @returns {[number, number]}
 */
export function hazardSpot(geo) {
  const [x, y, w, d] = geo.fixture.at;
  if (geo.fixture.kind === 'multideck') return [round1(x + w * 0.3), round1(y + d + 0.6)];
  return [round1(x + w * 0.25), round1(Math.min(FLOOR.d - 0.8, y + d + 0.45))];
}

const round1 = (n) => Math.round(n * 100) / 100;
