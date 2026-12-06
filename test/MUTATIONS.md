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
