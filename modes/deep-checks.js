/* Deep checks: misfire cause, 6- or 10-speed, cam phaser rattle, 10-speed shifts. Logic: Jonathan (written for
   Auction), shared with Check-In on Jonathan's ask (Dec 18, 2026) so everyone scans with the same checks; Dylan
   reviews changes. Any mode with deepChecks: true gets them; its own file turns the knobs
   (deadCylinderWalkAway, steadyMisfireShare, rattleFlag, checksName, driveName).
   What this adds on top of the shared scan:
   - Misfire cause: reads the engine's own per-cylinder misfire counters before the idle, after the idle and
     after the drive, so it can tell a misfire that gets worse under load (coil or plug, cheap) from one
     that only shows at idle (injector or vacuum leak) and from one that is there all the time on one
     cylinder (a possible dead cylinder; Walk away on a 5.0).
   - 6- or 10-speed: the F-150 year and engine rule, then the drive confirms it (the transmission's own
     gear reading where the truck shares it, otherwise the RPM-to-speed steps between gears).
   - Timing chain / cam phasers: cam codes are already Walk away (walkAwayCodes); this asks about a start-up
     rattle on the engines known for it.
   - 10-speed: gears reached on the drive and a harsh-shift question.
   The app calls these hooks (app.js): beforeIdle, afterIdle, afterDrive, driveExtras, gears, evaluate.
   Nothing here talks to monday.com or clears codes. */
(function () {
  const MODES = (window.LCC_MODES = window.LCC_MODES || {});
  // The mode a record was made in turns the knobs (records without one, e.g. in tests, use Auction's)
  const knobs = (rec) => MODES[rec && rec.mode] || MODES.auction || {};
  const Dn = (rec) => knobs(rec).driveName || 'Lane drive', dn = (rec) => Dn(rec).toLowerCase();

  /* ---------- the truck: year, engine, cylinders ---------- */
  function engineOf(rec) {
    const d = (rec && rec.decoded) || {}, vin = (rec && rec.vin) || '';
    const disp = (String(d.engine || '').match(/(\d\.\d)L/) || [])[1] || '';
    const cyl = +d.cyl || +((String(d.engine || '').match(/V(\d+)/) || [])[1]) || 0;
    const year = +d.year || 0;
    const f150 = /F-?150/i.test([d.model, d.series].join(' '));
    const raptor = /raptor/i.test([d.trim, d.series, d.model].join(' '));
    // Turbo from the VIN lookup; on a 3.5 F-150 the 8th VIN digit G is the EcoBoost (8 is the plain V6)
    let turbo = /yes/i.test(d.turbo || '') ? true : /no/i.test(d.turbo || '') ? false : null;
    if (turbo == null && f150 && disp === '3.5') turbo = vin[7] === 'G' ? true : vin[7] === '8' ? false : null;
    if (disp === '2.7' && f150) turbo = true;
    // 2011-14 F-150: the 3.5 was only sold as the EcoBoost (the plain V6 was the 3.7), so a 3.5 is a turbo
    if (turbo == null && f150 && disp === '3.5' && year >= 2011 && year <= 2014) turbo = true;
    const manual = /manual|standard/i.test(d.trans || '');
    return { year, disp, cyl, f150, raptor, turbo, manual, name: [disp ? disp + 'L' : '', turbo ? 'EcoBoost' : '', cyl ? 'V' + cyl : ''].filter(Boolean).join(' ') };
  }
  // Ford: bank 1 is cylinders 1 to half, bank 2 the rest (V8: 1-4 / 5-8, V6: 1-3 / 4-6)
  const bankOf = (cyl, n) => (n >= 6 && cyl > n / 2 ? 2 : 1);

  /* ---------- worth checking on this engine (Ford bulletins) ----------
     Only items with a published source, checked Dec 27, 2026. Each is "worth a look", never a fault found:
     a bulletin means Ford has a repair for a complaint some trucks get, not that this truck has it.
     Recalls aren't listed here: they're free at a Ford dealer and don't change what a truck is worth, and the
     vehicle card already links to NHTSA's open-recall check for the VIN.
     - Ford TSB 24-2098, NHTSA 10252672 (Mar 2024, replaces 23-2330): 2015-17 F-150 2.7L EcoBoost oil pan RTV seal
       leak; later-style pan.
     - Ford TSB 21N03, NHTSA 10189762 (Mar 2021): 2017-20 F-150 3.5L EcoBoost cam phaser rattle at start after
       sitting, or knock at warm idle; phaser replacement.
     - Ford TSB 19-2365, NHTSA 10169811 (Dec 2019): 2018-20 F-150 5.0L oil use over 1 qt in 3,000 mi with no leaks;
       PCM reprogram, new dipstick, oil change.
     - Ford TSB 21-2315, NHTSA 10201905 (Sep 2021): 2017-20 F-150 10R80 harsh engagement, harsh or delayed shifts,
       may set P0751 / P2700 / P0729; valve body overhaul and/or adaptive relearn. */
  const KNOWN = [
    { id: 't242098', from: 2015, to: 2017, disp: '2.7', title: 'Oil pan seal leak',
      detail: 'Look under the engine for oil. Ford\u2019s fix is a newer-style oil pan.', src: 'Ford bulletin 24-2098, Mar 2024' },
    { id: 't21n03', from: 2017, to: 2020, disp: '3.5', turbo: true, title: 'Cam phaser rattle',
      detail: 'A rattle at start after it sat, or a knock at warm idle. Ford\u2019s fix is new cam phasers.', src: 'Ford bulletin 21N03, Mar 2021' },
    { id: 't192365', from: 2018, to: 2020, disp: '5.0', title: 'Oil use',
      detail: 'Over a quart in 3,000 miles with no leaks. Check the dipstick. Ford\u2019s fix is a software update and a new dipstick.', src: 'Ford bulletin 19-2365, Dec 2019' },
    { id: 't212315', from: 2017, to: 2020, gears: 10, codes: ['P0751', 'P2700', 'P0729'], title: '10-speed harsh or late shifts',
      detail: 'Ford\u2019s fix is a relearn drive or a valve body overhaul.', src: 'Ford bulletin 21-2315, Sep 2021' },
  ];
  function knownFor(rec, e, gears) {
    if (!e.f150 || !e.year || e.raptor) return [];
    const codes = new Set([...((rec.scan && rec.scan.stored) || []), ...((rec.scan && rec.scan.pending) || [])]);
    return KNOWN.filter((k) => e.year >= k.from && e.year <= k.to && (!k.disp || k.disp === e.disp) && (k.turbo == null || e.turbo === k.turbo) && (!k.gears || gears === k.gears))
      .map((k) => ({ ...k, hit: (k.codes || []).filter((c) => codes.has(c)) }));
  }

  /* ---------- 6- or 10-speed ---------- */
  // F-150: 2015-16 all 6-speed; 2017 10-speed only on the 3.5 EcoBoost (and Raptor); 2018-20 10-speed except the
  // 3.3 V6 (6-speed); 2021+ all 10-speed.
  function transRule(e) {
    if (!e.f150 || !e.year) return { gears: null, ambiguous: true, why: '' };
    if (e.year <= 2016) return { gears: 6, ambiguous: false, why: e.year + ' F-150s all have the 6-speed' };
    if (e.year >= 2021) return { gears: 10, ambiguous: false, why: e.year + ' F-150s all have the 10-speed' };
    if (e.year === 2017) {
      if (e.raptor) return { gears: 10, ambiguous: true, why: '2017 Raptor: 10-speed' };
      if (e.disp === '3.5' && e.turbo === true) return { gears: 10, ambiguous: true, why: '2017 3.5 EcoBoost: 10-speed' };
      if (e.disp === '3.5' && e.turbo === false) return { gears: 6, ambiguous: true, why: '2017 3.5 V6 (not EcoBoost): 6-speed' };
      if (e.disp === '2.7' || e.disp === '5.0') return { gears: 6, ambiguous: true, why: '2017 ' + e.disp + ': 6-speed (only the 3.5 EcoBoost got the 10-speed in 2017)' };
      return { gears: null, ambiguous: true, why: '2017: 6- or 10-speed depends on the engine, and the VIN lookup didn\u2019t say which' };
    }
    if (e.disp === '3.3') return { gears: 6, ambiguous: true, why: e.year + ' 3.3 V6: kept the 6-speed' };
    if (e.disp) return { gears: 10, ambiguous: false, why: e.year + ' ' + e.disp + ': 10-speed' };
    return { gears: null, ambiguous: true, why: e.year + ': 10-speed unless it\u2019s the 3.3 V6, and the VIN lookup didn\u2019t give the engine' };
  }

  /* From the drive. Best: PID A4, the gear the transmission reports it's in. Otherwise the RPM-to-speed
     ratio: each gear holds a steady ratio, and the step from one gear to the next is smaller on the 10-speed
     (often 1.1-1.2x) than any step the 6-speed makes in town (1.3x or more). Skipped gears (1-3-5) show as a
     step bigger than any 6-speed step (about 2x). Below 8 mph the torque converter slips, so it's ignored. */
  function gearsFromDrive(samples) {
    const out = { maxGear: null, firstRatio: null, plateaus: [], steps: [], verdict: null, why: '' };
    const g = samples.filter((s) => s.gear && s.gear.gear);
    if (g.length) {
      out.maxGear = Math.max(...g.map((s) => s.gear.gear));
      const first = g.find((s) => s.gear.gear === 1 && s.gear.ratio); if (first) out.firstRatio = first.gear.ratio;
    }
    if (out.firstRatio) { // 1st gear: 10R80 4.70, 6R80 4.17
      out.verdict = Math.abs(out.firstRatio - 4.7) < Math.abs(out.firstRatio - 4.17) ? 10 : 6;
      out.why = '1st gear ratio ' + out.firstRatio.toFixed(2) + ' (10-speed 4.70, 6-speed 4.17)';
      return out;
    }
    if (out.maxGear >= 7) { out.verdict = 10; out.why = 'transmission reported ' + ord(out.maxGear) + ' gear'; return out; }
    const S = samples.filter((s) => s.mph >= 8 && s.rpm > 600);
    const runs = []; let cur = [];
    for (const s of S) {
      const r = s.rpm / s.mph;
      if (cur.length && Math.abs(r / cur[cur.length - 1] - 1) > 0.05) { if (cur.length >= 2) runs.push(median(cur)); cur = []; }
      cur.push(r);
    }
    if (cur.length >= 2) runs.push(median(cur));
    const P = [];
    for (const r of runs.sort((a, b) => b - a)) if (!P.length || P[P.length - 1] / r > 1.06) P.push(r);
    out.plateaus = P.map((r) => Math.round(r));
    for (let i = 1; i < P.length; i++) out.steps.push(Math.round((P[i - 1] / P[i]) * 100) / 100);
    const small = out.steps.filter((x) => x < 1.22).length, skip = out.steps.some((x) => x > 1.9);
    if (P.length >= 5 || small >= 2 || (small >= 1 && P.length >= 4)) { out.verdict = 10; out.why = P.length + ' gears seen, ' + small + ' close-ratio shift' + (small === 1 ? '' : 's'); }
    else if (skip && P.length >= 2) { out.verdict = 10; out.why = 'skipped a gear (a 10-speed habit)'; }
    else if (P.length >= 3 && !small) { out.verdict = 6; out.why = P.length + ' gears seen, all wide steps'; }
    else out.why = P.length ? 'only ' + P.length + ' gear' + (P.length > 1 ? 's' : '') + ' seen' : 'not enough steady driving';
    if (out.maxGear && !out.verdict) out.why += '; highest gear reported ' + ord(out.maxGear);
    return out;
  }
  const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const ord = (n) => n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th');

  /* ---------- misfire cause ---------- */
  // Misfires on each cylinder between two readings of the counters (this-trip count, TID 0C)
  function delta(a, b) {
    if (!a || !b) return null;
    const m = new Map(a.map((x) => [x.cyl, x.lastTrip]));
    return b.map((x) => {
      const was = m.get(x.cyl), now = x.lastTrip;
      if (now == null || was == null) return { cyl: x.cyl, n: null };
      return { cyl: x.cyl, n: now >= was ? now - was : now }; // went down: the engine was restarted, count from zero
    });
  }
  // Engine revolutions in a list of RPM readings
  function revs(pts) {
    let r = 0;
    for (let i = 1; i < pts.length; i++) { const dt = (pts[i].t - pts[i - 1].t) / 60000; if (dt > 0 && dt < 0.1) r += ((pts[i].rpm + pts[i - 1].rpm) / 2) * dt; }
    return r;
  }
  const avg = (a) => (a && a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  function bankTrims(rec) {
    const i = rec.idle || {};
    const t1 = (avg(i.stft1) || 0) + (i.ltft1 || 0), t2 = (avg(i.stft2) || 0) + (i.ltft2 || 0);
    return { 1: i.ltft1 == null && !(i.stft1 || []).length ? null : Math.round(t1 * 10) / 10, 2: i.ltft2 == null && !(i.stft2 || []).length ? null : Math.round(t2 * 10) / 10 };
  }

  /* The deduction. Returns { level, title, detail, flag } where flag is a red flag for the call or null.
     Share = misfires / firings of that cylinder (one firing every 2 revolutions). */
  function misfireCause(rec, e) {
    const k = rec.auctionChecks || {};
    const n = e.cyl || ((rec.idle && rec.idle.misfires) || []).length || 8;
    const idleD = delta(k.misStart, rec.idle && rec.idle.misfires), driveD = delta(rec.idle && rec.idle.misfires, k.misAfterDrive);
    const idleFires = (k.idleRevs || 0) / 2, driveFires = (k.driveRevs || 0) / 2;
    const A = knobs(rec), steady = +A.steadyMisfireShare || 0.1;
    const trims = bankTrims(rec);
    const codes = [...((rec.scan && rec.scan.stored) || []), ...((rec.scan && rec.scan.pending) || [])];
    const codeCyls = codes.filter((c) => /^P03(0[1-9]|1[0-2])$/.test(c)).map((c) => +c.slice(3));
    const deadWalk = (A.deadCylinderWalkAway || []).includes(e.disp);
    const engineWord = e.disp ? e.disp : 'this engine';
    const per = new Map();
    const take = (D, fires, key) => (D || []).forEach((x) => { if (x.n == null) return; const p = per.get(x.cyl) || { cyl: x.cyl }; p[key] = x.n; p[key + 'Share'] = fires > 20 ? x.n / fires : null; per.set(x.cyl, p); });
    take(idleD, idleFires, 'idle'); take(driveD, driveFires, 'drive');
    const list = [...per.values()];
    const haveIdle = list.some((p) => p.idleShare != null), haveDrive = list.some((p) => p.driveShare != null);
    const totals = (rec.idle && rec.idle.misfires) || [];
    if (!totals.length) return codeCyls.length
      ? { level: 'watch', title: 'Misfire code on cylinder ' + codeCyls.join(', ') + ', no counters to tell why', detail: 'This truck doesn\u2019t share per-cylinder misfire counts. Treat it as plugs and coils unless it shakes hard at idle.' }
      : { level: 'info', title: 'Misfire cause: no per-cylinder counters on this truck', detail: 'Idle smoothness and misfire codes are the guide.' };

    // Who stands out: compare each cylinder's share with the rest
    const pick = (key) => {
      const v = list.filter((p) => p[key] != null);
      if (!v.length) return [];
      const shares = v.map((p) => p[key + 'Share'] || 0).sort((a, b) => a - b), mid = shares[Math.floor(shares.length / 2)];
      const elev = v.filter((p) => p[key] >= 5 && (p[key + 'Share'] || 0) > 0.02);
      // Three or more cylinders up: report them all (spread out); otherwise only the ones standing out
      return elev.length >= 3 ? elev.map((p) => p.cyl) : elev.filter((p) => (p[key + 'Share'] || 0) > 4 * Math.max(mid, 0.002)).map((p) => p.cyl);
    };
    const idleBad = pick('idle'), driveBad = pick('drive');
    const bad = [...new Set([...idleBad, ...driveBad, ...codeCyls])].sort((a, b) => a - b);
    const pct = (x) => x == null ? 'n/a' : (x * 100 < 1 ? '<1' : Math.round(x * 100)) + '%';
    const desc = (c) => { const p = per.get(c) || {}; return 'Cyl ' + c + ': ' + (p.idle != null ? p.idle + ' at idle (' + pct(p.idleShare) + ' of firings)' : 'idle not measured') + ', ' + (p.drive != null ? p.drive + ' on the drive (' + pct(p.driveShare) + ')' : 'drive not measured yet'); };

    if (!haveIdle && !haveDrive) {
      // Counters didn't move or weren't read twice: fall back to this trip's totals
      const top = [...totals].sort((a, b) => (b.lastTrip || 0) - (a.lastTrip || 0));
      const rest = median(top.slice(1).map((x) => x.lastTrip || 0)) || 0;
      if (top[0] && (top[0].lastTrip || 0) >= 30 && top[0].lastTrip > 4 * Math.max(rest, 3))
        return { level: 'watch', title: 'Misfire on cylinder ' + top[0].cyl + ': cause not measured yet', detail: top[0].lastTrip + ' this trip, ' + (top[0].avg10 || 0) + ' average over 10 trips. Run the idle check and the ' + dn(rec) + ' so it can tell a coil or plug from a dead cylinder.' };
      return { level: 'good', title: 'No misfire standing out', detail: 'Counters read, no cylinder standing out.' };
    }
    if (!bad.length) {
      const sum = list.reduce((s, p) => s + (p.idle || 0) + (p.drive || 0), 0);
      return { level: 'good', title: 'No misfires ' + (haveDrive ? 'at idle or on the ' + dn(rec) : 'during the idle'), detail: sum ? sum + ' misfires spread across all cylinders, none standing out. Normal.' : 'None counted.' };
    }
    // Several cylinders: something feeding the whole engine (or one bank)
    if (bad.length >= 3) {
      const banks = [...new Set(bad.map((c) => bankOf(c, n)))];
      const lean = (b) => trims[b] != null && trims[b] > 10;
      if (banks.length === 1 && lean(banks[0])) return { level: 'watch', title: 'Misfires on several cylinders of bank ' + banks[0] + ', that side running lean', detail: bad.map(desc).join('; ') + '. Points to an intake or vacuum leak on that side, or its injectors. Not a dead cylinder.', recon: 'vacuum' };
      if (lean(1) && lean(2)) return { level: 'watch', title: 'Random misfires on several cylinders, running lean on both sides', detail: bad.map(desc).join('; ') + '. Points to air or fuel feeding the whole engine: vacuum leak, dirty MAF sensor, weak fuel pump. Not one bad cylinder.', recon: 'vacuum' };
      return { level: 'watch', title: 'Misfires on several cylinders', detail: bad.map(desc).join('; ') + '. Fuel trims are normal, so most likely worn plugs or weak coils across the engine. A full set of plugs, then rescan.', recon: 'tuneup' };
    }
    // One or two cylinders: judge each
    const verdicts = bad.map((c) => {
      const p = per.get(c) || {}, bank = bankOf(c, n), t = trims[bank];
      const iS = p.idleShare, dS = p.driveShare;
      // Much worse under load than at idle: coil or plug, even when both are high
      if (iS != null && dS != null && dS > 2 * iS && (p.drive || 0) >= 5) return { c, kind: 'coil' };
      if (iS != null && dS != null && iS >= steady && dS >= steady) return { c, kind: 'dead' };
      if (iS != null && iS >= steady * 2 && dS == null) return { c, kind: 'heavyIdle' };
      if (dS != null && (iS == null || dS > 2 * iS) && (p.drive || 0) >= 5) return { c, kind: 'coil' };
      if (iS != null && (dS == null || dS < iS / 2)) return { c, kind: t != null && t > 8 ? 'leak' : 'injector', t, bank };
      return { c, kind: 'coil' };
    });
    const v = verdicts.find((x) => x.kind === 'dead') || verdicts.find((x) => x.kind === 'heavyIdle') || verdicts[0];
    const all = bad.map(desc).join('; ') + (codeCyls.length ? '. Misfire code agrees: ' + codes.filter((c) => /^P03(0[1-9]|1[0-2])$/.test(c)).join(', ') : '');
    if (v.kind === 'dead') {
      const t = 'Suspected dead cylinder: cylinder ' + v.c + ' misfires steadily at idle and under load';
      return { level: 'problem', title: t, detail: all + '. A misfire that stays the same at every speed and load is a cylinder not making power (valve, lifter, cam, low compression) or a completely dead coil. Only a coil swap or compression test tells them apart.' + (deadWalk ? ' On a ' + e.disp + ': we don\u2019t buy these.' : ' Get a compression test before buying.'),
        flag: { sev: deadWalk ? 'hard' : 'soft', title: deadWalk ? 'Suspected dead cylinder on a ' + e.disp + ' (cyl ' + v.c + ')' : 'Possible dead cylinder (cyl ' + v.c + ')', detail: deadWalk ? 'Steady misfire at idle and under load. We don\u2019t buy a ' + e.disp + ' with a known or suspected bad cylinder.' : 'Steady misfire at idle and under load. Compression test before buying.' } };
    }
    if (v.kind === 'heavyIdle') return { level: 'problem', title: 'Heavy misfire on cylinder ' + v.c + ' at idle: do the ' + dn(rec), detail: all + '. Steady and heavy at idle. The ' + Dn(rec) + ' tells a coil or plug (gets worse under load) from a dead cylinder (stays the same).',
      flag: deadWalk ? { sev: 'soft', title: 'Possible dead cylinder on a ' + engineWord + ' (cyl ' + v.c + '): finish the ' + dn(rec), detail: 'If it misfires the same under load, it\u2019s Walk away.' } : null };
    if (v.kind === 'coil') return { level: 'watch', title: 'Coil or plug on cylinder ' + v.c + ' (cheap fix)', detail: all + '. Worse under load, which is how a weak coil or worn plug acts: the spark can\u2019t jump the gap under pressure. Not a dead cylinder.', recon: 'coil' };
    if (v.kind === 'leak') return { level: 'watch', title: 'Injector or vacuum leak near cylinder ' + v.c + ' (bank ' + v.bank + ' lean ' + (v.t > 0 ? '+' : '') + v.t + '%)', detail: all + '. Misfires at idle and smooths out under load, with that side running lean: an intake/vacuum leak or a clogged injector on that side, not the coil.', recon: 'vacuum' };
    return { level: 'watch', title: 'Injector on cylinder ' + v.c + ' likely (idle only)', detail: all + '. Misfires at idle and smooths out under load, fuel trims normal: most likely a sticking or dirty injector on that cylinder. Swap the coil first anyway; it\u2019s the cheap check.', recon: 'injector' };
  }

  /* ---------- Misfires while driving (Jonathan, Dec 30) ----------
     The coil-pack misfire he knows by feel: a rumble at 45-60 mph on cruise or climbing a hill before the downshift.
     The app reads each cylinder's misfire counter (Mode 06, this trip's count) every 15 s while the truck moves, for
     the whole drive, and keeps the change per cylinder with the speed and RPM of that stretch. Speed and RPM come only
     3-5 times a second, far too slow to see a single misfire, so only the counters can tell.
     Limits below are ESTIMATES until real trucks confirm them: a healthy engine counts about zero, so a cylinder counts
     as misfiring when it gains 4 or more, or 3 or more across two separate readings, and at least 3x (+2) the median of
     the other cylinders. "No misfires" needs about a minute of watched driving; less says it couldn't tell. */
  const MIN_SECS = 60;
  const UPDATES = 'How quickly a truck updates these counts isn\u2019t known yet, so a short drive can miss one.';
  const at = (w) => {
    const mph = w.mphMin != null && w.mphMax - w.mphMin > 10 ? w.mphMin + '\u2013' + w.mphMax : w.mph;
    return (mph != null ? mph + ' mph' : '') + (w.rpm != null ? ', ' + Number(w.rpm).toLocaleString('en-US') + ' RPM' : '') + (w.steady ? ' steady' : '');
  };
  function cruiseVerdict(wins) {
    wins = (wins || []).filter((w) => w && w.d);
    const secs = Math.round(wins.reduce((t, w) => t + (w.secs || 0), 0));
    const notYet = (why) => ({ level: 'info', checked: false, title: 'Misfires while driving: not enough to tell', detail: why });
    if (!wins.length) return notYet('Needs about a minute of driving with the scanner reading each cylinder\u2019s misfire count. ' + UPDATES);
    const per = new Map();
    for (const w of wins) for (const x of w.d) {
      if (x.n == null) continue;
      const p = per.get(x.cyl) || { cyl: x.cyl, n: 0, hits: 0, ev: [] }; p.n += x.n;
      if (x.n > 0) { p.hits++; p.ev.push({ n: x.n, w }); }
      per.set(x.cyl, p);
    }
    const list = [...per.values()];
    if (!list.length) return notYet('This truck didn\u2019t share per-cylinder misfire counts during the drive.');
    const bad = list.filter((p) => { const others = list.filter((o) => o !== p).map((o) => o.n).sort((a, b) => a - b), mid = others.length ? others[Math.floor(others.length / 2)] : 0;
      return (p.n >= 4 || (p.hits >= 2 && p.n >= 3)) && p.n >= 3 * mid + 2; }).sort((a, b) => b.n - a.n);
    // Each time it counted: how many, and the speed and RPM of that stretch (first 3, then "+N more")
    const line = (p) => 'cyl ' + p.cyl + ': ' + p.n + ' misfire' + (p.n === 1 ? '' : 's') + ', ' + p.hits + (p.hits === 1 ? ' time' : ' times') + ' (' +
      p.ev.slice(0, 3).map((e) => '+' + e.n + ' at ' + at(e.w)).join('; ') + (p.ev.length > 3 ? '; +' + (p.ev.length - 3) + ' more' : '') + ')';
    const cyls = bad.map((p) => p.cyl).join(' and ');
    if (!bad.length) {
      if (secs < MIN_SECS) return notYet('Watched ' + secs + ' s of driving; it takes about a minute to say none. ' + UPDATES);
      const any = list.reduce((t, p) => t + p.n, 0);
      return { level: 'good', checked: true, title: 'No misfires while driving', detail: secs + ' s of driving watched' + (any ? ', ' + any + ' misfire' + (any === 1 ? '' : 's') + ' spread across the cylinders (normal)' : ', none counted') + '. Limits are estimates until real trucks confirm them.' };
    }
    if (bad.length >= 3) return { level: 'watch', checked: true, title: 'Misfires on several cylinders while driving', detail: bad.map(line).join('; ') + '. Points to worn plugs or weak coils across the engine. Limits are estimates.',
      flag: { sev: 'soft', title: 'Misfires while driving on cylinders ' + bad.map((p) => p.cyl).join(', '), detail: bad.map(line).join('; ') } };
    return { level: 'watch', checked: true, title: 'Misfire on cylinder ' + cyls + ' while driving: likely coil or plug', detail: bad.map(line).join('; ') + '. Other cylinders near zero. Under load at low RPM is where a weak coil or worn plug shows. Limits are estimates until real trucks confirm them.',
      flag: { sev: 'soft', title: 'Misfire while driving, cylinder ' + cyls + ': likely coil or plug', detail: bad.map(line).join('; ') } };
  }

  /* ---------- hooks the app calls ---------- */
  const hooks = {
    // Before the idle: first reading of the misfire counters
    async beforeIdle(rec, ctx) {
      const k = rec.auctionChecks || (rec.auctionChecks = {});
      k.misStart = await ctx.OBD.readMisfires(ctx.elm);
    },
    afterIdle(rec, r) {
      const k = rec.auctionChecks || (rec.auctionChecks = {});
      k.idleRevs = Math.round(revs(r.rpm || []));
    },
    // More readings on the drive: fuel trims under load and, where the truck shares it, the gear it's in
    driveExtras(rec, OBD) {
      const trim = (d) => Math.round(((d[0] - 128) * 100 / 128) * 10) / 10;
      return [[0xa4, 'gear', OBD.decodeGear], [0x06, 'stft1', trim], [0x08, 'stft2', trim]];
    },
    async afterDrive(rec, r, ctx) {
      const k = rec.auctionChecks || (rec.auctionChecks = {});
      const S = r.samples || [];
      k.driveRevs = Math.round(revs(S.filter((s) => s.rpm != null)));
      k.drive = gearsFromDrive(S);
      k.rate = r.rate; k.multi = !!r.multi;
      const loads = S.filter((s) => s.load != null).map((s) => s.load);
      k.maxLoad = loads.length ? Math.max(...loads) : null;
      k.misAfterDrive = await ctx.OBD.readMisfires(ctx.elm);
    },
    // Gear count for judging shift flares (a 10-speed gets more room); null when unknown, never a guess
    gears(rec) { const t = transInfo(rec); return t.gears; },
    // The app reads the counters around each steady cruise stretch and keeps the change here
    cruise: true,
    addCruise(rec, w) { const k = rec.auctionChecks || (rec.auctionChecks = {}); (k.cruise || (k.cruise = [])).push(w); },
    cruiseVerdict(rec) { return cruiseVerdict(((rec.auctionChecks || {}).cruise)); },
    cruiseDelta: delta,
    turbo(rec) { return engineOf(rec).turbo === true; },
    answer(rec, id, value) { (rec.answers || (rec.answers = {}))[id] = value; },
    evaluate
  };

  function transInfo(rec) {
    const e = engineOf(rec), rule = transRule(e), k = rec.auctionChecks || {}, dr = k.drive;
    const decoded = rec.decoded && rec.decoded.gears;
    let gears = rule.gears, src = rule.why;
    if (!gears && dr && dr.verdict) { gears = dr.verdict; src = 'from the ' + dn(rec) + ': ' + dr.why; }
    if (!gears && decoded) { gears = decoded; src = 'from the VIN lookup'; }
    // A year where every F-150 has the same transmission: the drive's gear-step guess can't overrule it (Dec 30: a 2012,
    // only ever a 6-speed, showed an orange "Transmission: 6-speed" because the guess disagreed)
    const conflict = !!(dr && dr.verdict && rule.gears && dr.verdict !== rule.gears && rule.ambiguous);
    return { gears, src, rule, drive: dr, conflict, show: rule.ambiguous || conflict, e };
  }

  /* Everything for the Auction checks card and the call: items to show (some ask a question) and red flags */
  function evaluate(rec) {
    const items = [], flags = [];
    if (!rec || !rec.scan) return { items, flags };
    const A = knobs(rec), e = engineOf(rec), t = transInfo(rec), k = rec.auctionChecks || {}, ans = rec.answers || {};
    // Transmission
    if (e.manual) items.push({ id: 'trans', level: 'info', title: 'Transmission: manual', detail: 'Shift checks and the hard-shift question don\u2019t apply to a manual. Feel the clutch and gears yourself.' });
    else if (t.show) {
      const word = t.gears ? t.gears + '-speed' : 'Not known yet';
      let detail = t.src || '';
      if (t.drive && t.drive.verdict && !t.conflict) detail += (detail ? '. ' : '') + Dn(rec) + ' agrees (' + t.drive.why + ').';
      else if (t.drive && !t.drive.verdict) detail += (detail ? '. ' : '') + Dn(rec) + ' couldn\u2019t confirm: ' + t.drive.why + '.';
      else if (!t.drive) detail += (detail ? '. ' : '') + (t.gears ? 'The ' + dn(rec) + ' double-checks it.' : 'Accelerate firmly to 35\u201345 mph on the ' + dn(rec) + ' and it works it out.');
      if (t.conflict) { detail = 'VIN says ' + t.rule.gears + '-speed (' + t.rule.why + '), but the ' + dn(rec) + ' looked like a ' + t.drive.verdict + '-speed (' + t.drive.why + '). Check the shifter or window sticker.'; }
      // Jonathan: we prefer 6-speeds (our buyers know the 10-speed's problems), so a 6-speed shows as a plus
      // Only from the test drive (no year/engine to go on, e.g. the VIN lookup is waiting for signal): a best guess
      const guess = !t.rule.gears && !!(t.drive && t.drive.verdict);
      const plus = t.gears === 6 && !t.conflict && !guess;
      items.push({ id: 'trans', level: t.conflict || guess ? 'watch' : plus ? 'good' : t.gears ? 'info' : 'watch', big: true, title: 'Transmission: ' + (guess ? 'probably ' : '') + word + (guess ? ' (' + dn(rec) + ' only; check the window sticker)' : plus ? ' (a plus: what our buyers want)' : ''), detail });
    }
    // Misfire cause
    if (rec.idle) {
      const m = misfireCause(rec, e);
      items.push({ id: 'misfire', level: m.level, title: m.title, detail: m.detail });
      if (m.flag) flags.push(m.flag);
    } else items.push({ id: 'misfire', level: 'info', title: 'Misfire cause: run the idle check, then the ' + dn(rec), detail: 'It reads each cylinder\u2019s misfire counter before and after each step.' });
    // Misfires at cruise: only once there's been a drive
    if (rec.driveAssessment && rec.mode === 'auction') {
      const cv = cruiseVerdict(k.cruise);
      items.push({ id: 'cruisemis', level: cv.level, title: cv.title, detail: cv.detail });
      if (cv.flag) flags.push(cv.flag);
    }
    // Timing chain / cam phasers
    const camEngine = (e.disp === '3.5' && e.turbo !== false) || e.disp === '2.7' || e.disp === '5.0';
    if (camEngine) {
      const a = ans.rattle;
      const it = { id: 'rattle', level: a === 'yes' ? 'problem' : a === 'no' ? 'good' : 'watch', title: a === 'yes' ? 'Start-up rattle: cam phasers or timing chain' : a === 'no' ? 'No start-up rattle' : 'Did it rattle for a few seconds when it started?',
        detail: a === 'yes' ? 'Known ' + (e.name || 'engine') + ' problem. Cam phasers and chain run $2,000\u2013$3,500.' : 'The ' + (e.name || 'engine') + ' is known for a cam phaser / timing chain rattle for 2\u20135 seconds on a cold start. ' + (A.walkAwayCodes ? ' Cam timing codes are already Walk away.' : ''),
        ask: { q: 'Rattle at start-up?', options: [['yes', 'Yes, it rattled'], ['no', 'No rattle'], ['', 'Didn\u2019t hear the start']] } };
      items.push(it);
      if (a === 'yes') flags.push({ sev: A.rattleFlag === 'hard' ? 'hard' : 'soft', title: 'Start-up rattle (cam phasers / timing chain)', detail: '$2,000\u2013$3,500 if it\u2019s the phasers and chain.' });
    }
    // 10-speed test drive
    if (t.gears === 10 && k.drive && !e.manual) {
      const dr = k.drive;
      const reached = dr.maxGear ? ord(dr.maxGear) + ' gear (transmission\u2019s own reading)' : dr.plateaus.length ? dr.plateaus.length + ' gears seen' : null;
      if (reached) items.push({ id: 'reached', level: 'info', title: Dn(rec) + ' reached ' + reached, detail: 'Harsh 2\u20133 and 3\u20135 shifts are the 10-speed\u2019s known complaint; the torque converter needs a steady 40+ mph to judge.' });
      const a = ans.harsh;
      items.push({ id: 'harsh', level: a === 'yes' ? 'problem' : a === 'no' ? 'good' : 'watch', title: a === 'yes' ? 'Harsh or clunky shifts on the 10-speed' : a === 'no' ? 'Shifts felt smooth' : 'Any harsh or clunky shift (2\u20133, 3\u20135)?',
        detail: a === 'yes' ? 'Often fixed with a software update and adaptive relearn at the dealer; sometimes the valve body ($$). Internal failures start this way too.' : '',
        ask: { q: 'Harsh shift?', options: [['yes', 'Yes, harsh'], ['no', 'Smooth']] } });
      if (a === 'yes') flags.push({ sev: 'soft', title: 'Harsh shifts on a 10-speed', detail: 'Software update and relearn first; valve body if that doesn\u2019t fix it.' });
    }
    // Worth checking on this engine: one folded line; a bulletin whose codes are stored comes up front
    const kn = knownFor(rec, e, t.gears);
    if (kn.length) {
      const hit = kn.filter((k) => k.hit.length);
      items.push({ id: 'known', level: hit.length ? 'watch' : 'info',
        title: hit.length ? hit.map((k) => k.hit.join(', ') + ' matches ' + k.src.replace(/, \w+ \d{4}$/, '')).join('; ')
          : 'Worth checking on a ' + e.year + (e.name ? ' ' + e.name : '') + ': ' + kn.map((k) => k.title.toLowerCase()).join('; '),
        detail: kn.map((k) => k.title + '. ' + k.detail + ' (' + k.src + ')').join(' '), known: true });
    }
    // How fast the scanner read on the drive
    if (k.rate != null) {
      const slow = k.rate < 2.5;
      items.push({ id: 'rate', level: 'info', title: 'Scanner read ' + k.rate + ' times a second on the ' + dn(rec) + (slow ? ' (slow)' : ''), detail: slow ? 'Shift checks are rough at this speed. A faster Bluetooth adapter (OBDLink CX, about $80) reads several times faster.' : 'Fast enough to see the shifts.' });
    }
    return { items, flags, trans: t };
  }

  // For tests (node): the pure parts
  hooks.cruiseVerdictOf = cruiseVerdict;   // for the plain-node test
  hooks._test = { knownFor, KNOWN, engineOf, transRule, gearsFromDrive, misfireCause, delta, revs };
  for (const m of Object.values(MODES)) if (m.deepChecks) m.checks = hooks;
})();
