import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getZone, markdownZone, rectsOverlap, validateZones, zoneAt, zoneName } from '../src/domain/zones.js';

const zones = [
  { id: 'z-leafy', name: 'Multideck: Leafy Greens', kind: 'floor', rect: { x: 0, y: 0, w: 10, h: 20 } },
  { id: 'z-ground', name: 'Potatoes & Onions', kind: 'floor', rect: { x: 10, y: 0, w: 10, h: 20 } },
  { id: 'z-markdown', name: 'Markdown Shelf', kind: 'markdown', rect: { x: 50, y: 50, w: 10, h: 10 } },
];

test('getZone, zoneName and markdownZone', () => {
  assert.equal(getZone(zones, 'z-ground')?.name, 'Potatoes & Onions');
  assert.equal(zoneName(zones, 'z-leafy'), 'Multideck: Leafy Greens');
  assert.equal(zoneName(zones, 'z-unknown'), 'z-unknown');
  assert.equal(markdownZone(zones)?.id, 'z-markdown');
  assert.equal(markdownZone(zones.slice(0, 2)), undefined);
});

test('rectsOverlap: touching edges do not overlap', () => {
  assert.equal(rectsOverlap(zones[0].rect, zones[1].rect), false);
  assert.equal(rectsOverlap(zones[0].rect, { x: 9, y: 19, w: 5, h: 5 }), true);
});

test('zoneAt: left/top edge inside, right/bottom edge outside', () => {
  assert.equal(zoneAt(zones, 0, 0)?.id, 'z-leafy');
  assert.equal(zoneAt(zones, 9.99, 5)?.id, 'z-leafy');
  assert.equal(zoneAt(zones, 10, 5)?.id, 'z-ground');
  assert.equal(zoneAt(zones, 5, 20), undefined);
  assert.equal(zoneAt(zones, 99, 99), undefined);
});

test('validateZones accepts a good layout', () => {
  assert.deepEqual(validateZones(zones), []);
});

test('validateZones reports bad ids, kinds, rectangles and overlaps', () => {
  const errors = validateZones(/** @type {any} */ ([
    zones[0],
    { ...zones[0], rect: { x: 80, y: 80, w: 5, h: 5 } },
    { id: 'z-a', name: '', kind: 'cool_room', rect: { x: 30, y: 0, w: 5, h: 5 } },
    { id: 'z-b', name: 'B', kind: 'floor', rect: { x: 95, y: 0, w: 10, h: 5 } },
    { id: 'z-c', name: 'C', kind: 'floor', rect: { x: 40, y: 40, w: 0, h: 5 } },
    { id: 'z-d', name: 'D', kind: 'floor', rect: { x: 'left', y: 0, w: 1, h: 1 } },
    { id: 'z-e', name: 'E', kind: 'floor', rect: { x: 5, y: 5, w: 2, h: 2 } },
    { id: '', name: 'F', kind: 'floor', rect: { x: 70, y: 70, w: 2, h: 2 } },
  ]));
  for (const expected of [
    'zone z-leafy: duplicate id',
    'zone z-a: missing name',
    'zone z-a: unknown kind cool_room',
    'zone z-b: rect outside 0-100',
    'zone z-c: rect must have positive size',
    'zone z-d: rect needs numeric x, y, w, h',
    'zones z-leafy and z-e overlap',
    'zone without id',
  ]) {
    assert.ok(errors.includes(expected), `missing error: ${expected}\n${errors.join('\n')}`);
  }
});
