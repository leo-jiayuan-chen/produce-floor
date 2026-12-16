# Mutation testing

Each row is a one-line change to `src/domain`, applied on its own. The full
suite (`node --test`) was run with the change in place, the failing tests were
recorded, and the file was restored. A mutation is "killed" when at least one
test fails. Rows 1-23 were all killed. Rows 24-32 (12/2, after the seed rebuild)
had four survivors; see the notes under the table. Rows 33-43 (12/2, fix
pass) also cover `src/forge` and were all killed. The floor map's alert filter
(`static/floor/src/main.js`) has no unit test. The built bundle carries it,
but the live demo data had no held-back hazard, so it has not been seen
working on screen. Rows 44-60 (12/6: small-stock dumps, slow sellers marked
down in part, the seed fixes) had one survivor, 56: no test pins which line
the demo over-sends, only that there is a slow seller. Rows 52 and 53 first
survived; the walk and the app now share `actOnMarkdownItem`, and a seed test
checks that part of a slow seller's batch stays on the shelf.

The runner applied each change by exact string match (exactly one match
required) and restored the original file afterwards.

| # | File | Mutation | Change | Killed by | Result |
|---|------|----------|--------|-----------|--------|
| 1 | `triage.js` | Damaged A/B P2 threshold `>=` to `>` | `} else if (atRiskCents >= settings.damagedAtRiskP2Cents) {` → `} else if (atRiskCents > settings.damagedAtRiskP2Cents) {` | damaged A/B: exactly $50.00 at risk is P2, one cent less is P3 | killed (1 failing) |
| 2 | `store.js` | Gap duplicate window shortened 240 to 180 min | `duplicateWindowMinutes: { hazard: 30, damaged: 120, gap: 240, price: 1440 },` → `duplicateWindowMinutes: { hazard: 30, damaged: 120, gap: 180, price: 1440 },` | defaults are frozen and match the spec; duplicate gap: same zone and product, window inclusive at exactly 4 hours | killed (2 failing) |
| 3 | `triage.js` | Duplicate window end `<=` to `<` | `if (age <= windowMinutes) return true;` → `if (age < windowMinutes) return true;` | duplicate gap: same zone and product, window inclusive at exactly 4 hours; hazard duplicates compare zone only, 30-minute window (+2 more) | killed (4 failing) |
| 4 | `disposition.js` | Grade C restriction dropped (C may be marked down) | `if (grade === 'C') return [{ action: 'dump' }];` → (line deleted) | grade C can only be dumped; decideDamaged writes the ledger entry a lead confirms (+3 more) | killed (5 failing) |
| 5 | `disposition.js` | Dump allowed for grade A/B | `if (grade === undefined) options.push({ action: 'dump' });` → `options.push({ action: 'dump' });` | grade A and B stock is never dumped; ungraded stock may be; decideDamaged refuses options the rules do not allow (+1 more) | killed (3 failing) |
| 6 | `triage.js` | Peak bump cap removed (P2 gap bumped to P1) | `const bumped = bumpPriority(priority, 'P2');` → `const bumped = bumpPriority(priority, 'P1');` | the demo moment: Saturday peak, and the morning markdown list is waiting; gap: the peak bump is capped at P2 (P1 is only for hazards) | killed (2 failing) |
| 7 | `triage.js` | Assignee tie-break by staff id reversed | `.sort((a, b) => a.open - b.open \|\| byString(a.member.id, b.member.id))[0];` → `.sort((a, b) => a.open - b.open \|\| byString(b.member.id, a.member.id))[0];` | damaged grade C is P2 however small, and the only recommendation is dump; assignee: covering the zone, ties broken by staff id (+1 more) | killed (3 failing) |
| 8 | `expiry.js` | daysRemaining off by one | `return product.shelfLifeDays - daysOnShelf(batch, now, store);` → `return product.shelfLifeDays - daysOnShelf(batch, now, store) - 1;` | days remaining = shelf life - days on shelf; 0 is the last day; the demo moment: Saturday peak, and the morning markdown list is waiting | killed (2 failing) |
| 9 | `expiry.js` | Markdown list days remaining off by one | `const remaining = product.shelfLifeDays - onShelf;` → `const remaining = product.shelfLifeDays - onShelf + 1;` | markdown list: expired, last day, one day left, and two days left on a fragile line; slow seller: listed only when stock on hand / daily sales is more than the days left (+4 more) | killed (6 failing) |
| 10 | `expiry.js` | Slow-seller test `>` to `>=` | `if (!(shelfQty / perDay > remaining)) continue;` → `if (!(shelfQty / perDay >= remaining)) continue;` | slow seller: listed only when stock on hand / daily sales is more than the days left | killed (1 failing) |
| 11 | `expiry.js` | Near-expiry boundary `<=` to `<` | `if (remaining <= NEAR_EXPIRY_DAYS) return` → `if (remaining < NEAR_EXPIRY_DAYS) return` | dateRule boundaries; markdown list: expired, last day, one day left, and two days left on a fragile line (+2 more) | killed (4 failing) |
| 12 | `triage.js` | Waiting (out until delivery) gaps counted as overdue | `return isOpen(report) && Boolean(report.dueAt)` → `return isUnresolved(report) && Boolean(report.dueAt)` | overdue only after the due time, and never while waiting for delivery | killed (1 failing) |
| 13 | `triage.js` | Out-of-stock check `<= 0` to `< 0` (never out until delivery) | `if (onHand <= 0) {` → `if (onHand < 0) {` | gap with nothing left: out until the next delivery, lost sales over trading hours until then; out-of-stock lost sales follow the configured delivery time | killed (2 failing) |
| 14 | `triage.js` | Out-of-stock lost sales count closed hours too | `const hours = tradingMinutesBetween(now, delivery, store) / 60;` → `const hours = minutesBetween(now, delivery) / 60;` | gap with nothing left: out until the next delivery, lost sales over trading hours until then; out-of-stock lost sales follow the configured delivery time | killed (2 failing) |
| 15 | `store.js` | nextDeliveryAt `>` to `>=` | `if (instant.getTime() > at) return instant;` → `if (instant.getTime() >= at) return instant;` | nextDeliveryAt is strictly after now, default daily at 06:00; nextDeliveryAt follows a configured schedule | killed (2 failing) |
| 16 | `time.js` | Weekly window end inclusive | `if (end > start) return window.days.includes(weekday) && minutes >= start && minutes < end;` → `if (end > start) return window.days.includes(weekday) && minutes >= start && minutes <= end;` | isShiftActive: start inclusive, end exclusive; the 14:00-14:30 handover overlap has both shifts on the floor (+4 more) | killed (6 failing) |
| 17 | `disposition.js` | Disposition tie order swapped | `const TIE_ORDER = ['markdown50', 'markdown30', 'value_bag', 'juicing', 'dump'];` → `const TIE_ORDER = ['markdown30', 'markdown50', 'value_bag', 'juicing', 'dump'];` | a recovery tie goes to the option that clears more stock (markdown 50% first) | killed (1 failing) |
| 18 | `disposition.js` | Juicing allowed for any product | `if (!product.juicing) return null;` → (line deleted) | juicing bags only for juicing fruit, 2 kg per bag; grade A and B stock is never dumped; ungraded stock may be (+1 more) | killed (3 failing) |
| 19 | `disposition.js` | Shrink no longer clamped at zero | `shrinkCents: Math.max(0, costCents - recoveredCents),` → `shrinkCents: costCents - recoveredCents,` | recommendation picks the allowed option with the highest expected recovery; money is always whole cents (+1 more) | killed (3 failing) |
| 20 | `money.js` | percentChange zero guard removed | `if (previous === 0) return null;` → (line deleted) | percentChange gives no percentage when the previous period was zero; compare returns current, previous, difference and percentage (+4 more) | killed (6 failing) |
| 21 | `catalog.js` | Fast-mover hourly threshold `>=` to `>` | `const byThreshold = product.hourlyUnits >= settings.fastMoverHourlyUnits;` → `const byThreshold = product.hourlyUnits > settings.fastMoverHourlyUnits;` | fastMover: top N by rank, or exactly at the hourly threshold; gap: exactly at the hourly threshold is P2 | killed (2 failing) |
| 22 | `reports.js` | Duplicate gaps counted twice in lost sales | `if (report.type !== 'gap' \|\| report.duplicateOf) return 0;` → `if (report.type !== 'gap') return 0;` | gap lost sales: duplicates and other report types count nothing; shrink report totals for the week (+4 more) | killed (6 failing) |
| 23 | `reports.js` | Report period end inclusive | `if (at < start \|\| at >= end) continue;` → `if (at < start \|\| at > end) continue;` | shrink report totals for the week; shrink report by zone: largest shrink first, with the change on last week (+2 more) | killed (4 failing) |
| 24 | `seed.js` | Work counted as done with nobody on shift | `if (p.minutes >= NIGHT_END && p.minutes < close + CLOSING_MINUTES && onShiftAt(new Date(ms)).length > 0) return ms;` → `if (p.minutes >= NIGHT_END && p.minutes < close + CLOSING_MINUTES) return ms;` | — | survived (equivalent in this data) |
| 25 | `seed.js` | Damage no longer capped at a box corner | `Math.min(demand.get(p.id) * rng.float(0.03, 0.12), damageCap(p))` → `demand.get(p.id) * rng.float(0.03, 0.12)` | a damage report is a few items, and only a dropped case is bigger (added after this survived the first run) | killed (1 failing) |
| 26 | `seed.js` | Damage not limited to what is on the shelf | `const qty = roundQty(p, Math.min(want, onHandAt(p, minute) * 0.5));` → `const qty = roundQty(p, want);` | — | survived |
| 27 | `seed.js` | Duplicate may come from the first reporter | `const reporters = on.filter((e) => !first.has(e.member.id));` → `const reporters = on;` | the demo moment: Saturday peak, and the morning markdown list is waiting; a duplicate is closed as a duplicate, not worked as a gap, and comes from someone else | killed (2 failing) |
| 28 | `seed.js` | Duplicate gap treated as out until delivery | `const outOfStock = report.type === 'gap' && !report.duplicateOf && ` → `const outOfStock = report.type === 'gap' && ` | — | survived (equivalent) |
| 29 | `seed.js` | Damaged done before the lead confirms | `if (confirmed) resolvedAt = confirmed.at.getTime();` → (line deleted) | work is done by someone on shift, between 05:00 and half an hour after close; damaged stock is done when the lead confirms it, and an overnight wait ends after the next shift starts | killed (2 failing) |
| 30 | `seed.js` | Refaced even after the delivery came | `refacedAt = faced < expectedDeliveryAt ? faced : null;` → `refacedAt = faced;` | — | survived (equivalent in this data) |
| 31 | `seed.js` | Resolver kept even when off shift | `(onShiftId(ms, preferred) ? preferred : whoAt(new Date(ms), zoneId))` → `(preferred ?? whoAt(new Date(ms), zoneId))` | work is done by someone on shift, between 05:00 and half an hour after close | killed (1 failing) |
| 32 | `disposition.js` | resolveGap accepts no resolver | `if (!by) throw new TypeError('resolveGap needs by (the staff member who did it)');` → (line deleted) | resolveGap: restock closes it; out_until_delivery parks it until the next delivery | killed (1 failing) |
| 33 | `forge/merge.js` | Stale duplicate link kept after a reseed | `r.duplicateOf && !ids.has(r.duplicateOf)` → `false` | mergeReports: a Jira report kept across a reseed drops a duplicate link to a report that is gone | killed (1 failing) |
| 34 | `forge/merge.js` | Every duplicate link dropped | `!ids.has(r.duplicateOf)` → `true` | mergeReports: a duplicate link to a report that still exists is kept | killed (1 failing) |
| 35 | `forge/views.js` | Duplicate held back even after its original is closed | `return Boolean(original && isUnresolved(original));` → `return Boolean(original);` | once the original is closed, a suspected duplicate counts, alerts and shows on the map like any report | killed (1 failing) |
| 36 | `forge/views.js` | Duplicate never held back | `return Boolean(original && isUnresolved(original));` → `return false;` | a suspected duplicate stays on the map, tagged, without counting its stock twice; once the original is closed, … | killed (2 failing) |
| 37 | `forge/views.js` | Held-back hazard still gets a spot on the map | `spot: r.type === 'hazard' && !heldBack(state, r) ? hazardSpot(geo) : null,` → `spot: r.type === 'hazard' ? hazardSpot(geo) : null,` | once the original is closed, … | killed (1 failing) |
| 38 | `forge/ops.js` | Acting on a duplicate keeps the duplicate link | `if (chosen.key !== 'duplicate') delete next.duplicateOf;` → (line deleted) | acting on a suspected duplicate as a report of its own clears the duplicate link | killed (1 failing) |
| 39 | `forge/ops.js` | Closing as a duplicate also drops the link | `if (chosen.key !== 'duplicate') delete next.duplicateOf;` → `delete next.duplicateOf;` | acting on a suspected duplicate as a report of its own clears the duplicate link | killed (1 failing) |
| 40 | `expiry.js` | Slow-seller check without the float tolerance | `shelfQty / perDay > remaining + 1e-9` → `shelfQty / perDay > remaining` | slow seller: exactly enough days is not slow, even when the quantities add up with float error | killed (1 failing) |
| 41 | `expiry.js` | Every slow-seller line talks as if the days left were this batch's | `oldest.batch === batch` → `true` | slow seller is checked first-in-first-out; slow seller: a batch marked down for a middle batch does not call that batch the newest | killed (2 failing) |
| 42 | `triage.js` | Sold out after closing still prices "× 0 trading h" | `hours > 0 ? \`Lost sales: … until` → `true ? \`Lost sales: … until` | gap with nothing left: out until the next delivery, lost sales over trading hours until then | killed (1 failing) |
| 43 | `triage.js` | Short windows never read as minutes | `if (hours >= 0.1)` → `if (true)` | gap with stock on hand: lost sales count trading hours only | killed (1 failing) |
| 44 | `disposition.js` | Exactly 0.25 kg counts as too small | `qty < MIN_STICKER_KG - 1e-9` → `qty <= MIN_STICKER_KG` | loose stock too small to sticker is dumped, and the bin is the only choice | killed (1 failing) |
| 45 | `disposition.js` | Too-small stock can still be marked down | `grade === 'C' \|\| expired \|\| tooSmallToSticker(…)` → `grade === 'C' \|\| expired` | loose stock too small to sticker …; the seed history (the walk dumps small batches) | killed (28 failing) |
| 46 | `disposition.js` | A too-small batch cannot be dumped without a grade | `reason !== 'expired' && !tooSmallToSticker(…)` → `reason !== 'expired'` | as 45 | killed (28 failing) |
| 47 | `expiry.js` | Markdown list never turns a small row into a dump | `option.action === 'markdown' && tooSmallToSticker(…)` → `false` | as 45 | killed (28 failing) |
| 48 | `expiry.js` | A loose slow-seller excess smaller than a bag | `Math.ceil(Math.max(excess, MIN_STICKER_KG) * 10 …)` → `Math.ceil(excess * 10 …)` | slow seller: a loose excess is stickered as at least a bag worth the sticker | killed (1 failing) |
| 49 | `expiry.js` | Excess rounded to nearest, not up | `Math.ceil(excess - 1e-9)` → `Math.round(excess)` | slow seller uses the real trading hours by default | killed (1 failing) |
| 50 | `expiry.js` | Slow seller marks the whole batch again | `if (take >= oldest.left - 1e-9)` → `if (true)` | 8 slow-seller tests | killed (8 failing) |
| 51 | `expiry.js` | A batch marked down twice keeps only the last part | `(before?.qty ?? 0) + take` → `take` | slow seller: a batch marked down twice over shows as one row with the total | killed (1 failing) |
| 52 | `seed.js` | The walk empties a partly marked batch | `batch.qty = acted.left;` → `batch.qty = 0;` | a slow seller is marked down in part: the rest of its batch stays on the shelf | killed (1 failing) |
| 53 | `expiry.js` | The ledger books the whole batch for a part | `qty: item.qty` → `qty: item.batchQty` (in `actOnMarkdownItem`) | acting on a row books the row's stock …; acting on a slow seller's excess … | killed (2 failing) |
| 54 | `seed.js` | Second damage report inside the duplicate window | `minute - taken[…].minute < …damaged` → `false` | every damage report in the history is real stock | killed (1 failing) |
| 55 | `seed.js` | No over-sent line for the demo | `overSendForDemo(…)` → (line deleted) | the demo moment; whatever day the demo is set up …; acting on a slow seller's excess … | killed (3 failing) |
| 56 | `seed.js` | Over-send picks the last line that works, not the one needing fewest cases | `cases <= 4 && (!best \|\| cases < best.cases)` → `cases <= 4` | — | **survived** |
| 57 | `seed.js` | No Saturday casual | `['S09', [6], …]` → `['S09', [], …]` | on the Saturday peak a team member, not just the lead, covers each multideck | killed (1 failing) |
| 58 | `forge/ops.js` | Acting on a part removes the whole batch | batch map → filter out the batch first | acting on a slow seller's excess marks down only that part … | killed (1 failing) |
| 59 | `seed.js` | Lemons back in juicing bags | `{ avgUnitKg: 0.13 }` → `{ avgUnitKg: 0.13, juicing: true }` | fragile lines mark down early, juicing and value bags … | killed (1 failing) |
| 61 | `forge/panel.js` | Panel shows on every portal after set-up | `return String(portalId) === String(config.serviceDeskId);` → `return true;` | after set-up it shows only on that project's portal | killed (1 failing) |
| 62 | `forge/panel.js` | Panel hidden everywhere before set-up | `if (!config?.serviceDeskId) return true;` → `… return false;` | before set-up the panel shows on every portal | killed (1 failing) |
| 63 | `forge/panel.js` | A missing portal id hides the panel | portal-id guard deleted | a portal id the context does not carry falls back to showing | killed (1 failing) |
| 60 | `expiry.js` | Nothing left of a partly marked batch | `left: roundQty(…)` → `left: 0` | acting on a row books …; acting on a slow seller's excess …; a slow seller is marked down in part … | killed (3 failing) |

Survivors from rows 24-32:

- 24: the seed never plans work inside an uncovered stretch between 05:00 and
  close + 30 min (the only gaps are 05:00-06:00 Friday and Saturday, before any
  report exists), so the on-shift check never changes the output. It stays as
  a guard for other rosters.
- 26: the half-of-what-is-on-the-shelf limit only shows in the internal stock
  levels, which the output does not carry. The sell-out test catches the worst
  case (damage after a line ran out) but not this one-line change.
- 28: duplicates take the duplicate branch before `outOfStock` is read, so the
  extra guard is redundant. Kept for clarity.
- 30: a sold-out shelf is always faced within the gap SLA, well before the
  next 06:00 delivery, so the `faced < expectedDeliveryAt` test never fails in
  the seed.

## Round 2 (forge layer)

12/8. Rows 64-214 are small changes to `src/forge`, the layer between the
domain code and Forge: reading a request (`parse.js`), the portal panel, KVS
chunking, the Rovo actions, the read models (`views.js`), decisions
(`ops.js`, `decide.js`), the Jira comments (`adf.js`), the Jira trigger,
locks and storage, the resolvers and the Jira REST helpers. Each change was
applied on its own and the tests run with it in place, then the file was
restored, as in round 1. The first run used the suite as it stood at
2113e64; every row that survived it and mattered got a test, and a second
run with the new tests confirmed the kill. Only the `forge-*` test files
import `src/forge`, so the first run used them alone from row 115 on, and
the second run throughout; the verdicts are the same as with the full suite,
the runs shorter. A run that never finishes counts as killed (90 s limit).
The whole suite is now 307 tests: 306 pass and one is a `todo` for the bug
below.

Before this round, trigger, decide, storage, resolvers, jira and actions
had no tests at all: they import `@forge/api` and `@forge/kvs`. The new test
files swap both packages for in-memory fakes with `mock.module`
(`test/helpers/forge-fakes.js`): a KVS that honours `FAIL_IF_EXISTS`,
`limit` and cursors, and a small Jira with issues, properties, comments,
transitions, priorities, permissions per caller (the app has all of them, the
signed-in user only those a test gives), and paged project and service desk
lists. `@forge/resolver` is the real package. `mock.module` needs
`--experimental-test-module-mocks` (Node 22.3 and later); `npm test` and
`npm run coverage` now pass it, and the 240 existing tests pass with it.
Tests that depend on the clock fix `Date` with `mock.timers` at Wed 2 Dec
14:15 Sydney, the same moment the other forge tests use.

| File | Tried | Killed by the old suite | Killed by an added test | Survived |
|------|-------|-------------------------|-------------------------|----------|
| `forge/parse.js` | 28 | 15 | 12 | 1 |
| `forge/panel.js` | 1 | 1 | 0 | 0 |
| `forge/chunks.js` | 6 | 3 | 3 | 0 |
| `forge/actions.js` | 19 | 0 | 19 | 0 |
| `forge/views.js` | 18 | 4 | 14 | 0 |
| `forge/ops.js` | 9 | 2 | 6 | 1 |
| `forge/adf.js` | 7 | 0 | 7 | 0 |
| `forge/trigger.js` | 19 | 1 | 18 | 0 |
| `forge/decide.js` | 11 | 0 | 11 | 0 |
| `forge/storage.js` | 14 | 1 | 13 | 0 |
| `forge/resolvers.js` | 7 | 0 | 7 | 0 |
| `forge/jira.js` | 12 | 0 | 12 | 0 |
| **all** | 151 | 27 | 122 | 2 |

| # | File | Mutation | Change | Killed by | Result |
|---|------|----------|--------|-----------|--------|
| 64 | `forge/parse.js` | Decimal comma not read | `Number(String(v).replace(',', '.'))` → `Number(String(v))` | an explicit grade and a decimal quantity win over word hints | killed (1 failing) |
| 65 | `forge/parse.js` | Stored panel fields without a key kept | `.filter((f) => f && f.key)` → `.filter((f) => f)` | a submitted panel value reads the same as a plain one | killed (1 failing) |
| 66 | `forge/parse.js` | Panel quantity left as text | `if (report.qty !== undefined) report.qty = num(report.qty);` → (deleted) | panel values are coerced and fill the zone from the product | killed (1 failing) |
| 67 | `forge/parse.js` | Panel facings left as text | `if (report.facingsEmpty !== undefined) report.facingsEmpty = num(report.facingsEmpty);` → (deleted) | a facings count stored as text is read as a number | killed (1 failing; test added after this survived the first run) |
| 68 | `forge/parse.js` | Panel zone not filled from the product | `if (report.productId && !report.zoneId) report.zoneId =` → `if (false) report.zoneId =` | panel values are coerced and fill the zone from the product | killed (1 failing) |
| 69 | `forge/parse.js` | Hazard text keeps a product | `if (product && report.type !== 'hazard') report.productId = product.id;` → `if (product) report.productId = product.id;` | a hazard sits where the reporter says, not where a product it mentions is sold | killed (1 failing; test added after this survived the first run) |
| 70 | `forge/parse.js` | Zone words win over the product zone | `report.zoneId = product && report.type !== 'hazard' ? product.zoneId : (zoneId ?? product?.zoneId);` → `report.zoneId = zoneId ?? product?.zoneId;` | damaged stock is filed under the product's own zone, wherever it was found | killed (1 failing; test added after this survived the first run) |
| 71 | `forge/parse.js` | Hazard zone taken from a product before the place named | `(zoneId ?? product?.zoneId)` → `(product?.zoneId ?? zoneId)` | a hazard sits where the reporter says, not where a product it mentions is sold | killed (1 failing; test added after this survived the first run) |
| 72 | `forge/parse.js` | Explicit "grade x" ignored | `const g = /\bgrade\s*([abc])\b/.exec(t);` → `const g = null;` | an explicit grade and a decimal quantity win over word hints | killed (1 failing) |
| 73 | `forge/parse.js` | Pack size read as the quantity | `.exec(t.replace(/\b\d+\s*g\b/g, ''))` → `.exec(t)` | pack sizes in product names are not read as the quantity | killed (1 failing) |
| 74 | `forge/parse.js` | Facings count not read from text | `if (f) report.facingsEmpty = Number(f[1]);` → (deleted) | gaps, price tags and hazards each get their own fields | killed (1 failing) |
| 75 | `forge/parse.js` | "No price tag" read as wrong price | `report.issue = /\b(missing\|no (price\|tag\|label\|ticket)\|without a (price\|tag\|label))\b/.test(t)` → `report.issue = /\b(missing)\b/.test(t)` | gaps, price tags and hazards each get their own fields | killed (1 failing) |
| 76 | `forge/parse.js` | "Spilt"/"smashed" not a spill | `: /\b(spill\|spilt\|spilled\|smashed\|split open)\b/.test(t)` → `: /\b(spill)\b/.test(t)` | hazard kinds: spilt is a spill, broken glass is just a hazard | killed (1 failing; test added after this survived the first run) |
| 77 | `forge/parse.js` | Unknown hazard read as wet floor | `: 'other';` → `: 'wet_floor';` | hazard kinds: spilt is a spill, broken glass is just a hazard | killed (1 failing; test added after this survived the first run) |
| 78 | `forge/parse.js` | Unknown type also asks for zone and product | `missing.push('what happened (damaged stock, empty gap, price tag or hazard)'); ⏎ return missing;` → `missing.push('what happened (damaged stock, empty gap, price tag or hazard)');` | vague text lists what is missing in plain words | killed (1 failing) |
| 79 | `forge/parse.js` | Hazard asks for a product | `if (report.type !== 'hazard' && (!report.productId` → `if ((!report.productId` | gaps, price tags and hazards each get their own fields; vague text lists what is missing in plain words (+1 more) | killed (3 failing) |
| 80 | `forge/parse.js` | Zero quantity passes the plain check | `report.qty > 0)) missing.push('how much (quantity)');` → `report.qty >= 0)) missing.push('how much (quantity)');` | the plain questions hold at the edges: no quantity, and 1 to 50 facings | killed (1 failing; test added after this survived the first run) |
| 81 | `forge/parse.js` | Quantity cap exclusive | `report.qty > maxReportQty(unit)` → `report.qty >= maxReportQty(unit)` | a quantity too big for one report is asked again, not triaged | killed (1 failing) |
| 82 | `forge/parse.js` | Part items allowed | `\|\| (unit !== 'kg' && !Number.isInteger(report.qty))` → (deleted) | a quantity too big for one report is asked again, not triaged | killed (1 failing) |
| 83 | `forge/parse.js` | Facings cap exclusive | `report.facingsEmpty <= MAX_FACINGS))` → `report.facingsEmpty < MAX_FACINGS))` | the plain questions hold at the edges: no quantity, and 1 to 50 facings | killed (1 failing; test added after this survived the first run) |
| 84 | `forge/parse.js` | Zero facings passes the plain check | `report.facingsEmpty > 0 && report.facingsEmpty <= MAX_FACINGS))` → `report.facingsEmpty >= 0 && report.facingsEmpty <= MAX_FACINGS))` | the plain questions hold at the edges: no quantity, and 1 to 50 facings | killed (1 failing; test added after this survived the first run) |
| 85 | `forge/parse.js` | Technical validation messages added to plain ones | `if (missing.length === 0) {` → `if (true) {` | pack sizes in product names are not read as the quantity; vague text lists what is missing in plain words (+1 more) | killed (3 failing) |
| 86 | `forge/parse.js` | Incomplete panel returned without the text | `if (fromPanel && fromPanel.missing.length === 0) return` → `if (fromPanel) return` | the panel wins, and text only fills what the panel left out | killed (1 failing) |
| 87 | `forge/parse.js` | Text wins over the panel | `const merged = { ...fromText.report, ...fromPanel.report };` → `const merged = { ...fromPanel.report, ...fromText.report };` | the panel marker alone is enough to read the panel, even with no zone picked; with a half-filled panel the panel wins field by field, and a different type drops the text's own details | killed (2 failing; test added after this survived the first run) |
| 88 | `forge/parse.js` | Text fields dropped even when types agree | `if (fromPanel.report.type && fromText.report.type !== fromPanel.report.type) {` → `if (fromPanel.report.type) {` | the panel wins, and text only fills what the panel left out | killed (1 failing) |
| 89 | `forge/parse.js` | Text quantity kept on a clashing type | `for (const k of ['grade', 'qty', 'issue', 'kind', 'facingsEmpty'])` → `for (const k of ['grade', 'issue', 'kind', 'facingsEmpty'])` | with a half-filled panel the panel wins field by field, and a different type drops the text's own details | killed (1 failing; test added after this survived the first run) |
| 90 | `forge/parse.js` | Product name ties go to the last one | `term.length > best.len` → `term.length >= best.len` | — | **survived** (ties are rare and the order between them is arbitrary; see the notes) |
| 91 | `forge/parse.js` | Generic last word ("apples") picks a product | `if (!['apples', 'pears', 'tomatoes', 'onions', 'potatoes', 'lettuce', 'leaves', 'mix', 'quarter'].includes(last)) terms.add(last);` → `terms.add(last);` | a generic word like "apples" does not pick one product out of several | killed (1 failing; test added after this survived the first run) |
| 92 | `forge/panel.js` | Portal id compared without string conversion | `return String(portalId) === String(config.serviceDeskId);` → `return portalId === config.serviceDeskId;` | after set-up it shows only on that project's portal | killed (1 failing) |
| 93 | `forge/chunks.js` | Raw bytes measured, not the stored form | `Buffer.byteLength(JSON.stringify(s), 'utf8')` → `Buffer.byteLength(s, 'utf8')` | the demo history fits in a few chunks under the KVS limit; quotes count twice: a piece of quotes stays under the cap once escaped | killed (2 failing) |
| 94 | `forge/chunks.js` | Low surrogate treated as a half pair | `last >= 0xd800 && last <= 0xdbff` → `last >= 0xd800 && last <= 0xdfff` | no piece starts or ends inside a surrogate pair, at any cap | killed (1 failing; test added after this survived the first run) |
| 95 | `forge/chunks.js` | Lone half pair steps back to nothing | `end = end - i > 1 ? end - 1 : end + 1;` → `end = end - 1;` | the suite hangs (chunks: a lone half pair loops forever) | killed (timeout) |
| 96 | `forge/chunks.js` | No minimum piece size | `if (!(maxBytes >= 4)) throw new RangeError('maxBytes must be at least 4'); ⏎` → (deleted) | a piece size too small to hold any text is refused, not looped on | killed (1 failing; test added after this survived the first run) |
| 97 | `forge/chunks.js` | Chunk size over the KVS cap | `export const CHUNK_BYTES = 200 * 1024;` → `export const CHUNK_BYTES = 300 * 1024;` | every stored piece of the demo history fits the real 240 KiB KVS value cap | killed (1 failing; test added after this survived the first run) |
| 98 | `forge/chunks.js` | joinJson accepts non-strings | `if (!Array.isArray(chunks) \|\| chunks.some((c) => typeof c !== 'string')) {` → `if (!Array.isArray(chunks)) {` | empty and invalid input | killed (1 failing) |
| 99 | `forge/actions.js` | Inputs under payload.inputs ignored | `payload?.[name] ?? payload?.inputs?.[name]` → `payload?.[name]` | the shrink period takes the words people use | killed (1 failing; test added after this survived the first run) |
| 100 | `forge/actions.js` | Inputs not trimmed | `return typeof v === 'string' ? v.trim() \|\| undefined : v;` → `return v;` | a decision in everyday words is recorded for the right item, by the linked person; problems come back as an error the agent can read out | killed (2 failing; test added after this survived the first run) |
| 101 | `forge/actions.js` | Default period last week | `(input(payload, 'period') ?? 'this_week')` → `(input(payload, 'period') ?? 'last_week')` | the shrink period takes the words people use | killed (1 failing; test added after this survived the first run) |
| 102 | `forge/actions.js` | Period words with spaces not joined | `.toLowerCase().trim().replace(/[\s-]+/g, '_'); ⏎ const PERIODS` → `.toLowerCase().trim(); ⏎ const PERIODS` | the shrink period takes the words people use | killed (1 failing; test added after this survived the first run) |
| 103 | `forge/actions.js` | today maps to the week | `today: 'day', day: 'day'` → `today: 'week', day: 'day'` | the shrink period takes the words people use | killed (1 failing; test added after this survived the first run) |
| 104 | `forge/actions.js` | last_week maps to this week | `last_week: 'last_week', previous_week` → `last_week: 'week', previous_week` | the shrink period takes the words people use | killed (1 failing; test added after this survived the first run) |
| 105 | `forge/actions.js` | previous_week maps to this week | `previous_week: 'last_week' }` → `previous_week: 'week' }` | the shrink period takes the words people use | killed (1 failing; test added after this survived the first run) |
| 106 | `forge/actions.js` | Unknown period accepted | `if (!period) return { error:` → `if (false) return { error:` | the shrink period takes the words people use | killed (1 failing; test added after this survived the first run) |
| 107 | `forge/actions.js` | Decision not lower-cased | `input(payload, 'decision')?.toLowerCase().replace(/[\s-]+/g, '_')` → `input(payload, 'decision')?.replace(/[\s-]+/g, '_')` | a decision in everyday words is recorded for the right item, by the linked person | killed (1 failing; test added after this survived the first run) |
| 108 | `forge/actions.js` | Decision spaces not joined | `?.toLowerCase().replace(/[\s-]+/g, '_'); ⏎ if (!ref)` → `?.toLowerCase(); ⏎ if (!ref)` | a decision in everyday words is recorded for the right item, by the linked person; out of stock parks a gap and says until when; a hazard closes with no money lines; binned is a dump | killed (2 failing; test added after this survived the first run) |
| 109 | `forge/actions.js` | Batch ids sent to the report path | `if (/^B-/i.test(ref))` → `if (false)` | a batch from the markdown list is acted on through the same action | killed (1 failing; test added after this survived the first run) |
| 110 | `forge/actions.js` | Rovo principal ignored | `context?.principal?.accountId ?? payload?.context` → `payload?.context` | a decision in everyday words is recorded for the right item, by the linked person | killed (1 failing; test added after this survived the first run) |
| 111 | `forge/actions.js` | Money read from a missing ledger entry | `...(out.ledgerEntry ⏎ ? {` → `...(true ⏎ ? {` | out of stock parks a gap and says until when; a hazard closes with no money lines; binned is a dump; the reply says whether Jira was updated | killed (2 failing; test added after this survived the first run) |
| 112 | `forge/actions.js` | Waiting-until time dropped | `...(out.report.expectedDeliveryAt ? { waitingUntil` → `...(false ? { waitingUntil` | out of stock parks a gap and says until when; a hazard closes with no money lines; binned is a dump | killed (1 failing; test added after this survived the first run) |
| 113 | `forge/actions.js` | "50% off" maps to 30% | `'50%_off': 'markdown50'` → `'50%_off': 'markdown30'` | a decision in everyday words is recorded for the right item, by the linked person | killed (1 failing; test added after this survived the first run) |
| 114 | `forge/actions.js` | "out of stock" maps to restock | `out_of_stock: 'out_until_delivery'` → `out_of_stock: 'restock'` | out of stock parks a gap and says until when; a hazard closes with no money lines; binned is a dump | killed (1 failing; test added after this survived the first run) |
| 115 | `forge/actions.js` | "binned" maps to done | `binned: 'dump'` → `binned: 'done'` | out of stock parks a gap and says until when; a hazard closes with no money lines; binned is a dump | killed (1 failing; test added after this survived the first run) |
| 116 | `forge/actions.js` | Action errors thrown, not returned | `console.warn(`${name} failed: ${e.message}`); ⏎ return { error: e.message };` → `throw e;` | problems come back as an error the agent can read out | killed (1 failing; test added after this survived the first run) |
| 117 | `forge/actions.js` | Jira failure reported as success | `jira: out.sync ? (out.sync.error ?` → `jira: out.sync ? (false ?` | the reply says whether Jira was updated | killed (1 failing; test added after this survived the first run) |
| 118 | `forge/views.js` | Exactly 10 min left is not "soon" | `left <= 10 ? 'soon' : 'ok'` → `left < 10 ? 'soon' : 'ok'` | ten minutes or less is soon; overdue counts the minutes past | killed (1 failing; test added after this survived the first run) |
| 119 | `forge/views.js` | Overdue minutes negative | `late: -left` → `late: left` | ten minutes or less is soon; overdue counts the minutes past | killed (1 failing; test added after this survived the first run) |
| 120 | `forge/views.js` | Least urgent first | `rankOf(a) - rankOf(b) \|\|` → `rankOf(b) - rankOf(a) \|\|` | within a priority, the report due first comes first | killed (1 failing; test added after this survived the first run) |
| 121 | `forge/views.js` | Latest due first within a priority | `dueOf(a) - dueOf(b) \|\|` → `dueOf(b) - dueOf(a) \|\|` | within a priority, the report due first comes first | killed (1 failing; test added after this survived the first run) |
| 122 | `forge/views.js` | Waiting gaps dropped from the live list | `state.reports.filter((r) => isUnresolved(r)).sort(byUrgency)` → `state.reports.filter((r) => isOpen(r)).sort(byUrgency)` | a gap parked until the delivery stays on the floor as waiting, not open | killed (1 failing; test added after this survived the first run) |
| 123 | `forge/views.js` | Ambiguous zone word picks the first zone | `(ranked.length === 1 \|\| ranked[0].n > ranked[1].n)` → `(ranked.length >= 1)` | a word several zones share asks back instead of guessing | killed (1 failing; test added after this survived the first run) |
| 124 | `forge/views.js` | Last day read off by one | `item.daysRemaining === 0 ? 'Last day on shelf'` → `item.daysRemaining === 1 ? 'Last day on shelf'` | a markdown row on its last day says so | killed (1 failing; test added after this survived the first run) |
| 125 | `forge/views.js` | Last week ends on Monday 00:00 | `formatLocal(new Date(Date.parse(sr.range.end) - 1), tz)` → `formatLocal(new Date(Date.parse(sr.range.end)), tz)` | last week runs Monday to Sunday night; empty shelves show their lost sales and how many | killed (1 failing; test added after this survived the first run) |
| 126 | `forge/views.js` | Days counted rounds down | `Math.max(1, Math.ceil(elapsed / MS_PER_DAY))` → `Math.max(1, Math.floor(elapsed / MS_PER_DAY))` | a week in progress is compared with the same days of last week | killed (1 failing) |
| 127 | `forge/views.js` | Comparison wording swapped | `p === 'day' ? 'yesterday up to the same time'` → `p !== 'day' ? 'yesterday up to the same time'` | a week in progress is compared with the same days of last week | killed (1 failing) |
| 128 | `forge/views.js` | Last week not offset | `['last_week', 'last week', 'previous_week'].includes(period) ? -1 : 0` → `['last_week', 'last week', 'previous_week'].includes(period) ? 0 : 0` | a week in progress is compared with the same days of last week | killed (1 failing) |
| 129 | `forge/views.js` | Lost-sales-only reasons dropped | `.filter((r) => r.shrinkCents > 0 \|\| r.lostSalesCents > 0)` → `.filter((r) => r.shrinkCents > 0)` | last week runs Monday to Sunday night; empty shelves show their lost sales and how many | killed (1 failing; test added after this survived the first run) |
| 130 | `forge/views.js` | Gap count not shown for lost-sales reasons | `count: r.count \|\| r.gapCount` → `count: r.count` | last week runs Monday to Sunday night; empty shelves show their lost sales and how many | killed (1 failing; test added after this survived the first run) |
| 131 | `forge/views.js` | Waiting items counted open in zones | `const open = zi.filter((i) => i.status === 'open');` → `const open = zi;` | a gap parked until the delivery stays on the floor as waiting, not open | killed (1 failing; test added after this survived the first run) |
| 132 | `forge/views.js` | Waiting KPI always zero | `waiting: items.filter((i) => i.status === 'waiting').length` → `waiting: 0` | a gap parked until the delivery stays on the floor as waiting, not open | killed (1 failing; test added after this survived the first run) |
| 133 | `forge/views.js` | Zone open count includes waiting | `const open = items.filter(isOpen);` → `const open = items;` | a gap parked until the delivery stays on the floor as waiting, not open | killed (1 failing; test added after this survived the first run) |
| 134 | `forge/views.js` | Project not passed to the floor page | `project: config.projectKey ? {` → `project: false ? {` | only an admin of a project can connect it; its portal is found on a later page; the floor page is told which project it is connected to | killed (2 failing; test added after this survived the first run) |
| 135 | `forge/views.js` | Markdown zone filter dropped | `items = items.filter((i) => i.zoneId === z.id);` → (deleted) | the markdown list totals the rows and filters by zone | killed (1 failing) |
| 136 | `forge/ops.js` | Ref not trimmed | `String(ref).trim().toUpperCase()` → `String(ref).toUpperCase()` | a ref typed with spaces still finds the report; a done report offers no decisions | killed (1 failing; test added after this survived the first run) |
| 137 | `forge/ops.js` | Done report still offers decisions | `if (!report \|\| !isUnresolved(report)) return [];` → `if (!report) return [];` | a ref typed with spaces still finds the report; a done report offers no decisions | killed (1 failing; test added after this survived the first run) |
| 138 | `forge/ops.js` | Out-until-delivery recommendation not first | `const keys = first === 'restock' ? ['restock', 'out_until_delivery'] : ['out_until_delivery', 'restock'];` → `const keys = ['restock', 'out_until_delivery'];` | a gap with nothing left suggests waiting for the delivery first | killed (1 failing; test added after this survived the first run) |
| 139 | `forge/ops.js` | Ledger entry loses the Jira key | `if (report.issueKey) ledgerEntry.issueKey = report.issueKey;` → (deleted) | closing a request in Jira books the stock once, and the entry survives a demo reload; a write-off decided in the app lands in the ledger (+1 more) | killed (3 failing; test added after this survived the first run) |
| 140 | `forge/ops.js` | Decision not recorded on the report | `next.decision = chosen.key;` → (deleted) | closing a request in Jira books the stock once, and the entry survives a demo reload; a gap closed in Jira counts as restocked, even when the app suggested waiting for the delivery (+1 more) | killed (3 failing; test added after this survived the first run) |
| 141 | `forge/ops.js` | Batch recommendation not offered when outside the options | `if (!keys.includes(rec)) keys.unshift(rec);` → (deleted) | — | **survived** (equivalent in this data; see the notes) |
| 142 | `forge/ops.js` | Acting staff is whoever is first on shift | `on.find((e) => e.member.role === 'lead') ?? on[0]` → `on[0]` | with team members listed first on shift, the lead is still the one recorded | killed (1 failing; test added after this survived the first run) |
| 143 | `forge/ops.js` | Chosen decision ignored | `const chosen = decision ? options.find((o) => o.key === decision) : options[0]; ⏎ if (!chosen) {` → `const chosen = options[0]; ⏎ if (!chosen) {` | grade C damage can only be dumped and books the full cost as shrink; acting on a suspected duplicate as a report of its own clears the duplicate link (+1 more) | killed (3 failing) |
| 144 | `forge/ops.js` | Empty batches kept | `.filter((b) => b.qty > 0);` → (deleted) | acting on a markdown batch writes a ledger entry and takes the batch off the list | killed (1 failing) |
| 145 | `forge/adf.js` | No line break after a heading | `['paragraph', 'heading', 'blockquote', 'codeBlock']` → `['paragraph', 'blockquote', 'codeBlock']` | headings end their line like paragraphs | killed (1 failing; test added after this survived the first run) |
| 146 | `forge/adf.js` | 120 min SLA shown in minutes | `report.slaMinutes >= 120 ?` → `report.slaMinutes > 120 ?` | the triage note: two hours reads as 2 h, a hazard has no money line, a possible duplicate is named | killed (1 failing; test added after this survived the first run) |
| 147 | `forge/adf.js` | Zero money shown in the triage note | `const money = report.atRiskCents > 0` → `const money = report.atRiskCents >= 0` | the triage note: two hours reads as 2 h, a hazard has no money line, a possible duplicate is named | killed (1 failing; test added after this survived the first run) |
| 148 | `forge/adf.js` | Possible duplicate not in the triage note | `report.duplicateOf ? para(strong('Possible duplicate of ')` → `false ? para(strong('Possible duplicate of ')` | the triage note: two hours reads as 2 h, a hazard has no money line, a possible duplicate is named | killed (1 failing; test added after this survived the first run) |
| 149 | `forge/adf.js` | "recovered $0.00" shown for a dump | `if (ledgerEntry.recoveredCents > 0) money.push` → `if (ledgerEntry.recoveredCents >= 0) money.push` | a dump note does not claim money recovered; closing a request in Jira books the stock once, and the entry survives a demo reload | killed (2 failing; test added after this survived the first run) |
| 150 | `forge/adf.js` | P1 set as High in Jira | `P1: 'Highest', P2: 'High'` → `P1: 'High', P2: 'High'` | priorities map to the Jira priority names; a request with the panel filled in is triaged once and written back to Jira | killed (2 failing; test added after this survived the first run) |
| 151 | `forge/adf.js` | P4 set as Lowest in Jira | `P4: 'Low'` → `P4: 'Lowest'` | priorities map to the Jira priority names | killed (1 failing; test added after this survived the first run) |
| 152 | `forge/trigger.js` | Events from other projects triaged | `String(issue?.fields?.project?.id ?? '') === String(config.projectId)` → `String(issue?.fields?.project?.id ?? '') !== String(config.projectId)` | a request with the panel filled in is triaged once and written back to Jira; a linked team member is assigned in Jira, and a priority off the request screen is still set (+16 more) | killed (18 failing; test added after this survived the first run) |
| 153 | `forge/trigger.js` | Deleted requests ignored | `if (event.eventType === 'avi:jira:deleted:issue') return onDeleted(event);` → (deleted) | deleting a request takes an open report off the floor; a closed one stays as it was | killed (1 failing; test added after this survived the first run) |
| 154 | `forge/trigger.js` | Repeated created event writes Jira again | `if (existing?.jira) return;` → (deleted) | a request with the panel filled in is triaged once and written back to Jira | killed (1 failing; test added after this survived the first run) |
| 155 | `forge/trigger.js` | Panel read only once | `for (let i = 0; i < 3; i++) {` → `for (let i = 0; i < 1; i++) {` | a panel value Jira writes just after the issue is still read | killed (1 failing; test added after this survived the first run) |
| 156 | `forge/trigger.js` | Created and commented take different locks | `await withLock(`t:${key}`, async () => { ⏎ const existing` → `await withLock(`c:${key}`, async () => { ⏎ const existing` | a request missing details asks the reporter once, in public, and reads every reply together | killed (1 failing; test added after this survived the first run) |
| 157 | `forge/trigger.js` | Comment on a request never asked about triages it | `if (asked?.status !== 'needs_info') return;` → (deleted) | a comment on a request the app never asked about does not triage it | killed (1 failing; test added after this survived the first run) |
| 158 | `forge/trigger.js` | Earlier replies forgotten | `const replies = [...(asked.replies ?? []), reply]` → `const replies = [reply]` | a request missing details asks the reporter once, in public, and reads every reply together | killed (1 failing; test added after this survived the first run) |
| 159 | `forge/trigger.js` | Same question asked again on every reply | `const same = before?.status === 'needs_info' &&` → `const same = false &&` | a request missing details asks the reporter once, in public, and reads every reply together | killed (1 failing; test added after this survived the first run) |
| 160 | `forge/trigger.js` | Question to the reporter posted as internal | `{ internal: false }` → `{ internal: true }` | a request missing details asks the reporter once, in public, and reads every reply together | killed (1 failing; test added after this survived the first run) |
| 161 | `forge/trigger.js` | Note says assigned when no account is linked | `const assignedInJira = Boolean(accountId) && jira.assignee === 'ok';` → `const assignedInJira = jira.assignee === 'ok';` | a request with the panel filled in is triaged once and written back to Jira | killed (1 failing; test added after this survived the first run) |
| 162 | `forge/trigger.js` | One failed Jira step stops the rest | `await Promise.allSettled(steps.map(` → `await Promise.all(steps.map(` | a request with the panel filled in is triaged once and written back to Jira; a linked team member is assigned in Jira, and a priority off the request screen is still set (+15 more) | killed (17 failing; test added after this survived the first run) |
| 163 | `forge/trigger.js` | Priority set by the P-name | `setPriority(key, JIRA_PRIORITY[report.priority])` → `setPriority(key, report.priority)` | a request with the panel filled in is triaged once and written back to Jira; a linked team member is assigned in Jira, and a priority off the request screen is still set (+1 more) | killed (3 failing; test added after this survived the first run) |
| 164 | `forge/trigger.js` | Any status change closes the report | `if (issue.fields.status?.statusCategory?.key !== 'done') return;` → (deleted) | a status change that is not to done leaves the report open | killed (1 failing; test added after this survived the first run) |
| 165 | `forge/trigger.js` | Cancelled request books stock | `if (closedWithoutWork(issue.fields)) {` → `if (false) {` | a request declined in Jira closes the report without booking stock | killed (1 failing; test added after this survived the first run) |
| 166 | `forge/trigger.js` | Gap closed in Jira takes the default decision | `const decision = current.type === 'gap' ? 'restock' : undefined;` → `const decision = undefined;` | a gap closed in Jira counts as restocked, even when the app suggested waiting for the delivery | killed (1 failing; test added after this survived the first run) |
| 167 | `forge/trigger.js` | Ledger entry not saved on a Jira close | `if (out.ledgerEntry) await saveLedgerEntry(out.ledgerEntry); ⏎ await saveReport({ ...out.report, closedIn` → `await saveReport({ ...out.report, closedIn` | closing a request in Jira books the stock once, and the entry survives a demo reload | killed (1 failing; test added after this survived the first run) |
| 168 | `forge/trigger.js` | Jira close takes a different lock from the app | `withLock(`r:${key.toUpperCase()}`` → `withLock(`u:${key.toUpperCase()}`` | the app and a Jira close take the same lock per report, whatever case the ref is typed in | killed (1 failing; test added after this survived the first run) |
| 169 | `forge/trigger.js` | Deleting a done request reopens its record | `if (!stored \|\| stored.status === 'done') return; ⏎ await saveReport({ ...stored, status: 'done', resolvedAt: new Date().toISOString(), resolution: 'deleted'` → `if (!stored) return; ⏎ await saveReport({ ...stored, status: 'done', resolvedAt: new Date().toISOString(), resolution: 'deleted'` | deleting a request takes an open report off the floor; a closed one stays as it was | killed (1 failing; test added after this survived the first run) |
| 170 | `forge/trigger.js` | "Declined" books stock | `cancel\|declined\|` → `cancel\|` | a request closed as cancelled, declined, won't do or duplicate books nothing | killed (1 failing) |
| 171 | `forge/decide.js` | One of the two permissions is enough | `if (!perms.ADD_COMMENTS \|\| !perms.TRANSITION_ISSUES)` → `if (!perms.ADD_COMMENTS && !perms.TRANSITION_ISSUES)` | acting on a Jira request needs both comment and move permission there | killed (1 failing; test added after this survived the first run) |
| 172 | `forge/decide.js` | 404 from the permission check lets the user through | `e.status === 403 \|\| e.status === 404` → `e.status === 403` | acting on a Jira request needs both comment and move permission there | killed (1 failing; test added after this survived the first run) |
| 173 | `forge/decide.js` | Permission check that cannot run blocks | `console.warn(`Permission check for ${issueKey} skipped: ${e.message}`); ⏎ return;` → `throw e;` | acting on a Jira request needs both comment and move permission there | killed (1 failing; test added after this survived the first run) |
| 174 | `forge/decide.js` | No permission check | `if (peek?.issueKey) await assertCanWork(peek.issueKey);` → (deleted) | acting on a Jira request needs both comment and move permission there; a permission Jira lists as not held counts as not held | killed (2 failing; test added after this survived the first run) |
| 175 | `forge/decide.js` | Permission check not awaited | `if (peek?.issueKey) await assertCanWork(peek.issueKey);` → `if (peek?.issueKey) assertCanWork(peek.issueKey);` | acting on a Jira request needs both comment and move permission there; a permission Jira lists as not held counts as not held | killed (2 failing; test added after this survived the first run) |
| 176 | `forge/decide.js` | Report lock name keeps the case | `withLock(`r:${String(ref).trim().toUpperCase()}`` → `withLock(`r:${String(ref).trim()}`` | the app and a Jira close take the same lock per report, whatever case the ref is typed in | killed (1 failing; test added after this survived the first run) |
| 177 | `forge/decide.js` | Ledger entry not saved | `if (o.ledgerEntry) await saveLedgerEntry(o.ledgerEntry);` → (deleted) | a write-off decided in the app lands in the ledger | killed (1 failing; test added after this survived the first run) |
| 178 | `forge/decide.js` | Parked gap closes the Jira request | `close: out.report.status === 'done',` → `close: true,` | parking a Jira gap notes it but leaves the request open; restocking closes it | killed (1 failing; test added after this survived the first run) |
| 179 | `forge/decide.js` | Batch lock per batch | `withLock('batches', async () => {` → `withLock(`b:${batchId}`, async () => {` | batch decisions take one shared lock and write the stock back | killed (1 failing; test added after this survived the first run) |
| 180 | `forge/decide.js` | Batches not saved | `await saveBatches(out.batches);` → (deleted) | batch decisions take one shared lock and write the stock back | killed (1 failing; test added after this survived the first run) |
| 181 | `forge/decide.js` | Jira failure after booking fails the decision | `sync.error = e.message;` → `throw e;` | the reply says whether Jira was updated; a Jira failure after the decision is booked comes back as a note, not an error | killed (2 failing; test added after this survived the first run) |
| 182 | `forge/storage.js` | Lock not exclusive | `{ keyPolicy: 'FAIL_IF_EXISTS', ttl:` → `{ ttl:` | a request missing details asks the reporter once, in public, and reads every reply together; the app and a Jira close take the same lock per report, whatever case the ref is typed in (+2 more) | killed (4 failing; test added after this survived the first run) |
| 183 | `forge/storage.js` | Lock lives an hour | `ttl: { value: 60, unit: 'SECONDS' }` → `ttl: { value: 60, unit: 'MINUTES' }` | a lock is held while the work runs, expires on its own, and is let go after, also on failure | killed (1 failing; test added after this survived the first run) |
| 184 | `forge/storage.js` | Lock not released | `await kvs.delete(key).catch(() => {});` → (deleted) | the second created event for PF-1 waits for the lock forever (flows) | killed (the run never finishes; test added after this survived the first run) |
| 185 | `forge/storage.js` | Lock released before the work finishes | `return await fn();` → `return fn();` | a lock is held while the work runs, expires on its own, and is let go after, also on failure | killed (1 failing; test added after this survived the first run) |
| 186 | `forge/storage.js` | Lock wait never gives up | `if (Date.now() > until) throw` → `if (false) throw` | a held lock makes the next caller wait, then give up with a message | killed (the test hits its time limit; test added after this survived the first run) |
| 187 | `forge/storage.js` | Only the first page of a prefix read | `} while (cursor);` → `} while (false);` | more than one page of live reports is read | killed (1 failing; test added after this survived the first run) |
| 188 | `forge/storage.js` | Reload deletes Jira reports too | `.filter((e) => !e.value?.issueKey)` → `.filter((e) => true)` | closing a request in Jira books the stock once, and the entry survives a demo reload; a reload keeps Jira reports and their ledger entries, replaces the demo, and drops links into the old demo | killed (2 failing; test added after this survived the first run) |
| 189 | `forge/storage.js` | Kept Jira reports keep stale demo links | `kept.map((r) => unlinkDemo(r, keptIds)).filter(Boolean)` → `[]` | a reload keeps Jira reports and their ledger entries, replaces the demo, and drops links into the old demo | killed (1 failing; test added after this survived the first run) |
| 190 | `forge/storage.js` | Old history chunks never deleted | `if (old && old.gen !== gen) {` → `if (false) {` | a store built from an older seed version is rebuilt on first read, and its history cleared away; a reload keeps Jira reports and their ledger entries, replaces the demo, and drops links into the old demo | killed (2 failing; test added after this survived the first run) |
| 191 | `forge/storage.js` | Old store version kept | `if (!meta \|\| meta.version !== VERSION) {` → `if (!meta) {` | a store built from an older seed version is rebuilt on first read, and its history cleared away | killed (1 failing; test added after this survived the first run) |
| 192 | `forge/storage.js` | Torn read not retried | `if (chunks.some((c) => typeof c !== 'string')) continue;` → (deleted) | a history read torn by a reload is retried, and one that stays torn is reported plainly | killed (1 failing; test added after this survived the first run) |
| 193 | `forge/storage.js` | unlinkDemo keeps a stale duplicate link | `if (dup) delete next.duplicateOf;` → (deleted) | after a reload, kept Jira reports drop links to demo reports that are gone | killed (1 failing) |
| 194 | `forge/storage.js` | No config reads as undefined | `return (await kvs.get(CONFIG)) ?? {};` → `return await kvs.get(CONFIG);` | requests in other projects, or before any project is set up, are left alone; only an admin of a project can connect it; its portal is found on a later page (+1 more) | killed (3 failing; test added after this survived the first run) |
| 195 | `forge/storage.js` | setConfig replaces instead of merging | `const next = { ...(await getConfig()), ...patch };` → `const next = { ...patch };` | linking moves an account to one team member; an unknown member is refused; settings patches merge, and no settings read as empty | killed (2 failing; test added after this survived the first run) |
| 196 | `forge/resolvers.js` | Notes stripped for those who can browse | `if (config.projectId && !(await canBrowse(config.projectId)))` → `if (config.projectId && (await canBrowse(config.projectId)))` | what people wrote on requests only goes to those who can browse the project | killed (1 failing; test added after this survived the first run) |
| 197 | `forge/resolvers.js` | Browse check fails open | `console.warn(`Browse check skipped: ${e.message}`); ⏎ return false;` → `console.warn(`Browse check skipped: ${e.message}`); ⏎ return true;` | what people wrote on requests only goes to those who can browse the project | killed (1 failing; test added after this survived the first run) |
| 198 | `forge/resolvers.js` | Non-admin can connect a project | `if (!perms.ADMINISTER_PROJECTS) return { error: 'Only an admin of that project can connect it' };` → (deleted) | only an admin of a project can connect it; its portal is found on a later page | killed (1 failing; test added after this survived the first run) |
| 199 | `forge/resolvers.js` | Desk id saved after the project changed | `if (serviceDeskId && now.projectId === config.projectId)` → `if (serviceDeskId)` | a desk found for a project that was switched meanwhile is not saved | killed (1 failing; test added after this survived the first run) |
| 200 | `forge/resolvers.js` | Hidden panel still gets the catalog | `return show ? { show, ...(await loadCatalog()) } : { show };` → `return { show, ...(await loadCatalog()) };` | the portal finds its desk once and shows the panel only there | killed (1 failing; test added after this survived the first run) |
| 201 | `forge/resolvers.js` | linkMe accepts an unknown staff id | `if (!state.staff.some((s) => s.id === staffId)) return { error: 'Unknown team member' };` → (deleted) | linking moves an account to one team member; an unknown member is refused | killed (1 failing; test added after this survived the first run) |
| 202 | `forge/resolvers.js` | One account linked to two staff | `for (const [sid, acc] of Object.entries(map)) if (acc === ctx.accountId) delete map[sid];` → (deleted) | linking moves an account to one team member; an unknown member is refused | killed (1 failing; test added after this survived the first run) |
| 203 | `forge/jira.js` | Listed permission counts as granted | `Boolean(out?.permissions?.[p]?.havePermission)` → `Boolean(out?.permissions?.[p])` | acting on a Jira request needs both comment and move permission there; a permission Jira lists as not held counts as not held (+2 more) | killed (4 failing; test added after this survived the first run) |
| 204 | `forge/jira.js` | Permissions checked as the app | `const out = await call('Check permissions', path, { as: 'user' });` → `const out = await call('Check permissions', path);` | acting on a Jira request needs both comment and move permission there; a permission Jira lists as not held counts as not held (+2 more) | killed (4 failing; test added after this survived the first run) |
| 205 | `forge/jira.js` | Issue permission checked on the project path | `const path = issueKey ⏎` → `const path = !issueKey ⏎` | acting on a Jira request needs both comment and move permission there; what people wrote on requests only goes to those who can browse the project (+1 more) | killed (3 failing; test added after this survived the first run) |
| 206 | `forge/jira.js` | Service projects: first page only | `if (out?.isLast !== false \|\| values.length === 0) break;` → `break;` | every service project is listed, across pages | killed (1 failing; test added after this survived the first run) |
| 207 | `forge/jira.js` | Service projects: page start not moved | `startAt += values.length;` → (deleted) | every service project is listed, across pages | killed (1 failing; test added after this survived the first run) |
| 208 | `forge/jira.js` | Service desks: first page only | `if (out?.isLastPage !== false \|\| values.length === 0) break;` → `break;` | only an admin of a project can connect it; its portal is found on a later page | killed (1 failing; test added after this survived the first run) |
| 209 | `forge/jira.js` | Service desks: page start not moved | `start += values.length;` → (deleted) | only an admin of a project can connect it; its portal is found on a later page | killed (1 failing; test added after this survived the first run) |
| 210 | `forge/jira.js` | Priority not retried past the screen | `if (!(e instanceof JiraError) \|\| e.status !== 400) throw e; ⏎ await call('Set priority'` → `throw e; ⏎ await call('Set priority'` | a linked team member is assigned in Jira, and a priority off the request screen is still set | killed (1 failing; test added after this survived the first run) |
| 211 | `forge/jira.js` | Panel marker alone not enough | `if (v.pd === 1 \|\| (typeof v.type` → `if ((typeof v.type` | the panel marker alone is enough to read the panel, even with no zone picked | killed (1 failing; test added after this survived the first run) |
| 212 | `forge/jira.js` | HTTP errors ignored | `if (!res.ok) throw new JiraError(what, res.status, textBody);` → (deleted) | the reply says whether Jira was updated; a linked team member is assigned in Jira, and a priority off the request screen is still set (+3 more) | killed (5 failing; test added after this survived the first run) |
| 213 | `forge/jira.js` | Missing property throws | `if (e instanceof JiraError && e.status === 404) return undefined;` → (deleted) | a request missing details asks the reporter once, in public, and reads every reply together; a comment on a request the app never asked about does not triage it | killed (2 failing; test added after this survived the first run) |
| 214 | `forge/jira.js` | First transition taken, done or not | `(out?.transitions ?? []).find((x) => x.to?.statusCategory?.key === 'done')` → `(out?.transitions ?? [])[0]` | the reply says whether Jira was updated; parking a Jira gap notes it but leaves the request open; restocking closes it | killed (2 failing; test added after this survived the first run) |

Survivors from rows 64-214:

- 90: a tie between two product words of the same length goes to the first
  product in the catalog. The only tie in the demo catalog is a bare
  "spinach" (English Spinach or Baby Spinach bags); either reading is a
  guess, so no test pins it.
- 141: a markdown row's own recommendation is always one of the options the
  disposition rules allow for it. Checked over a week of hourly markdown
  lists from the demo store: never outside, so the `unshift` never runs. It
  stays as a guard.

What the first run showed:

- The existing "panel wins" test never reached the merge: its clashing panel
  was complete, so `reportFromRequest` returned before merging (87 and 89
  survived). The new test uses a half-filled panel.
- Nothing checked the order of `liveReports`, waiting gaps, the soon/overdue
  edges, the ambiguous-zone fallback or the last-week range in `views.js`
  (118-125, 129-134 survived); the handover test reads the domain's own
  ordering, not this one.
- The surrogate-pair test only used a 5-byte cap, where every piece is a
  single character, so treating a low surrogate as a half pair (94)
  survived; a 300 KiB `CHUNK_BYTES`, over the 240 KiB KVS cap, also passed
  (97), because the old test measured pieces against `CHUNK_BYTES` itself.

Bug found (left unfixed, test marked `todo`):

- `src/forge/actions.js:65` sends any ref starting `B-` or `b-` to the batch
  path, but `decideBatch` (`src/forge/ops.js:131`, and again at line 141)
  compares batch ids exactly. `recordDecisionAction({ ref:
  'b-2026-11-30-bok-choy' })` returns `{ error: "Batch b-2026-11-30-bok-choy
  is not on today's markdown list" }`; it should record the decision for
  `B-2026-11-30-bok-choy`, the way report refs are found whatever their
  case. Fix: in `decideBatch`, find the item with
  `i.batchId.toUpperCase() === String(batchId).trim().toUpperCase()` and use
  `item.batchId` from then on (the batch map at line 141 and the messages).
  Test: `forge-actions.test.js`, "a batch id typed in another case is still
  found".

Worth knowing, not a bug: a request the triage flags as a possible
duplicate, closed in Jira as Done while its original is still open, is
recorded as a duplicate and books no write-off (`onUpdated` takes the first
decision, and for a suspected duplicate that is "Close as duplicate"). The
new flow tests use products the demo's open samples do not, so they are not
flagged.

Tests added:

- `forge-parse.test.js`: facings stored as text; a hazard sits where the
  reporter says; damaged stock filed under the product's zone; spilt and
  broken glass; the plain questions at their edges; a half-filled panel wins
  field by field and a clashing type drops the text's details; "apples"
  alone picks no product.
- `forge-chunks.test.js`: caps too small to hold text are refused; no piece
  starts or ends inside a surrogate pair at any cap; a lone emoji under a
  tiny cap; every stored piece fits the real 240 KiB cap.
- `forge-views.test.js`: soon and overdue edges; due-first order within a
  priority; a parked gap stays on the floor as waiting; a shared zone word
  asks back; last day on shelf; last week Monday to Sunday night and lost
  sales by reason; the connected project.
- `forge-ops.test.js`: the lead is recorded when team members are listed
  first; refs with spaces, done reports; out-until-delivery first for an
  empty gap; the decision and the Jira key on the ledger entry.
- `forge-adf.test.js`: a dump note claims no recovery; 2 h, hazard and
  duplicate lines of the triage note; the Jira priority names; headings.
- `forge-flows.test.js` (new, fakes): triage written back once; a linked
  member assigned and a priority off the screen still set; one failed Jira
  step does not stop the rest; asking once, in public, and reading every
  reply; comments on requests never asked about; other projects and no set-up;
  a panel written late; the panel marker alone; closing in Jira books once
  and survives a reload; non-done status changes; declined requests; gaps
  closed in Jira; deleted requests; both permissions needed, a clear no
  stops it, a check that cannot run does not; parking leaves the request
  open; write-offs reach the ledger; a Jira failure after booking; shared
  lock names for reports and batches.
- `forge-storage.test.js` (new, fakes): a held lock times out with a
  message; the lock is held during the work, has a short ttl and is let go
  after; an old seed version is rebuilt; a reload keeps Jira reports and
  ledger entries and drops links into the old demo; more than one page of
  live reports; a torn history read; settings merge.
- `forge-resolvers.test.js` (new, fakes): notes only for those who can
  browse; only project admins connect a project, desk found on page two;
  projects listed across pages; the panel shows only on its portal; a desk
  for a switched project is not saved; linking accounts.
- `forge-actions.test.js` (new, fakes): the period words; a decision in
  everyday words, by the linked person; out of stock, mopped, binned; a
  batch through the same action; errors as `{ error }`; the Jira line of the
  reply; plus the `todo` bug test above.

Not covered:

- The fakes imitate Forge; they are not Forge. Lock expiry by ttl (the fake
  records the ttl but never expires a key), two real invocations racing for
  a lock, the exact event payloads Jira sends (`fields.project`,
  `atlassianId`), how the real `route` encodes values, and where Rovo puts
  action inputs are all as the code assumes them, not checked against the
  platform.
- Not mutated this round: `createProject` and its template fallback,
  `priorityIdByName`'s fallback to the old priority list, `loadDemo`,
  `loadCatalog`, `lifecycle.js`, `layout.js`, `intake.js`, `samples.js` and
  the front ends under `static/` (still no unit tests).

## Round 3 (Jira visibility)

12/9. Rows 215-244 change the code that makes triage show in Jira itself:
labels on the request (`triageLabels`, `addLabels`), the "Read from your
text" line of the internal note (`readFromText`), the short public reply to
the reporter (`triageReply`, `followUp`) and the duplicate link
(`linkDuplicate`). Same method as round 2: one change at a time, the
`forge-*` tests run with it in place, the file restored. 29 of 30 were
killed on the first run; 233 survived and got a test, and a second run
confirmed the kill. The whole suite is now 347 tests.

| # | File | Mutation | Change | Killed by | Result |
|---|------|----------|--------|-----------|--------|
| 215 | `forge/adf.js` | Read-from-text line on every note | `String(report.parsedFrom ?? '').startsWith('text')` → `true` | a report read from the text says what was understood, in one line; a request with the panel filled in is triaged once and written back to Jira | killed (2 failing) |
| 216 | `forge/adf.js` | Read-from-text line never shown | `String(report.parsedFrom ?? '').startsWith('text')` → `false` | a report read from the text says what was understood, in one line (+2 more) | killed (3 failing) |
| 217 | `forge/adf.js` | Items sold each shown as a bare number | `product?.unit === 'each' \|\| !product ?` → `!product ?` | a report read from the text says what was understood, in one line | killed (1 failing) |
| 218 | `forge/adf.js` | Facings never plural | `` facing${report.facingsEmpty === 1 ? '' : 's'}` `` → `` facing` `` | a report read from the text says what was understood, in one line | killed (1 failing) |
| 219 | `forge/adf.js` | Price tag problem not named | `` `price tag, ${TAG_WORDS[report.issue] ?? 'wrong'}` `` → `'price tag'` | a report read from the text says what was understood, in one line | killed (1 failing) |
| 220 | `forge/adf.js` | Unknown hazard kind printed | `HAZARD_WORDS[report.kind] ? … : 'hazard'` → `` `hazard, ${HAZARD_WORDS[report.kind]}` `` | a report read from the text says what was understood, in one line | killed (1 failing) |
| 221 | `forge/adf.js` | Due today read as another day | `if (days <= 0) return time;` → `if (days < 0) return time;` | the reply names who has it and by when, or when the next shift starts (+3 more) | killed (4 failing) |
| 222 | `forge/adf.js` | Tomorrow not said | `if (days === 1)` → `if (days === 2)` | the reply names who has it and by when, or when the next shift starts | killed (1 failing) |
| 223 | `forge/adf.js` | Hazard reply like any other | `const hazard = report.type === 'hazard';` → `const hazard = false;` | the reply names who has it and by when, …; a request read from its text says what was understood, … | killed (2 failing) |
| 224 | `forge/adf.js` | Reply uses the full name | `member.name.split(' ')[0]` → `member.name` | the reply names who has it and by when, … (+2 more) | killed (3 failing) |
| 225 | `forge/adf.js` | No-roster guard removed | `if (!next) return null;` → (deleted) | the reply names who has it and by when, …; with nobody on shift the reply says when the next shift starts; with no roster at all there is no reply | killed (2 failing) |
| 226 | `forge/trigger.js` | Zone label keeps the z- prefix | `.replace(/^z-/, '')` → (deleted) | a triaged request is labelled with its type, zone and product; labels name the type, zone and product, … | killed (2 failing) |
| 227 | `forge/trigger.js` | Label length not capped | `.slice(0, 40)` → (deleted) | labels name the type, zone and product, short and in the characters Jira takes | killed (1 failing) |
| 228 | `forge/trigger.js` | Empty slug kept as `pf-` | `.filter((l) => l && !l.endsWith('-'))` → `.filter((l) => l)` | labels name the type, zone and product, short and in the characters Jira takes | killed (1 failing) |
| 229 | `forge/trigger.js` | No labels | `['labels', () => addLabels(key, triageLabels(report))],` → (deleted) | a triaged request is labelled with its type, zone and product (+2 more) | killed (3 failing) |
| 230 | `forge/trigger.js` | Catalog not passed to the note | `products: state.products, zones: state.zones,` → (deleted) | a request missing details asks the reporter once, …; a request read from its text says what was understood, … | killed (2 failing) |
| 231 | `forge/trigger.js` | No link or reply | `Object.assign(jira, await followUp(key, report, state));` → (deleted) | 10 flow tests | killed (10 failing) |
| 232 | `forge/trigger.js` | Rerun guard on the report removed | `if (report.followUpAt) {` → `if (false) {` | a run that starts again after a timeout sends no second reply and no second link | killed (1 failing) |
| 233 | `forge/trigger.js` | Mark ignores an earlier mark | `if (!current \|\| current.followUpAt) return false;` → `if (!current) return false;` | a run that finds the report already marked by another run sends no reply | killed (1 failing; test added after this survived the first run) |
| 234 | `forge/trigger.js` | Unmarked report still gets link and reply | `out.reply = 'skipped'; ⏎ return out;` → `out.reply = 'skipped';` | if the report cannot be marked first, no link or reply goes out at all | killed (1 failing) |
| 235 | `forge/trigger.js` | Demo originals linked | `original?.issueKey ?? null` → `original?.id ?? null` | a duplicate of a demo report, which has no Jira request, gets no link | killed (1 failing) |
| 236 | `forge/trigger.js` | Link call dropped | `await linkDuplicate(key, linkTo);` → (deleted) | a duplicate of another Jira request is linked as its duplicate (+2 more) | killed (3 failing) |
| 237 | `forge/trigger.js` | Reply posted as internal | `addComment(key, reply, { internal: false })` → `addComment(key, reply)` | 8 flow tests | killed (8 failing) |
| 238 | `forge/trigger.js` | Empty reply posted | `if (!reply) {` → `if (false) {` | with nobody on shift the reply says when the next shift starts; with no roster at all there is no reply | killed (1 failing) |
| 239 | `forge/jira.js` | Link the wrong way round | `inwardIssue: { key }, outwardIssue: { key: originalKey }` → keys swapped | a duplicate of another Jira request is linked as its duplicate | killed (1 failing) |
| 240 | `forge/jira.js` | Link type found only by its words | `String(t.name).toLowerCase() === 'duplicate' \|\|` → (deleted) | a duplicate of another Jira request is linked as its duplicate | killed (1 failing) |
| 241 | `forge/jira.js` | Link type found only by its name | `\|\| /duplicat/i.test(String(t.outward ?? ''))` → (deleted) | a duplicate of another Jira request is linked as its duplicate | killed (1 failing) |
| 242 | `forge/jira.js` | Missing link type not reported | `if (!found) throw new JiraError(…)` → (deleted) | a link Jira refuses is tried once, and the reply still goes out | killed (1 failing) |
| 243 | `forge/jira.js` | Labels not added | `labels.map((add) => ({ add }))` → `labels.map((add) => ({ set: add }))` | a triaged request is labelled with its type, zone and product | killed (1 failing) |
| 244 | `forge/jira.js` | Labels notify watchers | `` route`/rest/api/3/issue/${key}?notifyUsers=false` `` → without `notifyUsers=false` (in `addLabels`) | a triaged request is labelled with its type, zone and product | killed (1 failing) |

What the fakes cannot show:

- How the real project answers a label edit. Atlassian dropped the screen
  check for API edits in October 2025 and `overrideScreenSecurity` has had
  no effect since January 2026 (developer community announcement,
  "Deprecation of override screen security"), so `addLabels` sends one plain
  edit. A field missing from the issue type's fields can still be refused;
  the fake answers that case with the 400 Jira used to send for a field off
  the screen. Not checked on the live site.
- Which way round Jira stores a link made through `POST /issueLink`. The
  code and the fake both take the request's `inwardIssue` as the issue that
  "duplicates" the other: the docs call it the "from" issue for the link's
  comment, and JRACLOUD-98338 says that comment lands on the inwardIssue.
  Not checked on the live site.

## Round 4 (after the live Rovo run)

12/9. Rows 245-293 change the fixes made after the live Rovo run on
one-atlas-gvub (`.notes/rovo-run-1209.md`): reading empty shelves, zone
words and quantities from text (`parse.js`), the read-only check action,
the zone list and notes, the assignee line and the guard on suspected
repeats (`actions.js`), durations, zone codes and damage per product
(`views.js`), the set-up note (`requesttype.js`) and the demo samples that
keep clear of the README's examples (`samples.js`). Same method as rounds 2
and 3, `forge-*` tests only. 47 of 49 were killed on the first run. 258 got
a test and was killed on the second run; 261 was an extra call that could
never change anything (the panel already sets the hazard kind), so the call
was removed rather than tested. The whole suite is 361 tests.

| # | File | Mutation | Change | Killed by | Result |
|---|------|----------|--------|-----------|--------|
| 245 | `forge/parse.js` | "No more", "nothing left", "all gone" not a gap | three words dropped from the gap words | plain ways of saying a shelf is empty are read as a gap (+5 more) | killed (6 failing) |
| 246 | `forge/parse.js` | Out of date read as an empty shelf | `out of (?!date\b)` → `out of ` | plain ways of saying a shelf is empty are read as a gap | killed (1 failing) |
| 247 | `forge/parse.js` | "Out of avocados" not a gap | the `out of` pattern deleted | plain ways of saying a shelf is empty are read as a gap | killed (1 failing) |
| 248 | `forge/parse.js` | Plain "salad" names no zone | `salads?` dropped from the herbs words | zone words people use: salad cooler, … (+3 more) | killed (4 failing) |
| 249 | `forge/parse.js` | Bagged salads read as herbs | `bagged salads?` dropped | zone words people use: salad cooler, … | killed (1 failing) |
| 250 | `forge/parse.js` | Salad veg read as herbs | `salad veg(etables)?` dropped | zone words people use: salad cooler, … | killed (1 failing) |
| 251 | `forge/parse.js` | Product's own zone noted as another | `id !== product.zoneId &&` deleted | a zone named apart from the product's own is noted, … | killed (1 failing) |
| 252 | `forge/parse.js` | Product name counted as a zone named | text with the product's words taken out → whole text | a zone named apart from the product's own is noted, … | killed (1 failing) |
| 253 | `forge/parse.js` | "8 hands" taken as 8 kg | kg fit test → `true` | a quantity in a unit the product is not sold in is asked again, not guessed | killed (1 failing) |
| 254 | `forge/parse.js` | Bare number refused for kg | `!word \|\| KG_WORDS.test(word)` → `KG_WORDS.test(word)` | a quantity in a unit … | killed (1 failing) |
| 255 | `forge/parse.js` | "2 kg" of punnets taken as 2 punnets | count fit test → `true` | a quantity in a unit … | killed (1 failing) |
| 256 | `forge/parse.js` | Bay number read as a quantity | bay and aisle numbers no longer taken out | a quantity in a unit … | killed (1 failing) |
| 257 | `forge/parse.js` | A number with a unit no longer preferred | `if (KG_WORDS.test(word) \|\| COUNT_WORDS.test(word)) return { qty: n };` → (deleted) | a quantity in a unit … | killed (1 failing) |
| 258 | `forge/parse.js` | Other-type text fills the panel's quantity | `(!fromText.report.type \|\| fromText.report.type === 'damaged')` → `true` | a quantity in a unit … | killed (1 failing; test added after this survived the first run) |
| 259 | `forge/parse.js` | Panel damage asks a plain quantity | `said ??= q.said;` → (deleted) | a quantity in a unit … | killed (1 failing) |
| 260 | `forge/parse.js` | Panel hazard of unknown kind asks its kind | `hazardKind(report);` → (deleted) | a hazard asks only which zone | killed (1 failing) |
| 261 | `forge/parse.js` | Merged hazard of unknown kind asks its kind | `hazardKind(merged);` → (deleted) | — | **survived** (equivalent; the call was removed) |
| 262 | `forge/parse.js` | Exactly the cap refused | `report.qty > maxReportQty(unit)` → `>=` | a quantity too big for one report is asked again, not triaged | killed (1 failing) |
| 263 | `forge/parse.js` | Zone asked as "where on the floor" | `'which zone'` → `'where on the floor'` | checking a report raises nothing, … (+4 more) | killed (5 failing) |
| 264 | `forge/actions.js` | Incomplete report checked as complete | `complete: read.missing.length === 0` → `true` | checking a report raises nothing, … | killed (1 failing) |
| 265 | `forge/actions.js` | Zones listed when the zone is known | `missing.includes('which zone') ?` → `true ?` | checking a report raises nothing, … | killed (1 failing) |
| 266 | `forge/actions.js` | Zones not listed when missing | `missing.includes('which zone') ?` → `false ?` | checking a report raises nothing, …; raising a report with no zone lists the zones, … | killed (2 failing) |
| 267 | `forge/actions.js` | Zone note dropped from the check | `...(note ? { note } : {})` → (deleted) | checking a report raises nothing, …; raising a report with no zone lists the zones, … | killed (2 failing) |
| 268 | `forge/actions.js` | Zone note dropped from the raised report | `...(read.reply.note ? …)` → (deleted) | raising a report with no zone lists the zones, … | killed (1 failing) |
| 269 | `forge/actions.js` | Unlinked assignee not explained | `if (assignee && !linked)` → `if (false)` | the reply says when the roster names someone Jira cannot show as the assignee | killed (1 failing) |
| 270 | `forge/actions.js` | Refused assignment not explained | `else if (assignee && r.jira?.assignee !== 'ok')` → `else if (false)` | the reply says when the roster names someone … | killed (1 failing) |
| 271 | `forge/actions.js` | Stock booked on a suspected repeat | `if (target?.type === 'damaged' && heldBack(state, target))` → `if (false)` | stock is not booked on a suspected repeat unless the person says it is separate | killed (1 failing) |
| 272 | `forge/actions.js` | "Separate stock" ignored | `&& !yes(input(payload, 'separate'))` → (deleted) | stock is not booked on a suspected repeat … | killed (1 failing) |
| 273 | `forge/actions.js` | Closing as a duplicate asks first | `chosen !== 'duplicate' &&` → (deleted) | stock is not booked on a suspected repeat … | killed (1 failing) |
| 274 | `forge/actions.js` | No decision asks first | `chosen &&` → (deleted) | stock is not booked on a suspected repeat … | killed (1 failing) |
| 275 | `forge/actions.js` | Hazard repeat asks first | `target?.type === 'damaged' &&` → (deleted) | stock is not booked on a suspected repeat … | killed (1 failing) |
| 276 | `forge/views.js` | An hour shown as 60 min | `m < 60` → `m <= 60` | long waits read in hours and days, not thousands of minutes | killed (1 failing) |
| 277 | `forge/views.js` | A day shown in hours | `m < 24 * 60` → `m <= 24 * 60` | long waits read in hours and days, … | killed (1 failing) |
| 278 | `forge/views.js` | "1 h 0 min" | minutes always shown | long waits read in hours and days, … | killed (1 failing) |
| 279 | `forge/views.js` | "1 days" | day always plural | long waits read in hours and days, … | killed (1 failing) |
| 280 | `forge/views.js` | "2 days 0 h" | hours always shown | long waits read in hours and days, … | killed (1 failing) |
| 281 | `forge/views.js` | Floor page gets no overdue text | `lateText` dropped from `dueState` | long waits read in hours and days, … | killed (1 failing) |
| 282 | `forge/views.js` | Zone status overdue in minutes | `overdue by ${due.lateText}` → `overdue by ${due.late} min` | long waits read in hours and days, … | killed (1 failing) |
| 283 | `forge/views.js` | Handover overdue in minutes | `durationText(i.minutesOverdue)` → `${i.minutesOverdue} min` | long waits read in hours and days, … | killed (1 failing) |
| 284 | `forge/views.js` | Zone list carries map codes | zone names → `{ id, name, code }` | zone status shows items with their next step; an unknown zone asks back | killed (1 failing) |
| 285 | `forge/views.js` | Zone status carries the map code | `code: zoneGeometry(z).code` added back | zone status shows items …; an unknown zone asks back | killed (1 failing) |
| 286 | `forge/views.js` | Repeat kept apart after its original closed | `heldBack(state, r)` → `r.duplicateOf` | damage per product counts each report once and lists suspected repeats apart | killed (1 failing) |
| 287 | `forge/views.js` | Per-product quantity not summed | `entry.qty += r.qty ?? 0;` → (deleted) | damage per product counts each report once … | killed (1 failing) |
| 288 | `forge/views.js` | Longest overdue not given | `longestOverdue` → `'0 min'` | long waits read in hours and days, … | killed (1 failing) |
| 289 | `forge/requesttype.js` | Any hidden type said to be under Unassigned | `isOurs(t) ?` → `true ?` | a hidden type the app did not add is only asked onto a portal group | killed (1 failing) |
| 290 | `forge/requesttype.js` | The app's own type gets the one-step note | `isOurs(t) ?` → `false ?` | connecting a project adds a request type that needs only a summary, … | killed (1 failing) |
| 291 | `forge/samples.js` | History not kept clear of the examples | `...EXAMPLE_FIELDS` dropped from `SAMPLE_FIELDS` | no README example is a repeat of a demo report, whenever the demo is loaded | killed (1 failing) |
| 292 | `forge/samples.js` | Strawberry sample again | blueberry sample → strawberry | no README example is a repeat of a demo report, … (+14 more) | killed (15 failing) |
| 293 | `forge/samples.js` | Avocado sample again | mango gap sample → avocado in Tomatoes & Avocados | no README example is a repeat of a demo report, … (+3 more) | killed (4 failing) |

Not covered by a test: the floor page itself (`static/floor/src/main.js`)
now shows `lateText` and `longestOverdue` and links an unassigned request
type to `/settings/request-types/unassigned`. The page has no unit tests;
the link was opened by hand on one-atlas-gvub and lands on the Unassigned
request types list.

## Round 5 (reading typed reports)

12/16. Rows 294-317 change the third round of fixes to how a typed report
is read (`parse.js`): amounts said as words, a name inside a longer name,
one typo in a long name, which product a wrong tag belongs to, "gone off the
table", cosmetic and markdown words, and which hazards count as a broken
crate or a spill. Same method as rounds 2-4, `forge-parse` tests only. 18 of
24 were killed on the first run. 303, 308, 309, 310, 311 and 316 each got a
test and were killed on the second run. The test for 303 found a real bug:
"peaches" was cut to "peache", so "peachy" was one typo from yellow
peaches; the plural rule now drops "es" after ch, sh, x and ss. Two rules
that no test or scored set needed were removed instead of tested: "pear" as
a nickname for Packham (a store with two kinds of pear would get it wrong),
and a "pallet wrap" exception the hazard-kind change already covers. The
whole suite is 416 tests.

| # | File | Mutation | Change | Killed by | Result |
|---|------|----------|--------|-----------|--------|
| 294 | `forge/parse.js` | Amounts said as words not read | `wordsToDigits(…)` dropped from `readQty` | amounts said as words: "three punnets", "a dozen", "a couple of bunches", "about a kilo" | killed (1 failing) |
| 295 | `forge/parse.js` | Facings said as words not read | `wordsToDigits(t)` → `t` in the facings match | amounts said as words: "three punnets", "a dozen", "a couple of bunches", "about a kilo" | killed (1 failing) |
| 296 | `forge/parse.js` | "This one" read as a count | the guard before "one" dropped | amounts said as words: "three punnets", "a dozen", "a couple of bunches", "about a kilo" | killed (1 failing) |
| 297 | `forge/parse.js` | "A dozen" not read | dozen line deleted | amounts said as words: "three punnets", "a dozen", "a couple of bunches", "about a kilo" | killed (1 failing) |
| 298 | `forge/parse.js` | "A couple of" not read | couple line deleted | amounts said as words: "three punnets", "a dozen", "a couple of bunches", "about a kilo" | killed (1 failing) |
| 299 | `forge/parse.js` | "A kilo", "a punnet" not read | "a" + unit line deleted | amounts said as words: "three punnets", "a dozen", "a couple of bunches", "about a kilo" | killed (1 failing) |
| 300 | `forge/parse.js` | "Twenty five" read as 20 | ones after a tens word ignored | amounts said as words: "three punnets", "a dozen", "a couple of bunches", "about a kilo" | killed (1 failing) |
| 301 | `forge/parse.js` | A name inside a longer one counts too | overlap filter dropped ("english spinach" also names the spinach bag) | "english spinach" names one product, so its tag is not a wrong-product tag | killed (1 failing) |
| 302 | `forge/parse.js` | No typo allowed | `nearlyNamed` fallback deleted | nicknames, the name without its last word, and one typo in a long name | killed (1 failing) |
| 303 | `forge/parse.js` | Typo allowed in short names | `if (term.length < 6) continue;` deleted | nicknames, the name without its last word, and one typo in a long name | killed (1 failing) |
| 304 | `forge/parse.js` | Name without its last word not used | `words.slice(0, 2)` term deleted | nicknames, the name without its last word, and one typo in a long name | killed (1 failing) |
| 305 | `forge/parse.js` | "Is for X" not read as the tag's product | `for` and the optional article dropped from the plain words | the tag is for the product after "is for"; "X tag" alone is weaker | killed (1 failing) |
| 306 | `forge/parse.js` | "X tag" never moves off the shelf | the second filter deleted | a tag for another product is the wrong product, on the shelf it sits on | killed (1 failing) |
| 307 | `forge/parse.js` | "Gone off the table" read as gone bad | `OFF` → `'off'` | amounts said as words: "three punnets", "a dozen", "a couple of bunches", "about a kilo" (+1 more) | killed (2 failing) |
| 308 | `forge/parse.js` | "Really ripe" not damage | removed from `SOON` | gone off the table is sold out; dents, scuffs and "just looks bad" are cosmetic; really ripe is markdown | killed (1 failing) |
| 309 | `forge/parse.js` | "Probably markdown" not damage | removed from `SOON` | gone off the table is sold out; dents, scuffs and "just looks bad" are cosmetic; really ripe is markdown | killed (1 failing) |
| 310 | `forge/parse.js` | Fermented or stinking not grade C | removed from the C words | gone off the table is sold out; dents, scuffs and "just looks bad" are cosmetic; really ripe is markdown | killed (1 failing) |
| 311 | `forge/parse.js` | Dents, scratches, "looks bad" not cosmetic | removed from the last A words | gone off the table is sold out; dents, scuffs and "just looks bad" are cosmetic; really ripe is markdown | killed (1 failing) |
| 312 | `forge/parse.js` | Any crate or pallet is a broken crate | `BROKEN_CRATE.test(t) …` → any crate or pallet word | dropped stock is a spill, a crushed punnet is damage, pallet wrap is not a broken crate | killed (1 failing) |
| 313 | `forge/parse.js` | Crushed stock "everywhere" is a spill | `everywhere` added after squashed/crushed/burst | dropped stock is a spill, a crushed punnet is damage, pallet wrap is not a broken crate | killed (1 failing) |
| 314 | `forge/parse.js` | Dropped stock "all over" not a spill | `all over` dropped | dropped stock is a spill, a crushed punnet is damage, pallet wrap is not a broken crate | killed (1 failing) |
| 315 | `forge/parse.js` | Something hanging down not a hazard | `hanging (down, off, loose)` dropped | dropped stock is a spill, a crushed punnet is damage, pallet wrap is not a broken crate | killed (1 failing) |
| 316 | `forge/parse.js` | "Lebs" not cucumbers | `leb` nickname dropped | nicknames, the name without its last word, and one typo in a long name | killed (1 failing) |
| 317 | `forge/parse.js` | "Sweet spuds" read as potatoes | `sweet spud` nickname dropped | nicknames, the name without its last word, and one typo in a long name | killed (1 failing) |
