/* Deep checks (Auction and Check-In), plain node (no browser): the 6- or 10-speed rule, gears from a lane drive, and the misfire
   cause. Run: node tests/deep-checks-test.js (demo-test.js runs it too). */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const sandbox = { window: {}, console };
vm.createContext(sandbox);
for (const f of ['modes/checkin.js', 'modes/auction.js', 'modes/deep-checks.js']) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sandbox, { filename: f });
const A = sandbox.window.LCC_MODES.auction;
const T = A.checks._test;
let failed = 0;
const ok = (cond, msg) => { console.log((cond ? '  ok   ' : '  FAIL ') + msg); if (!cond) failed++; };

console.log('\nauction checks: 6- or 10-speed rule');
const truck = (year, engine, extra) => ({ decoded: Object.assign({ year: String(year), make: 'FORD', model: 'F-150', engine }, extra || {}), vin: (extra && extra.vin) || '' });
const rule = (rec) => T.transRule(T.engineOf(rec));
const cases = [
  [truck(2016, '5.0L V8'), 6, false, '2016 5.0: 6-speed, no callout'],
  [truck(2017, '3.5L V6', { turbo: 'Yes' }), 10, true, '2017 3.5 EcoBoost: 10-speed, callout'],
  [truck(2017, '3.5L V6', { vin: '1FTEW1E8XHFA00001' }), 6, true, '2017 3.5 plain V6 (VIN 8th digit 8): 6-speed'],
  [truck(2017, '5.0L V8'), 6, true, '2017 5.0: 6-speed'],
  [truck(2017, ''), null, true, '2017 with no engine from the VIN lookup: unknown, never a guessed 6-speed'],
  [truck(2019, '3.3L V6'), 6, true, '2019 3.3: 6-speed, callout'],
  [truck(2019, '5.0L V8'), 10, false, '2019 5.0: 10-speed, no callout'],
  [truck(2022, '2.7L V6'), 10, false, '2022 2.7: 10-speed, no callout'],
];
for (const [rec, gears, amb, msg] of cases) { const r = rule(rec); ok(r.gears === gears && r.ambiguous === amb, msg + ' (' + r.why + ')'); }

console.log('\nauction checks: gears from the lane drive');
const drive = (ratios) => { const s = []; let t = 0; for (const r of ratios) for (let i = 0; i < 6; i++) { const mph = 10 + i; s.push({ t: t += 250, mph, rpm: Math.round(r * mph) }); } return s; };
// RPM per mph in each gear (axle 3.55, 275/65R18): 10R80 2nd..7th, 6R80 1st..4th
ok(T.gearsFromDrive(drive([180, 135, 110, 90, 77, 65])).verdict === 10, '10-speed steps read as a 10-speed');
ok(T.gearsFromDrive(drive([170, 95, 65, 50])).verdict === 6, '6-speed steps read as a 6-speed');
ok(T.gearsFromDrive([{ t: 1, mph: 20, rpm: 1500, gear: { gear: 8, ratio: 0.8 } }]).verdict === 10, 'transmission reporting 8th gear reads as a 10-speed');
ok(T.gearsFromDrive([]).verdict === null, 'no drive: no verdict');

console.log('\nauction checks: misfire cause');
const cyls = (n, f) => Array.from({ length: n }, (_, i) => ({ cyl: i + 1, avg10: 0, lastTrip: f(i + 1) }));
const scene = (disp, start, idle, after, trims) => ({
  decoded: { year: '2018', model: 'F-150', engine: disp + 'L V8', cyl: '8' },
  idle: Object.assign({ misfires: idle }, trims || {}),
  auctionChecks: { misStart: start, misAfterDrive: after, idleRevs: 175, /* 15 s at 700 rpm */ driveRevs: 6000 },
  scan: { stored: [], pending: [] }
});
const cause = (rec) => T.misfireCause(rec, T.engineOf(rec));
const zero = cyls(8, () => 0);
// 5.0 dead cylinder 4: about a quarter of its firings miss, idle and drive
let r = cause(scene('5.0', zero, cyls(8, (c) => (c === 4 ? 25 : 0)), cyls(8, (c) => (c === 4 ? 25 + 800 : 0))));
ok(r.level === 'problem' && r.flag && r.flag.sev === 'hard' && /dead cylinder/.test(r.title), '5.0 steady misfire on one cylinder: suspected dead cylinder, hard flag (Walk away)');
r = cause(scene('3.5', zero, cyls(8, (c) => (c === 4 ? 25 : 0)), cyls(8, (c) => (c === 4 ? 25 + 800 : 0))));
ok(r.flag && r.flag.sev === 'soft', 'same on a non-5.0: soft flag, compression test');
r = cause(scene('5.0', zero, cyls(8, (c) => (c === 3 ? 6 : 0)), cyls(8, (c) => (c === 3 ? 6 + 400 : 0))));
ok(/Coil or plug on cylinder 3/.test(r.title) && !r.flag, 'worse under load: coil or plug, no red flag (' + r.title + ')');
r = cause(scene('5.0', zero, cyls(8, (c) => (c === 6 ? 12 : 0)), cyls(8, (c) => (c === 6 ? 13 : 0)), { ltft2: 12, stft2: [2] }));
ok(/Injector or vacuum leak near cylinder 6/.test(r.title), 'idle only, that bank lean: injector or vacuum leak (' + r.title + ')');
r = cause(scene('5.0', zero, cyls(8, (c) => ([1, 4, 6, 7].includes(c) ? 10 : 0)), cyls(8, (c) => ([1, 4, 6, 7].includes(c) ? 10 : 0)), { ltft1: 12, ltft2: 13 }));
ok(/Random misfires on several cylinders, running lean on both sides/.test(r.title), 'several cylinders, both banks lean: air or fuel (' + r.title + ')');
r = cause(scene('5.0', zero, cyls(8, (c) => (c === 2 ? 40 : 0)), null));
ok(r.level === 'problem' && r.flag && r.flag.sev === 'soft' && /test drive/.test(r.title), 'heavy at idle on a 5.0 before the drive: finish the test drive (' + r.title + ')');
r = cause(scene('5.0', zero, cyls(8, (c) => (c === 3 ? 12 : 0)), cyls(8, (c) => (c === 3 ? 12 + 1500 : 0))));
ok(/Coil or plug on cylinder 3/.test(r.title) && !r.flag, 'some at idle, far worse under load: still coil or plug, not a dead cylinder (' + r.title + ')');
r = cause(Object.assign(scene('5.0', zero, cyls(8, (c) => (c === 4 ? 25 : 0)), cyls(8, (c) => (c === 4 ? 25 + 800 : 0))), { mode: 'checkin' }));
ok(r.level === 'problem' && r.flag && r.flag.sev === 'soft' && !/don.t buy/.test(r.detail) && /compression/i.test(r.detail), 'Check-In, same 5.0 dead cylinder: compression test, not Walk away');
ok(A.checks === sandbox.window.LCC_MODES.checkin.checks && !sandbox.window.LCC_MODES.trade, 'Check-In uses the same checks as Auction');
r = cause(scene('5.0', zero, zero, zero));
ok(r.level === 'good', 'no misfires: good');

console.log('\nauction checks: worth checking on this engine (sourced bulletins and recalls only)');
const kn = (rec, gears) => T.knownFor(Object.assign({ scan: { stored: [], pending: [] } }, rec), T.engineOf(rec), gears).map((k) => k.id);
ok(T.KNOWN.every((k) => /^Ford bulletin \S+, \w{3} \d{4}$/.test(k.src)), 'every item names its bulletin or recall and a date');
ok(JSON.stringify(kn(truck(2019, '5.0L V8'), 10)) === '["t192365","t212315"]', '2019 5.0 10-speed: oil use + 10-speed shifts');
ok(JSON.stringify(kn(truck(2016, '2.7L V6', { turbo: 'Yes' }), 6)) === '["t242098"]', '2016 2.7: oil pan leak only');
ok(JSON.stringify(kn(truck(2017, '3.5L V6', { turbo: 'Yes' }), 10)) === '["t21n03","t212315"]', '2017 3.5 EcoBoost: cam phasers + 10-speed');
ok(kn(truck(2017, '5.0L V8'), 6).length === 0, '2017 5.0 6-speed: nothing');
ok(kn(truck(2014, '5.0L V8'), 6).length === 0, '2014 5.0: nothing (recalls stay with the VIN recall link)');
ok(kn({ decoded: { year: '2019', make: 'FORD', model: 'F-150', trim: 'Raptor', engine: '3.5L V6' } }, 10).length === 0, 'Raptor: left out (different engine)');
ok(kn({ decoded: { year: '2019', make: 'RAM', model: '1500', engine: '5.7L V8' } }, 8).length === 0, 'not an F-150: nothing');
const hit = T.knownFor({ scan: { stored: ['P0751'], pending: [] } }, T.engineOf(truck(2019, '5.0L V8')), 10).find((k) => k.id === 't212315');
ok(hit && hit.hit.join() === 'P0751', 'a stored P0751 on a 10-speed matches bulletin 21-2315');

console.log('\nauction checks: manual transmission');
const mini = { decoded: { year: '2012', make: 'MINI', model: 'Cooper', engine: '1.6L V4', trans: 'Manual/Standard' }, scan: { stored: [], pending: [] }, idle: null, auctionChecks: { drive: { verdict: 10, maxGear: null, plateaus: [1, 2, 3], why: 'x' } } };
const ev = A.checks.evaluate(mini);
ok(ev.items.some((i) => i.id === 'trans' && /manual/.test(i.title)) && !ev.items.some((i) => i.id === 'harsh'), 'manual: says so, no hard-shift question, no 6- or 10-speed guess');

console.log('\nauction checks: misfires while driving (limits are estimates)');
const V = A.checks.cruiseVerdictOf, win = (d, secs, extra) => Object.assign({ secs: secs || 15, mph: 52, rpm: 1600, d: d.map((n, i) => ({ cyl: i + 1, n })) }, extra || {});
const z8 = [0, 0, 0, 0, 0, 0, 0, 0];
ok(!V([]).checked && /not enough to tell/.test(V([]).title), 'nothing read: says it can\u2019t tell');
ok(!V([win(z8), win(z8)]).checked, 'only 30 s of driving and nothing counted: still "not enough to tell", never "no misfires"');
ok(V([win(z8), win(z8), win(z8), win(z8)]).level === 'good' && /No misfires while driving/.test(V([win(z8), win(z8), win(z8), win(z8)]).title), 'a minute watched and nothing counted: no misfires');
ok(V([win([0, 0, 0, 1, 0, 0, 0, 0]), win(z8), win(z8), win(z8)]).level === 'good', 'one stray misfire on one cylinder: normal');
let cv = V([win([0, 0, 0, 2, 0, 0, 0, 0]), win([0, 0, 0, 1, 0, 0, 1, 0], 15, { mph: 48, mphMin: 38, mphMax: 55, rpm: 2400 })]);
ok(cv.level === 'watch' && /cylinder 4 while driving: likely coil or plug/.test(cv.title) && cv.flag && cv.flag.sev === 'soft', 'felt twice on one cylinder (2 + 1): flagged, named, Caution: ' + cv.title);
ok(/2 times/.test(cv.detail) && /\+2 at 52 mph, 1,600 RPM/.test(cv.detail) && /38\u201355 mph, 2,400 RPM/.test(cv.detail), 'each time kept with speed and RPM: ' + cv.detail.slice(0, 110));
cv = V([win([0, 0, 6, 0, 0, 0, 0, 0], 12)]);
ok(cv.level === 'watch' && /cylinder 3/.test(cv.title), 'six on one cylinder in one short stretch (a quick 0-45): flagged even under a minute');
ok(V([win([2, 1, 2, 1, 3, 2, 1, 2], 60)]).level === 'good', 'a few spread across all cylinders: normal');
ok(/several/.test(V([win([5, 0, 4, 0, 6, 0, 0, 0])]).title), 'three cylinders up: several cylinders');
const del = A.checks.cruiseDelta([{ cyl: 1, lastTrip: 10 }, { cyl: 2, lastTrip: 3 }], [{ cyl: 1, lastTrip: 14 }, { cyl: 2, lastTrip: 1 }]);
ok(del[0].n === 4 && del[1].n === 1, 'counter change per cylinder; a counter that went down (engine restarted) counts from zero');

if (require.main === module) { console.log(failed ? '\n' + failed + ' FAILED' : '\nall passed'); process.exit(failed ? 1 : 0); }
module.exports = () => failed;
