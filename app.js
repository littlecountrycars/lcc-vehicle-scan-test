/* LCC Vehicle Scan: connect, the vehicle is read automatically, then pick what to do with it:
   Read codes, Check-In, Auction or Trade.
   Shared screens and logic. Owner: Dylan. Money math (max bid, trade offer) and process changes: Jonathan signs off.
   Mode wording and defaults live in modes/*.js. Only Check-In mode talks to monday.com. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const MODES = window.LCC_MODES || {};
  const MODE_ORDER = ['codes', 'checkin', 'auction', 'trade'].filter((k) => MODES[k]);

  /* ---------- monday.com (Check-In mode only) ---------- */
  const BOARD = '18410463373';           // Inventory Recon (new)
  const SUB_BOARD = '18410479838';       // its subitems board
  const COL = { stock: 'text_mm2txesd', stage: 'color_mm2tny8k', location: 'color_mm2yxmdw', estimate: 'numeric_mm8x1pk1' };
  const SUB = { status: 'color_mm2t1egg', notes: 'long_text_mm2t42xe', parts: 'text_mm2tdxxp' };
  const JONATHAN = '101601751';

  const LEVEL_WORD = { good: 'Good to go', watch: 'Needs a look', problem: 'Needs work' };
  // The test copy (littlecountrycars.github.io/lcc-vehicle-scan-test/) runs this same code. It shares the website,
  // so it keeps its own saved data under lccVST.* and never touches the live app's lccVS.* data.
  const TEST = /-test\//.test(location.pathname);
  const P = TEST ? 'lccVST.' : 'lccVS.';
  const LS = { settings: P + 'settings', hist: P + 'history', port: P + 'lastTransport', mode: P + 'mode', migrated: P + 'migrated' };
  const SCOUT_URL = 'https://claude.ai/artifact/6bBGxC5drP42KJE9sGJYgZ';

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  };

  /* Bring over what the two old apps saved on this phone (same website, so same storage).
     Reads only; the old keys are left alone. */
  function migrate() {
    if (store.get(LS.migrated, false)) return;
    if (TEST) {
      // Test copy: borrow the live app's name, monday token and settings once. Scan history stays separate.
      const live = store.get('lccVS.settings', null);
      if (live) store.set(LS.settings, JSON.parse(JSON.stringify(live)));
      const m = store.get('lccVS.mode', null); if (m) store.set(LS.mode, m);
      store.set(LS.migrated, true);
      return;
    }
    const s = store.get(LS.settings, null) || {};
    const ci = store.get('lccScan.settings', null), acq = store.get('lccAcq.settings', null);
    if (ci) { s.name = s.name || ci.name || ''; s.token = s.token || ci.token || ''; if (s.fill == null && ci.fill != null) s.fill = ci.fill; }
    if (acq) {
      s.name = s.name || acq.name || '';
      s.per = s.per || {}; s.per.auction = Object.assign({}, s.per.auction);
      if (acq.minProfit != null) s.per.auction.minProfit = acq.minProfit;
      if (acq.fees != null) s.per.auction.fees = acq.fees;
    }
    store.set(LS.settings, s);
    const h = store.get(LS.hist, []);
    const have = new Set(h.map((r) => r.id));
    for (const r of store.get('lccScan.history', [])) if (r && !have.has(r.id)) h.push(Object.assign(r, { mode: 'checkin' }));
    for (const r of store.get('lccAcq.history', [])) if (r && !have.has(r.id)) h.push(Object.assign(r, { mode: 'auction' }));
    h.sort((a, b) => new Date(b.at) - new Date(a.at));
    store.set(LS.hist, h);
    if (store.get(LS.port, null) == null) { const p = store.get('lccScan.lastTransport', null) || store.get('lccAcq.lastTransport', null); if (p) store.set(LS.port, p); }
    if (!store.get(LS.mode, null)) {
      if (ci && ci.token) store.set(LS.mode, 'checkin');
      else if (acq) store.set(LS.mode, 'auction');
    }
    store.set(LS.migrated, true);
  }
  migrate();
  if (TEST) {
    document.title = 'TEST ' + document.title;
    document.documentElement.classList.add('is-test');
    const b = document.createElement('div'); b.className = 'testbar'; b.setAttribute('role', 'note');
    b.textContent = 'TEST APP \u00b7 changes here aren\u2019t live yet';
    document.body.prepend(b);
  }

  let settings = Object.assign({ name: '', token: '', fill: true, per: {} }, store.get(LS.settings, {}));
  // A home-screen shortcut (?mode=auction) goes straight to that mode once the vehicle is read.
  const urlMode = new URLSearchParams(location.search).get('mode');
  let autoPick = MODES[urlMode] ? urlMode : null;
  // M: the mode of the vehicle on screen; before one is picked, the last mode used on this phone (for Settings).
  let M = MODES[autoPick] || MODES[store.get(LS.mode, '')] || MODES.checkin;
  const picked = () => !!(current && current.mode);

  function per(id) {
    const m = MODES[id || M.id] || M; const p = settings.per[m.id] || {};
    return { minProfit: p.minProfit != null ? +p.minProfit : (m.minProfit || 0), fees: p.fees != null ? +p.fees : (m.fees || 0), keepDays: +p.keepDays || m.keepDays || 30,
      superCabOff: p.superCabOff != null ? +p.superCabOff : (+m.superCabOff || 0), speak: !!p.speak };
  }

  let elm = null, transport = null, current = null, busy = false, match = null, sendMode = 'match', lastKind = 'serial';

  /* ---------- helpers ---------- */
  const show = (el, on = true) => { if (el) el.classList.toggle('hidden', !on); };
  const fmtMi = (n) => n == null ? '\u2014' : Math.round(n).toLocaleString() + ' mi';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (n) => (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString();
  const isBid = () => M.money === 'bid';
  const isMonday = () => M.destination === 'monday';
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function setPill() {
    const p = $('connPill');
    p.className = 'pill' + (transport ? (transport.name === 'Demo' ? ' demo' : ' on') : '');
    p.textContent = transport ? (transport.name === 'Demo' ? 'Demo truck' : 'Connected') : 'Not connected';
    show($('disconnectBtn'), !!transport);
    show($('connectBtn'), !transport);
    $('rescanBtn').disabled = !transport || busy;
    // Connected: keep the scanner card short
    ['scannerLinks', 'helpBox'].forEach((id) => show($(id), !transport));
    renderScreen();
  }
  function err(box, msg) { box.textContent = msg; show(box, !!msg); }
  function renderFindings(ul, findings) {
    ul.textContent = '';
    const tight = !!(M.compact && picked());
    for (const f of findings) {
      const li = document.createElement('li'); li.className = f.level + (tight ? ' tight' : '');
      const d = document.createElement('div');
      const b = document.createElement('b'); b.textContent = f.title; d.appendChild(b);
      // Compact: one line (code, what it is, rough repair cost); tap it for the detail
      if (tight) {
        const fx = f.code ? OBD.fixFor(f.code) : f.moduleCode ? OBD.moduleFix(f.module) : null;
        if (fx && fx.range && fx.range[1] > 0 && f.level !== 'good') { const c = document.createElement('em'); c.className = 'cost'; c.textContent = money(fx.range[0]) + '\u2013' + money(fx.range[1]); b.appendChild(c); }
        li.onclick = () => li.classList.toggle('showd');
      }
      if (f.detail) { const s = document.createElement('span'); s.textContent = f.detail; d.appendChild(s); }
      if (f.code) d.appendChild(fixBlock(f.code));
      else if (f.moduleCode) d.appendChild(fixBlock(f.moduleCode, f.module));
      else if (f.parts && f.parts.length) d.appendChild(partsBlock(f.parts));
      li.appendChild(d); ul.appendChild(li);
    }
  }
  const titleCase = (s) => (s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  function vehicleQuery(rec) {
    const d = rec && rec.decoded; return d ? [d.year, titleCase(d.make), d.model].filter(Boolean).join(' ') : '';
  }
  function toast(msg) { const t = $('toast'); t.textContent = msg; show(t); clearTimeout(toast.t); toast.t = setTimeout(() => show(t, false), 3500); }
  function shopLink(l) {
    const a = document.createElement('a'); a.href = l.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = l.name;
    if (l.copy) a.addEventListener('click', () => { try { navigator.clipboard.writeText(l.copy); toast(/^[A-HJ-NPR-Z0-9]{17}$/.test(l.copy) ? 'VIN copied. Paste it into AutoZone Pro\u2019s VIN lookup, then search \u201c' + l.part + '\u201d.' : 'Copied \u201c' + l.copy + '\u201d. Paste it into the AutoZone Pro search.'); } catch (e) {} });
    return a;
  }
  function partsRows(box, parts) {
    for (const part of parts) {
      const row = document.createElement('div'); row.className = 'parts';
      const n = document.createElement('span'); n.textContent = part; row.appendChild(n);
      for (const l of OBD.partLinks(part, vehicleQuery(current), current && current.vin)) row.appendChild(shopLink(l));
      box.appendChild(row);
    }
  }
  function fixBlock(code, moduleName) {
    const fx = moduleName ? OBD.moduleFix(moduleName) : OBD.fixFor(code);
    const box = document.createElement('div'); box.className = 'fix';
    const p = document.createElement('p'); p.textContent = 'Likely fix: ' + fx.fix; box.appendChild(p);
    if (fx.tierWord) { const t = document.createElement('p'); t.className = 'tier t' + fx.tier.length; t.textContent = fx.tier + '  ' + fx.tierWord; box.appendChild(t); }
    if (M.partsLinks !== false) partsRows(box, fx.parts);   // Auction: no parts-store links (that's Check-In's job)
    return box;
  }
  function partsBlock(parts) { const box = document.createElement('div'); box.className = 'fix'; partsRows(box, parts); return box; }
  function partsHtml(parts, rec) {
    return '<br><i>Parts:</i> ' + parts.map((p) => esc(p) + ' (' + OBD.partLinks(p, vehicleQuery(rec), rec.vin).map((l) => '<a href="' + esc(l.url) + '">' + l.name + '</a>').join(' \u00b7 ') + ')').join('; ');
  }
  function makeOf(rec) {
    if (rec.decoded && rec.decoded.make) return rec.decoded.make;
    return /^(1F|2F|3F|NM0|MAJ|5LM|1LN|2LM|3LN)/.test(rec.vin || '') ? 'Ford' : '';
  }
  // A fold's summary line with a count after it: "Recon lines (3 lines)"
  function foldCount(id, label, n) {
    const sm = $(id) && $(id).querySelector('summary'); if (!sm) return;
    sm.textContent = label + ' '; const sp = document.createElement('span'); sp.className = 'n'; sp.textContent = '(' + n + ')'; sm.appendChild(sp);
  }
  function codesOf(rec) { return rec.assessment.findings.filter((f) => f.code).map((f) => f.code); }
  // Engine codes listed for this record (a mode with engineCodesMilOnly lists only the ones lighting the light)
  function shownCodes(rec) { return new Set(codesOf(rec)).size; }
  function bigTicket(rec) {
    const c = codesOf(rec).filter((x) => OBD.fixFor(x).tier === '$$$');
    const idleBad = rec.idleAssessment && rec.idleAssessment.findings.some((f) => /Active misfire|Rough idle/.test(f.title) && f.level === 'problem');
    const total = estTotal(rec);
    return { codes: c, any: c.length > 0 || total > 1000, idleBad, total };
  }
  function renderVerdict(el, level, sub) {
    el.className = 'verdict ' + level;
    el.textContent = '';
    const k = document.createElement('span'); k.className = 'kpi'; k.textContent = LEVEL_WORD[level]; el.appendChild(k);
    if (sub) { const s = document.createElement('span'); s.textContent = sub; el.appendChild(s); }
  }

  /* ---------- screens: start (connect + recent), vehicle read (pick what to do), a mode's steps ---------- */
  function renderScreen() {
    const has = !!current, on = picked();
    show($('vehicleCard'), has || !!transport || busy);
    show($('vehInfo'), has);
    show($('rescanBtn'), !!transport && !busy);
    $('rescanBtn').textContent = has ? 'Read again' : 'Read vehicle';
    show($('pickCard'), has && (!on || pickOpen));
    show($('connectCard'), !(on && M.compact && transport));   // compact: the pill at the top shows the scanner
    $('connectCard').classList.toggle('slim', !!transport && has);   // connected and a vehicle read: one line
    ['callCard', 'resultCard', 'idleCard', 'driveCard', 'sendCard'].forEach((id) => { if (!on) show($(id), false); });
    if (on) {
      show($('resultCard'));
      show($('idleCard'), !M.basic); show($('driveCard'), !M.basic); show($('sendCard'));
      show($('estBox'), !M.basic);
      if (isBid()) show($('callCard'));
    }
    $('modeTitle').textContent = on ? M.title : 'Vehicle Scan';
    document.title = (TEST ? 'TEST ' : '') + (on ? M.title + ' · ' : '') + 'Vehicle Scan';
    show($('modeCaret'), has);
    $('modeCaret').textContent = on ? 'Change ▾' : 'Pick ▾';
    const vl = $('vehLine'); vl.textContent = has ? vehicleLine(current) : ''; show(vl, has && !!vl.textContent);
    renderHist();
  }
  function applyMode() {
    // Price and notes: a closed section at the bottom in Auction only; other modes show it open with no heading
    { const pf = $('priceFold'); if (pf) { const fold = !!M.quietDrive; pf.classList.toggle('nofold', !fold); if (!fold) pf.open = true; } }
    document.body.dataset.mode = picked() ? M.id : '';
    document.querySelectorAll('[data-modes]').forEach((el) => show(el, el.dataset.modes.split(/\s+/).includes(M.id)));
    document.querySelectorAll('[data-money]').forEach((el) => show(el, el.dataset.money === M.money));
    document.querySelectorAll('[data-dest]').forEach((el) => show(el, el.dataset.dest === M.destination));
    $('stockLabel').textContent = M.stockLabel;
    $('stock').placeholder = M.stockPlaceholder;
    $('driveTitle').textContent = M.driveName;
    $('driveIntro').innerHTML = M.driveIntro;
    $('driveBtn').textContent = 'Start ' + M.driveName.toLowerCase();
    $('driveEnd').textContent = 'End ' + M.driveName.toLowerCase();
    $('sendTitle').textContent = M.basic ? 'Share' : isMonday() ? 'Estimate & send' : (isBid() ? M.resultName + ' & save' : 'Estimate & save');
    $('estHint').textContent = M.estimateHint;
    $('estName').textContent = M.estimateName;
    if (isBid()) {
      $('bidTitle').textContent = M.resultName;
      $('callBidLabel').textContent = M.resultName;
      $('priceLabel').textContent = M.priceLabel;
      $('salePrice').placeholder = M.pricePlaceholder || '';
      $('priceHint').innerHTML = M.priceHint;
      $('profitLabel').textContent = M.id === 'trade' ? 'Gross wanted on a trade' : 'Minimum profit after recon';
      $('feesLabel').textContent = M.feesName + ' per vehicle';
      $('mathNote').textContent = M.resultName + ' = ' + M.priceLabel.toLowerCase() + ' − ' + M.estimateName.toLowerCase() + ' − ' + $('profitLabel').textContent.toLowerCase() + ' − ' + M.feesName.toLowerCase() + '.';
    }
    show($('scoutBtn'), !!M.scout); show($('scoutCallBtn'), !!M.scout);
    syncSay(); show($('sayBtn'), !!M.readOut); show($('photoBtn'), !!M.runSheetPhoto);
    if (typeof renderListStatus === 'function' && window.LCC_AUCTION_LIST) renderListStatus();
    // Compact modes (Auction): detail folds start closed, and the sale price sits in the call card at the top
    const tight = !!M.compact && picked();
    document.body.classList.toggle('compact', tight);
    ['vehMore', 'healthMore', 'idleMore', 'driveHow', 'driveMore', 'estMore', 'bidMore', 'notesMore'].forEach((id) => { $(id).open = !tight; });
    $('crankMore').open = !tight || !!(current && current.scan && !current.scan.engineRunning && !current.idleAssessment);
    (tight && isBid() ? $('callPrice') : $('priceSlot')).appendChild($('priceField'));
    $('phoneNote').textContent = 'Every ' + M.record + ' is saved on this phone under Recent ' + M.records + '. Nothing is sent anywhere unless you share it.';
    $('keepLabel').textContent = 'Keep ' + M.records + ' on this phone' + (picked() ? '' : ' (' + M.label + ')');
    $('clearHist').textContent = picked() ? 'Clear saved ' + M.records : 'Clear all saved';
    updateSetup(); renderScreen();
  }
  /* What to do with the vehicle that was just read */
  let pickOpen = false, nextLane = '';
  function renderPick() {
    const box = $('pickList'); box.textContent = '';
    for (const id of MODE_ORDER) {
      const m = MODES[id];
      const b = document.createElement('button'); b.type = 'button'; b.id = 'pick-' + id; if (current && current.mode === id) b.className = 'on';
      const t2 = document.createElement('b'); t2.textContent = m.label;
      const s = document.createElement('span'); s.textContent = m.blurb;
      b.append(t2, s); b.onclick = () => pick(id);
      box.appendChild(b);
    }
  }
  function openPick() {
    if (!current) return;
    if (busy) { toast('Finish the current check first.'); return; }
    pickOpen = true; renderPick(); renderScreen();
    $('pickCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function pick(id) {
    if (!MODES[id] || !current) return;
    if (busy && current.mode) { toast('Finish the current check first.'); return; }
    const first = !current.mode;
    if (!first) keepFields();
    current.mode = id; M = MODES[id]; store.set(LS.mode, id); pickOpen = false; autoPick = null;
    current.assessment = buildAssessment(current.scan, null, M);   // the mode decides which engine codes are listed
    if (MODES[new URLSearchParams(location.search).get('mode')]) history.replaceState(null, '', location.pathname + location.hash);
    // Stock # (last 6 of the VIN) or a typed lane / run #
    if (!current.stockTyped) current.stock = M.stockFromVin ? OBD.stockFromVin(current.vin) || '' : (M.nextBumpsNumber ? nextLane : '');
    $('stock').value = current.stock || '';
    if (first) {
      current.estimate = { lines: [], removed: [] };
      $('notes').value = ''; $('salePrice').value = ''; $('payoff').value = '';
      show($('idleResult'), false); show($('idleLive'), false); show($('driveResult'), false); show($('driveLive'), false); show($('feltBox'), false);
      show($('driveBtn')); show($('crankLive'), false); show($('crankFindings'), false);
    }
    applyMode();
    if (first) lastSaid = '';
    applyListed(current);
    renderScan(); prepIdle(); renderEstimate(); renderFacts(); renderChecks(); stageNow(); showPhoto(current);
    if (isBid()) { renderBid(); renderCall(); }
    if (isMonday()) lookupMatch();
    saveHist();
    renderScreen();
    (isBid() ? $('callCard') : $('resultCard')).scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  // One line for the top of the screen and the board: 2016 F150 XLT Green 102k 2.7L V6
  function vehicleLine(rec) {
    if (!rec) return '';
    const d = rec.decoded;
    const parts = d ? [d.year, (d.model || '').replace(/-/g, ''), d.trim] : [rec.vin ? 'VIN …' + rec.vin.slice(-6) : 'Vehicle'];
    if (rec.color) parts.push(rec.color);
    if (rec.miles) parts.push(Math.round(rec.miles / 1000) + 'k');
    if (d && d.engine) parts.push(d.engine);
    return parts.filter(Boolean).join(' ');
  }

  /* ---------- connecting ---------- */
  function supportMsg() {
    if (!('serial' in navigator) && !('bluetooth' in navigator)) return 'This browser can\u2019t reach Bluetooth scanners. Open this page in Chrome on an Android phone (Chrome 138 or newer). The demo truck still works here.';
    return '';
  }
  /* Connection log: every step and every scanner message, so a failed connect can be copied and sent */
  // Kept on the phone (last 400 lines, saved every few seconds) so it survives the app closing or crashing
  const CLOG = P + 'connLog';
  /* Where the app was when it last stopped (Jan 1: the page died on an unplug with nothing in the log). The last
     command sent is kept on the phone before each send; a normal close (pagehide) marks it. On reopen the log says
     whether the app closed normally and what it had just sent. */
  const LASTSEND = P + 'lastSend';
  const clog = (() => { const old = store.get(CLOG, []), ls = store.get(LASTSEND, null);
    const note = ls && ls.cmd ? (ls.clean ? 'closed normally' : 'stopped without closing normally; last sent ' + ls.cmd + ' at ' + new Date(ls.t).toLocaleTimeString() + (ls.engineOff ? ', engine off' : '')) : '';
    try { localStorage.removeItem(LASTSEND); } catch (e) {}
    return old.length ? [...old.slice(-200), '--- App reopened ' + new Date().toLocaleString() + (note ? ' (before: ' + note + ')' : '') + ' ---'] : []; })();
  let lastRpm = null;
  const noteSend = (cmd) => { try { localStorage.setItem(LASTSEND, JSON.stringify({ cmd, t: Date.now(), engineOff: lastRpm === 0 })); } catch (e) {} };
  window.addEventListener('pagehide', () => { try { const ls = JSON.parse(localStorage.getItem(LASTSEND) || 'null'); if (ls) { ls.clean = true; localStorage.setItem(LASTSEND, JSON.stringify(ls)); } store.set(CLOG, clog.slice(-400)); } catch (e) {} });
  let clogSave = null;
  function connLog(msg) {
    const ts = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    clog.push(ts + '  ' + msg); if (clog.length > 400) clog.shift();
    const el = $('connLog'); if (el) { el.textContent = clog.join('\n'); el.scrollTop = el.scrollHeight; }
    if (!clogSave) clogSave = setTimeout(() => { clogSave = null; store.set(CLOG, clog.slice(-400)); }, 800);
  }
  /* The Veepeak is classic Bluetooth: one app at a time. Another scan app with auto-connect on grabs it first. */
  function explain(e) {
    const n = (e && e.name) || '', m = (e && e.message) || '';
    if (m === 'NO_ADAPTER') return 'The phone opened a Bluetooth link but the Veepeak didn\u2019t reply. Another scan app is probably holding it. See \u201cScanner won\u2019t connect?\u201d below.';
    if (n === 'NetworkError' || /failed to open|connection|rfcomm|socket/i.test(m)) return 'Couldn\u2019t open a link to the Veepeak. Most often another scan app (Car Scanner, Torque, OBD Fusion) is holding it, even in the background. See \u201cScanner won\u2019t connect?\u201d below. Also check the key is ON and the Veepeak light is on.';
    if (n === 'SecurityError') return 'Chrome isn\u2019t allowed to use Bluetooth. Android Settings \u2192 Apps \u2192 Chrome \u2192 Permissions \u2192 Nearby devices \u2192 Allow.';
    return m || 'Couldn\u2019t connect.';
  }
  // Reopening the page (or a new version of it) mid-appraisal: the first read of the same truck carries on with it
  const startResume = (() => { try { const h = JSON.parse(localStorage.getItem(P + 'history') || '[]'); const r = h.find((x) => x.mode && !x.demo && x.vin);
    return r && MODES[r.mode] && MODES[r.mode].autoSteps && Date.now() - new Date(r.at).getTime() < 6 * 3600000 ? r : null; } catch (e) { return null; } })();
  let connecting = false, resumeRec = startResume, autoBlind = false, reconnectUntil = 0, reconnectTimer = null;
  async function connect(kind, opts) {
    const auto = !!(opts && opts.auto);
    if (connecting) { if (!auto) toast('Already looking for the scanner\u2026'); return; }
    if (auto && transport) return;
    connecting = true;
    if (!auto) { reconnectUntil = 0; clearTimeout(reconnectTimer); }
    err($('connectErr'), '');
    lastKind = kind;
    let t;
    try {
      if (transport) await disconnect();
      if (closing) await closing;   // the last link is fully closed before a new one opens on the same port
      connLog('--- Connect (' + kind + ') \u00b7 ' + navigator.userAgent.replace(/^.*?\(/, '(').slice(0, 140));
      if (kind === 'demo') { t = new OBD.DemoTransport(); OBD.DEMO_TRUCK.demoRunning = false; }
      else if (kind === 'ble') {
        if (!OBD.BleTransport.supported()) throw new Error('Bluetooth LE isn\u2019t available in this browser.');
        t = await OBD.BleTransport.pick();
      } else {
        if (!OBD.SerialTransport.supported()) {
          throw new Error(OBD.BleTransport.supported()
            ? 'This Chrome can\u2019t reach classic Bluetooth scanners yet. Update Chrome (138 or newer), or use a Bluetooth LE scanner.'
            : supportMsg());
        }
        if (kind !== 'choose') connLog('Previously picked scanners: ' + (await navigator.serial.getPorts()).length);
        t = kind === 'choose' ? await OBD.SerialTransport.choose() : await OBD.SerialTransport.pick();
        t.log = connLog;
        connLog('Scanner chosen: ' + t.info());
      }
      $('connectMsg').textContent = 'Connecting\u2026';
      await t.open(auto ? 1 : 3);
      const e2 = new OBD.Elm(t); e2.onLog = connLog; e2.onSend = noteSend;
      if (kind !== 'demo') {
        $('connectMsg').textContent = 'Linked. Checking the Veepeak answers\u2026';
        const id = await e2.hello();
        connLog('Adapter answered: ' + id);
      }
      transport = t; elm = e2;
      reconnectUntil = 0; clearTimeout(reconnectTimer);
      // Only this connection's own drop counts: an older, dead connection finishing up must not cut the new one
      const mine = (why) => () => { if (transport !== t) return; connLog(why); lost(); };
      e2.onDead = mine('Scanner stopped answering');
      if ('onClose' in t) t.onClose = mine('Bluetooth link closed');
      if (t.port) t.port.addEventListener('disconnect', mine('Android reported the scanner disconnected'));
      if (t.device) t.device.addEventListener('gattserverdisconnected', mine('Bluetooth LE scanner disconnected'));
      store.set(LS.port, kind);
      connLog('Connected');
      $('helpBox').open = false;
      $('connectMsg').textContent = kind === 'demo'
        ? 'Demo truck connected. Practice scans are marked (demo) and never post to monday.com.'
        : 'Scanner connected.';
      setPill(); updateSetup();
      // A read that was running when the scanner dropped may still be unwinding: read once it has
      const go = (n) => { if (transport !== t) return; if (busy && n < 100) setTimeout(() => go(n + 1), 300); else readVehicle(); };
      go(0);
    } catch (e) {
      connLog('Failed: ' + ((e && e.name) || 'Error') + ': ' + ((e && e.message) || e));
      if (t && t.close && !transport) { try { await t.close(); } catch (x) {} }
      if (auto) { $('connectMsg').textContent = 'Looking for the scanner\u2026 Plug it in with the key on, or tap Connect scanner.'; return; }
      if (e && e.name === 'NotFoundError') { $('connectMsg').textContent = 'No scanner picked. If the Veepeak isn\u2019t in the list, pair it in Android Bluetooth settings first.'; return; }
      $('connectMsg').textContent = 'Plug the scanner in, turn the key to ON (or start the truck), then connect. If it keeps failing, tap Pick a different scanner and choose OBDII.';
      err($('connectErr'), explain(e));
      $('helpBox').open = true;
    } finally { connecting = false; }
  }
  /* Auction: find the scanner the phone already allowed, with no tap (classic Bluetooth only; the first pairing still
     needs Connect scanner). Keeps trying every few seconds until `until`, then stops; a tap on Connect takes over. */
  async function autoConnect(ms) {
    if (!OBD.SerialTransport.supported() || !/^(serial|choose)$/.test(store.get(LS.port, ''))) return;
    let ports = []; try { ports = await navigator.serial.getPorts(); } catch (e) {}
    if (!ports.length) return;
    reconnectUntil = Math.max(reconnectUntil, Date.now() + ms);
    const tryOnce = async () => {
      clearTimeout(reconnectTimer);
      if (transport || !reconnectUntil || Date.now() > reconnectUntil) { if (!transport && reconnectUntil) $('connectMsg').textContent = 'Couldn\u2019t find the scanner. Plug it in with the key on, then tap Connect scanner.'; reconnectUntil = 0; return; }
      // A Bluetooth port the phone says isn't connected (scanner unplugged or out of range) isn't opened: repeated
      // opens on a device that's gone were a likely part of the Jan 1 crash (not proven). SerialPort.connected is
      // missing on older Chrome; then it tries as before.
      let here = true; try { const ps = await navigator.serial.getPorts(); here = ps.some((p) => p.connected !== false); } catch (e) {}
      if (!connecting && here && document.visibilityState !== 'hidden') { connLog('Looking for the scanner by itself'); await connect('serial', { auto: true }); }
      if (!transport) reconnectTimer = setTimeout(tryOnce, 4000);
    };
    $('connectMsg').textContent = 'Looking for the scanner\u2026';
    tryOnce();
  }
  /* Done (Jonathan, Jan 1: scanned a customer's trade, no need to drive it, "I don't have a button to push and say
     done, so that it like logs it and stops"). Saves the scan, stops the automatic idle and drive, gives the call
     from what was read (noting no test drive) and closes the scanner link itself, so unplugging after is safe. Tapped
     while the idle test runs, it finishes as soon as the idle ends. */
  let doneAfterIdle = false;
  async function finishScan(why) {
    const rec = current; if (!rec || !picked()) return;
    if (driving) { if (driveAbort) { endedByHand = true; driveAbort.abort(); } doneAfterIdle = true; return; }
    if (busy) { doneAfterIdle = true; stage('Finishing', 'wait', 'Saves as soon as the idle test ends.'); return; }
    doneAfterIdle = false;
    rec.finished = new Date().toISOString(); rec.handEnded = true; resumeUntil = 0;
    rec.finishedBy = why === 'engine' ? 'engine off' : 'Done';
    connLog((why === 'engine' ? 'Engine off' : 'Done tapped') + ': scan saved' + (rec.driveAssessment ? '' : ', no test drive'));
    keepFields(); if (isBid()) renderCall(); saveHist();
    reconnectUntil = 0; clearTimeout(reconnectTimer);
    if (transport) await disconnect();
    $('connectMsg').textContent = 'Scan saved. You can unplug the scanner.' + (why === 'engine' ? ' Starting the engine again? Tap Connect scanner to carry on.' : '');
    stageNow(); say(why === 'engine' ? 'Engine off. Scan saved.' : 'Scan saved.');
  }
  async function disconnect() {
    const t = transport; transport = null; elm = null; setPill();
    if (t) try { await t.close(); } catch (e) {}
    $('connectMsg').textContent = 'Disconnected.';
  }
  /* Scanner unplugged or gone (Jonathan, Jan 1: unplugged after a trade scan and the app crashed, as on Dec 28).
     The scan and the log are saved first, before anything touches the dead link, so whatever the phone does with
     the Bluetooth port next, what was read is already on the phone. The old link is closed in full before any new
     try, and the first look for the scanner waits a few seconds. */
  let closing = null;
  function lost() {
    if (!transport) return;
    const t = transport;
    transport = null; elm = null;
    try { if (current && picked()) { resumeRec = current; keepFields(); if (isBid()) { const c = theCall(current); current.call = { word: c.word, level: c.level, bid: c.mb ? c.mb.bid : null }; } saveHist(); } } catch (e) { connLog('Save after drop failed: ' + ((e && e.message) || e)); }   // keep what was read; same truck picks up here
    store.set(CLOG, clog.slice(-400));
    setPill();
    if (driveAbort) driveAbort.abort();   // a drive loop with no scanner would spin
    closing = Promise.resolve().then(() => t.close()).catch(() => {}).then(() => { closing = null; });
    $('connectMsg').textContent = 'Lost the scanner. Check it\u2019s still plugged in, then tap Connect.';
    if (M.autoConnect && /^(serial|choose)$/.test(store.get(LS.port, ''))) reconnectUntil = Date.now() + 180000;   // so the bar says it's looking
    if (M.autoConnect) setTimeout(() => { if (!transport) autoConnect(180000); }, 3000);
    renderScreen();
    if (picked()) { stage('Scanner dropped', 'act', 'Tap Connect scanner. What was read so far is saved.'); say('Scanner dropped.'); }
    $('connectCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------- scan ---------- */
  // m: the mode it's for (its engineCodesMilOnly decides whether background engine codes are listed)
  function buildAssessment(r, miles, m) {
    const a = OBD.assess(r, miles, { milOnly: !!(m && m.engineCodesMilOnly) });
    if (r.freeze) a.findings.forEach((f) => { if (f.code === r.freeze.code) f.detail += ' ' + OBD.describeFreeze(r.freeze); });
    if (r.modules) {
      a.findings.push(...OBD.assessModules(r.modules));
      const order = { problem: 0, watch: 1, good: 2, info: 3 };
      a.findings.sort((x, y) => order[x.level] - order[y.level]);
      a.overall = a.findings.some((f) => f.level === 'problem') ? 'problem' : a.findings.some((f) => f.level === 'watch') ? 'watch' : 'good';
    }
    return a;
  }
  const STEPS = ['Waking up the adapter', 'Finding the truck\u2019s computer', 'Checking what this truck reports', 'Reading the VIN',
    'Reading check engine light and monitors', 'Reading trouble codes', 'Reading battery and engine data'];
  let lastStep = 0;
  function progress(step) {
    let i = STEPS.indexOf(step); if (i < 0) i = Math.min(lastStep + 0.3, STEPS.length - 0.2); lastStep = i;
    $('scanStep').textContent = step + '\u2026';
    $('scanBar').style.width = Math.round(((i + 1) / (STEPS.length + 1)) * 100) + '%';
  }

  /* Read the vehicle as soon as the scanner connects: VIN, miles, codes, self-tests, battery, freeze frame,
     and (Ford family) airbag/ABS/transmission/body modules. Then the person picks what to do with it. */
  async function readVehicle() {
    if (!elm || busy) return;
    if (current && current.mode) keepFields();
    busy = true; current = null; match = null; pickOpen = false; setPill(); err($('scanErr'), ''); show($('autoNote'), false);
    show($('scanProgress')); $('scanBar').style.width = '0%'; lastStep = 0;
    $('sendMsg').classList.add('hidden'); $('stock').value = ''; $('miles').value = ''; $('color').value = '';
    renderScreen();
    $('vehicleCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
    try {
      if (transport.name === 'Demo') OBD.DEMO_TRUCK.demoRunning = false;
      await elm.init(progress);
      elm.watchDead = true;
      const r = await OBD.runScan(elm, progress);
      // Auction (the mode this read will open in): which computer sent each code, for the codes at the top
      const nextM = MODES[autoPick] || MODES[store.get(LS.mode, '')];
      if (nextM && nextM.codesOnTop && [...(r.stored || []), ...(r.pending || []), ...(r.permanent || [])].length) {
        progress('Checking which computer sent each code');
        try { r.codeWho = await OBD.whoSent(elm); } catch (e) { r.errors.push('who sent: ' + e.message); }
      }
      if ((r.stored || []).length || (r.status && r.status.mil)) { progress('Reading freeze frame'); r.freeze = await OBD.freezeFrame(elm); }
      r.modules = await OBD.moduleScan(elm, makeOf({ vin: r.vin }), progress);
      $('scanBar').style.width = '100%'; $('scanStep').textContent = 'Done.';
      const miles = r.odometerMi ? Math.round(r.odometerMi) : null;
      current = {
        id: Date.now().toString(36), at: r.at, mode: null, demo: transport.name === 'Demo', tech: settings.name || '',
        vin: r.vin, stock: OBD.stockFromVin(r.vin) || '', miles, milesSource: miles ? 'truck' : null, color: '',
        scan: r, assessment: buildAssessment(r, null), idle: null, idleAssessment: null, decoded: null, sent: null
      };
      $('autoNote').textContent = [
        r.vin ? '' : 'Couldn’t read the VIN from this vehicle. Note it from the dash or door jamb.',
        miles ? 'Miles read from the truck’s computer. If the dash is different, type the dash number.' : 'This vehicle doesn’t report mileage. Type it from the dash.'
      ].filter(Boolean).join(' ');
      show($('autoNote'));
      // Scanner came back on the truck that was on screen when it dropped: carry on with that appraisal
      const back = resumeRec; resumeRec = null;
      if (back && back.vin && back.vin === current.vin && !back.demo === !current.demo && Date.now() - new Date(back.at).getTime() < 6 * 3600000) {
        back.finished = null; current = null; resumeAfter = back; return true;
      }
      if (!current.decoded && !current.demo) current.decoded = vinBasics(current.vin);   // year (and F-150 engine) from the VIN itself, until the lookup answers
      renderVehicle(); renderPick();
      decodeVin(current);
      // Open in the mode from the link, or else the one used last time (change it from the title at the top)
      const go = autoPick || (MODES[store.get(LS.mode, '')] ? store.get(LS.mode, '') : null);
      if (go) pick(go);
      return true;
    } catch (e) {
      if (resumeRec === null && current === null && !transport) { /* dropped before the first read finished */ }
      const msg = !transport
        ? 'The scanner dropped during the read. Tap Connect scanner and it reads the truck again.'
        : e && e.message === 'NO_ECU'
        ? 'The scanner is connected but the truck didn’t answer. Turn the key to ON or start the truck, wait 5 seconds, and tap Read again.'
        : /timeout/.test((e && e.message) || '')
          ? 'The scanner stopped answering. Unplug it for 5 seconds, plug it back in, reconnect, and it reads again.'
          : 'Read stopped: ' + ((e && e.message) || 'unknown error');
      err($('scanErr'), msg);
    } finally {
      busy = false; setPill();
      setTimeout(() => show($('scanProgress'), false), 800);
      if (resumeAfter) { const b = resumeAfter; resumeAfter = null; loadRecord(b); toast('Scanner back on the same truck. Picked up where you left off.'); say('Scanner back.'); }
      // The mode was picked while the read was still busy, so the step watcher (auto idle and drive) couldn't start
      // then; start it now. Before Dec 28 nothing did, which is likely why the idle never started by itself on the lot.
      else if (current && picked()) stageNow();
    }
  }
  let resumeAfter = null;
  // The facts grid in the vehicle card (also refreshed after a check, without touching the typed fields)
  function renderFacts() {
    if (!current) return;
    const d = current.decoded;
    const dl = $('vehFacts'); dl.textContent = '';
    const add = (k, v, wide) => { if (v == null || v === '') return; const x = document.createElement('div'); if (wide) x.className = 'wide';
      const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; x.append(dt, dd); dl.appendChild(x); };
    const ck = M.checks && picked() ? M.checks.evaluate(current) : null, tr = ck && ck.trans;
    if (d && d.local) add('VIN lookup', (current.lookup === 'waiting' || !navigator.onLine ? 'Waiting for signal' : 'Looking up\u2026') + '. Year' + (d.engine ? ' and engine' : '') + ' read from the VIN.', true);
    if (d) { add('Engine', d.engine); add('Drive', d.drive);
      if (tr) { if (tr.gears) add('Transmission', tr.gears + '-speed' + (tr.show ? '' : ' automatic')); else if (tr.show) add('Transmission', '6- or 10-speed? ' + M.driveName + ' tells'); }
      else if (d.gears) add('Transmission', d.gears + '-speed' + (d.trans ? ' ' + d.trans.toLowerCase() : ''));
      if (d.body) add('Body', d.body); }
    add('VIN', current.vin || 'Not readable', true);
    add('Computer odometer', current.scan.odometerMi ? fmtMi(current.scan.odometerMi) : null);
    const codes = shownCodes(current);
    if (M.codesOnTop) { const n = codeRows(current).length; add('Codes', n ? n + ' read (listed at the top)' : 'None read'); }
    else add('Codes', codes ? codes + ' found' : M.engineCodesMilOnly ? 'None lighting the check engine light' : 'None stored');
  }
  function renderVehicle() {
    if (!current) return;
    const d = current.decoded;
    $('vehName').textContent = d ? [d.year, titleCase(d.make), d.model, d.trim].filter(Boolean).join(' ')
      : !current.vin ? 'Vehicle' : current.lookup === 'notfound' ? 'VIN not found in the NHTSA lookup'
        : current.lookup === 'waiting' || !navigator.onLine ? 'VIN lookup waiting for signal' : 'Looking up the VIN\u2026';
    renderFacts();
    $('miles').value = current.miles || '';
    $('stock').value = current.stock || '';
    $('color').value = current.color || '';
    const vl = $('vehLine'); vl.textContent = vehicleLine(current); show(vl, !!vl.textContent);
  }

  /* ---------- codes at the top (Auction, Jonathan Dec 30: "i need to see code info on the top of the screen...
     it told me it saw camshaft codes, but i want visual proof") ----------
     Every code read, as the truck sent it: what it means, stored / pending / permanent, which computer sent it, and
     whether it's behind a flag. Background codes (stored, light off) show too, marked as not changing the call,
     so nothing the app says about a code is ever without the code on screen. */
  // One or two words for why a code matters, beside the number (Jonathan, Dec 30: "turbo"/"evap"/"cam phasers")
  function causeOf(code, module) {
    if (module) return /Airbag/.test(module) ? 'Airbag' : /ABS/.test(module) ? 'ABS' : /Transmission/.test(module) ? 'Transmission' : /steering/i.test(module) ? 'Steering' : /4x4/.test(module) ? '4x4' : /cluster/i.test(module) ? 'Gauges' : /Gateway/.test(module) ? 'Network' : /Body/.test(module) ? 'Body' : module.replace(/ computer$/, '');
    const n = /^P[0-3][0-9A-F]{3}$/.test(code) ? parseInt(code.slice(1), 16) : -1, h = (a, b) => n >= parseInt(a, 16) && n <= parseInt(b || a, 16);
    if (/^U/.test(code)) return 'Network';
    if (/^B/.test(code)) return 'Body';
    if (/^C/.test(code)) return 'Chassis';
    if (h('0010', '0025') || h('0340', '0349') || h('0365', '0369') || h('0390', '0394') || h('0011') ) return 'Cam timing';
    if (h('0299') || h('0234') || h('0046') || h('2263') || h('0045', '0049') || h('0033', '0034')) return 'Turbo';
    if (h('0440', '0457') || h('0496')) return 'Evap';
    if (h('0300', '0312') || h('0316')) return 'Misfire';
    if (h('0420') || h('0430')) return 'Catalyst';
    if (h('0171') || h('0174')) return 'Running lean';
    if (h('0172') || h('0175')) return 'Running rich';
    if (h('0128') || h('0125')) return 'Thermostat';
    if (h('0130', '0167') || h('0030', '0064') || h('2195', '2198')) return 'O2 sensor';
    if (h('0100', '0104') || h('0068')) return 'Airflow';
    if (h('0400', '0409')) return 'EGR';
    if (h('0700', '0899')) return 'Transmission';
    if (h('0500', '0503')) return 'Speed sensor';
    if (h('0560', '0563') || h('0620', '0625')) return 'Charging';
    if (h('0115', '0119')) return 'Coolant sensor';
    if (h('0230', '0233') || h('0087', '0093') || h('0190', '0193')) return 'Fuel';
    if (h('0480', '0485')) return 'Cooling fan';
    if (h('0325', '0334')) return 'Knock sensor';
    if (h('0335', '0339')) return 'Crank sensor';
    if (h('0350', '0362')) return 'Ignition coil';
    if (h('0505', '0507')) return 'Idle';
    if (h('0600', '0609')) return 'Computer';
    return '';
  }
  const ST_WORD = { stored: 'Stored', pending: 'Pending', permanent: 'Permanent', 'active now': 'Active now' };
  function codeRows(rec) {
    const s = (rec && rec.scan) || {}, who = s.codeWho && s.codeWho.codes, rows = [];
    const put = (code, st, computer, extra) => {
      let r = rows.find((x) => x.code === code && x.computer === computer);
      if (!r) rows.push(r = Object.assign({ code, st: [], computer }, extra));
      if (!r.st.includes(st)) r.st.push(st);
    };
    const eng = (c, st, extra) => put(c, st, who && who[c + ':' + st] ? who[c + ':' + st].join(' and ') : null, Object.assign({ engine: true }, extra));
    (s.stored || []).forEach((c) => eng(c, 'stored')); (s.pending || []).forEach((c) => eng(c, 'pending')); (s.permanent || []).forEach((c) => eng(c, 'permanent'));
    const a = rec && rec.afterRead;
    if (a) [...(a.stored || []).map((c) => [c, 'stored']), ...(a.pending || []).map((c) => [c, 'pending'])]
      .forEach(([c, st]) => { if (!rows.some((r) => r.code === c && r.st.includes(st))) eng(c, st, { afterDrive: true }); });
    ((s.modules && s.modules.modules) || []).forEach((m) => m.codes.forEach((c) => put(c.code, c.active ? 'active now' : 'stored', m.name, { base: c.base, module: m.name })));
    return rows;
  }
  const tOf = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }); };
  function clearedInfo(rec) {
    const s = (rec && rec.scan) || {}, st = s.status, parts = [];
    const mi = s.distSinceClearMi, wu = s.warmupsSinceClear, min = s.minutesSinceClear;
    if (mi != null) parts.push(Math.round(mi).toLocaleString() + ' mile' + (Math.round(mi) === 1 ? '' : 's'));
    if (wu != null) parts.push(wu + ' warm-up' + (wu === 1 ? '' : 's'));
    if (min != null) parts.push((min < 120 ? min + ' minute' + (min === 1 ? '' : 's') : Math.round(min / 60).toLocaleString() + ' hours') + ' of engine time');
    const recent = (mi != null && mi < 60) || (wu != null && wu < 5);
    const notDone = st ? (st.monitors || []).filter((m) => !m.complete).map((m) => m.name) : [];
    const kept = (s.permanent || []).filter((c) => !(s.stored || []).includes(c) && !(s.pending || []).includes(c));
    let text = parts.length ? 'Codes cleared ' + parts[0] + ' ago' + (parts.length > 1 ? ' (' + parts.slice(1).join(', ') + ')' : '') + '.' : 'When codes were last cleared: this vehicle doesn\u2019t report it.';
    if (mi != null && mi >= 40700) text = 'Codes last cleared over 40,000 miles ago (the most the truck counts).';
    if (notDone.length) text += ' Self-tests not done since: ' + notDone.join(', ') + '.';
    if (kept.length) text += ' Cleared, but the vehicle still remembers: ' + kept.join(', ') + '.';
    return { text, recent, kept, notDone };
  }
  function renderCodeBox() {
    if (!current || !M.codesOnTop) return;
    const rec = current, s = rec.scan || {}, st = s.status, rows = codeRows(rec), flags = isBid() ? redFlags(rec) : [];
    const listed = new Set(codesOf(rec)), bag = !!M.airbagIsNote;
    const flagOf = (r) => flags.filter((f) => (f.title + ' ' + f.detail).includes(r.base || r.code)).sort((x, y) => (x.sev === 'hard' ? 0 : 1) - (y.sev === 'hard' ? 0 : 1))[0];
    const first = (s.raw || []).find((x) => x.cmd === '03');
    const testing = $('callCard').classList.contains('testing'), cl0 = clearedInfo(rec);
    $('callCodesHead').textContent = testing
      ? (rows.length ? rows.length + ' code' + (rows.length > 1 ? 's' : '') + (cl0.kept.length ? ', ' + cl0.kept[0] + ' cleared' + (s.distSinceClearMi != null ? ' ' + Math.round(s.distSinceClearMi) + ' miles ago' : '') : ', ' + rows[0].code) : 'No codes read') + (rows.length ? ' (tap)' : '')
      : (rows.length ? rows.length + ' code' + (rows.length > 1 ? 's' : '') : 'Codes') + ' read ' + (tOf((first && first.at) || s.at) || 'just now') + (st ? ', check engine light ' + (st.mil ? 'on' : 'off') : '');
    $('callCodesHead').onclick = testing ? () => $('callCard').classList.toggle('codesopen') : null;
    // What came back: none, a failed read, or a read that's missing a part
    const what = { '03': 'stored', '07': 'pending', '0A': 'permanent' };
    const errs = (s.errors || []).map((e) => e.match(/^(03|07|0A):/)).filter(Boolean).map((m) => what[m[1]]);
    const d = sinceLast(rec), notes = [];
    if (d && (d.added.length || d.gone.length)) notes.push(sinceWords(d) + '.');
    if (errs.length === 3 && !rows.length) notes.push('Code read failed for stored, pending and permanent codes. No codes here means it couldn\u2019t read them, not that there are none. Read the vehicle again.');
    else if (errs.length) notes.push('Couldn\u2019t read the ' + errs.join(' and ') + ' codes, so this list may be missing some.');
    else if (!rows.length) notes.push('No codes read. Stored, pending and permanent all came back empty.');
    if (s.modules && s.modules.note) notes.push('Other modules not read: ' + s.modules.note);
    $('callCodesNone').textContent = notes.join(' ');
    // When codes were last cleared, as far as the truck reports it (Jonathan, Dec 30: "Cleared codes need to show as
    // well, and when they were cleared"). Erased codes can't be read back; permanent codes and unfinished self-tests can.
    const cl = clearedInfo(rec), cel = $('clearLine');
    cel.textContent = cl.text; cel.className = 'clearline' + (cl.recent ? ' recent' : '');
    // The rows: red flags first, then what's listed, then background codes
    const rank = { hard: 0, soft: 1, listed: 2, quiet: 3 }, ul = $('codeRows'); ul.textContent = '';
    rows.map((r) => {
      const f = flagOf(r), airbag = r.module && /Airbag/.test(r.module) && bag;
      r.level = f ? f.sev : airbag ? 'quiet' : r.module ? 'listed' : (listed.has(r.code) || r.afterDrive || !r.st.every((x) => x === 'stored') || (st && st.mil)) ? 'listed' : 'quiet';
      r.flag = f; r.airbag = airbag; return r;
    }).sort((x, y) => rank[x.level] - rank[y.level]).forEach((r) => {
      // One line each (code, status, meaning, rough cost) to keep the page short; tap for who sent it and the flag
      const li = document.createElement('li'); li.className = r.level;
      const top = document.createElement('div'); top.className = 'cline';
      const c = document.createElement('span'); c.className = 'code'; c.textContent = r.code;
      const cw = causeOf(r.code, r.module); r.cause = cw;
      const cz = document.createElement('span'); cz.className = 'cause'; cz.textContent = cw;
      const w = document.createElement('span'); w.className = 'st';
      const keptOnly = r.engine && r.st.length === 1 && r.st[0] === 'permanent';
      w.textContent = keptOnly ? 'Cleared, still remembered' : (r.afterDrive ? 'New after drive: ' : '') + r.st.map((x) => ST_WORD[x] || x).join(' + ') + (r.engine && st && !st.mil && r.st.includes('stored') ? ', light off' : '');
      const what1 = document.createElement('span'); what1.className = 'what';
      what1.textContent = r.engine ? OBD.describeCode(r.code) : (r.module + (/computer$/i.test(r.module) ? '' : ' module') + ': ' + OBD.describeCode(r.base || r.code));
      top.append(c); if (cw) top.append(cz); top.append(w, what1);
      const fx = r.engine ? OBD.fixFor(r.code) : OBD.moduleFix(r.module);
      if (r.level !== 'quiet' && fx && fx.range && fx.range[1] > 0) { const m = document.createElement('em'); m.className = 'cost'; m.textContent = money(fx.range[0]) + '\u2013' + money(fx.range[1]); top.appendChild(m); }
      li.append(top);   // number and status on one line, the meaning wrapped under it (Dec 30: the one-line row ran off the phone)
      const who = document.createElement('span'); who.className = 'who';
      const from = r.computer ? 'Sent by: ' + (/computer$/i.test(r.computer) ? r.computer.toLowerCase().replace(/^\w/, (x) => x.toUpperCase()) : r.computer + ' module') + '. ' : '';
      who.textContent = from + (r.flag ? (r.flag.sev === 'hard' ? 'Red flag: ' : 'Flag: ') + r.flag.title : r.airbag ? 'Airbag code noted; it doesn\u2019t change the call.' : r.level === 'quiet' ? 'Not lighting the check engine light, so it doesn\u2019t change the call.' : '');
      if (who.textContent) li.appendChild(who);
      li.onclick = () => li.classList.toggle('open');
      ul.appendChild(li);
    });
    // Who sent the engine codes, said once when it's the same computer for all of them
    const engs = rows.filter((r) => r.engine), senders = [...new Set(engs.map((r) => r.computer || ''))];
    const sentLine = engs.length && senders.length === 1 && senders[0] ? 'Sent by the ' + senders[0].toLowerCase() + '.' : '';
    show(ul, rows.length > 0);
    const unknown = rows.some((r) => r.engine && !r.computer);
    $('codeWhoNote').textContent = '';   // who sent each code is in the row (tap it); one line less at the top
    show($('codeWhoNote'), !!$('codeWhoNote').textContent);
    // Proof: the truck's raw replies and when they came in, kept with this scan
    const box = $('proofBox'), raws = [];
    const NAME = { '0130': 'Warm-ups since codes cleared (01 30)', '0131': 'Distance since codes cleared, km (01 31)', '014E': 'Engine minutes since codes cleared (01 4E)', '0101': 'Check engine light and code count (01 01)', '03': 'Stored codes (03)', '07': 'Pending codes (07)', '0A': 'Permanent codes (0A)' };
    (s.raw || []).forEach((x) => raws.push([NAME[x.cmd] || x.cmd, x]));
    ((s.codeWho && s.codeWho.raw) || []).forEach((x) => raws.push([(NAME[x.cmd] || x.cmd) + ', read again with the sender\u2019s address', x]));
    ((rec.afterRead && rec.afterRead.raw) || []).forEach((x) => raws.push([(NAME[x.cmd] || x.cmd) + ', after the drive', x]));
    ((s.modules && s.modules.modules) || []).forEach((m) => { if (m.raw) raws.push([m.name + (/computer$/i.test(m.name) ? '' : ' module') + ' codes (19 02)', { at: m.at, reply: m.raw }]); });
    box.textContent = '';
    const p = (t, cls) => { const e = document.createElement(cls ? 'pre' : 'div'); e.textContent = t; box.appendChild(e); return e; };
    if (raws.length) {
      p('Read ' + new Date(s.at).toLocaleDateString() + (s.adapter ? ' with the ' + s.adapter + ' scanner' : '') + (s.protocol ? ', protocol ' + s.protocol : '') + '.');
      raws.forEach(([label, x]) => { const b = document.createElement('b'); b.textContent = (x.at ? tOf(x.at) + '  ' : '') + label; box.appendChild(b); p(x.reply || ('No reply: ' + (x.error || 'nothing came back')), true); });
      p('How to read it: 41 30 XX is warm-ups (XX in hex), 41 31 XX YY is kilometers (XX \u00d7 256 + YY), 41 4E XX YY is minutes. A reply starts 43 (stored), 47 (pending) or 4A (permanent). On most trucks the next byte is how many codes, then two bytes per code: 00 16 is P0016, 01 71 is P0171. NO DATA means none.');
    } else p('This scan was read before the app kept the truck\u2019s raw reply. Read the vehicle again to see it.');
    show($('proofBtn'));
    if (box.dataset.rec !== rec.id) { box.dataset.rec = rec.id; $('proofBtn').setAttribute('aria-expanded', 'false'); $('proofBtn').textContent = 'Show what the truck sent'; }
    const open = $('proofBtn').getAttribute('aria-expanded') === 'true';
    show(box, open);
    $('proofBtn').onclick = () => { const o = $('proofBtn').getAttribute('aria-expanded') !== 'true'; $('proofBtn').setAttribute('aria-expanded', String(o)); $('proofBtn').textContent = o ? 'Hide what the truck sent' : 'Show what the truck sent'; show(box, o); };
  }
  function renderScan() {
    const r = current.scan, a = current.assessment;
    const codes = shownCodes(current);
    renderVerdict($('verdict'), a.overall, codes ? codes + ' trouble code' + (codes > 1 ? 's' : '') + ' found' : M.engineCodesMilOnly ? 'No codes lighting the check engine light' : 'No trouble codes stored');
    // Compact: the codes that matter stay in view, one line each; everything else folds
    const tight = !!(M.compact && picked()), isCode = (f) => f.since || ((f.code || /Check engine light/.test(f.title)) && f.level !== 'good');
    const d = sinceLast(current), all = d ? [{ level: d.added.length ? 'watch' : 'good', title: sinceWords(d), detail: 'Earlier scans are under Recent, in this truck\u2019s summary.', since: true }, ...a.findings] : a.findings;
    renderFindings($('codeLines'), tight ? all.filter(isCode) : []); show($('codeLines'), tight && all.some(isCode));
    // Auction: codes sit right under the call, labeled as this truck's; the verdict box that read like a second
    // answer ("Needs a look") is left out, and the rest is one tap under Readings
    const inCall = !!(tight && M.codesInCall);
    const box = $('callCodes'); show(box, inCall); show($('verdict'), !inCall); $('resultTitle').textContent = inCall ? 'Readings' : 'Health';
    if (inCall && M.codesOnTop) { box.appendChild($('codeLines')); show($('codeLines'), false); renderCodeBox(); }
    else if (inCall) {
      box.appendChild($('codeLines'));
      const bag = M.airbagIsNote ? a.findings.filter((f) => f.moduleCode && /Airbag/.test(f.module || '') && f.level !== 'good').map((f) => f.moduleCode) : [];
      $('callCodesNone').textContent = (all.some(isCode) ? '' : M.engineCodesMilOnly ? 'None lighting the check engine light.' : 'None stored.') +
        (bag.length ? ' Airbag code noted (' + [...new Set(bag)].join(', ') + '); it doesn\u2019t change the call.' : '');
    }
    else if ($('codeLines').parentNode !== $('resultCard')) $('verdict').after($('codeLines'));
    const rest = tight ? all.filter((f) => !isCode(f)) : all;
    renderFindings($('findings'), rest);
    const look = rest.filter((f) => f.level !== 'good').length, bg = rest.find((f) => /background code/.test(f.title));
    foldCount('healthMore', tight ? 'Readings and self-tests' + (bg ? ', ' + bg.title.replace(/ \(.*/, '') : '') : 'Codes, readings and self-tests', look ? look + ' to look at' : 'all fine');
    const dl = $('readings'); dl.textContent = '';
    const add = (k, v, wide) => { if (v == null || v === '') return; const d = document.createElement('div'); if (wide) d.className = 'wide';
      const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; d.append(dt, dd); dl.appendChild(d); };
    add('Battery', r.voltage != null ? r.voltage.toFixed(1) + ' V' : null);
    add('Engine', r.engineRunning == null ? null : r.engineRunning ? 'Running, ' + Math.round(r.rpm) + ' RPM' : 'Off (key on)');
    add('Coolant', r.coolantF != null ? r.coolantF + '\u00b0F' : null);
    if (!(M.codesOnTop && M.codesInCall && M.compact && picked())) add('Since codes cleared', r.distSinceClearMi != null ? fmtMi(r.distSinceClearMi) + (r.warmupsSinceClear != null ? ', ' + r.warmupsSinceClear + ' warm-ups' : '') : null, true);
    add('Driven with light on', r.milDistanceMi ? fmtMi(r.milDistanceMi) : null);
    add('Computer odometer', r.odometerMi ? fmtMi(r.odometerMi) : null);
    add('Fuel level', r.fuelPct != null ? r.fuelPct + '%' : null);
    const mons = r.status ? r.status.monitors : [];
    show($('monWrap'), mons.length > 0);
    const mw = $('mons'); mw.textContent = '';
    mons.forEach((m) => { const s = document.createElement('span'); s.className = m.complete ? 'done' : 'not'; s.textContent = (m.complete ? '\u2713 ' : '\u2022 ') + m.name; mw.appendChild(s); });
    const extra = $('extraNotes'); extra.textContent = '';
    const bt = bigTicket(current);
    if (bt.any) {
      const n = document.createElement('div'); n.className = 'notice err';
      n.textContent = 'Likely over $1,000' + (bt.codes.length ? ' (' + bt.codes.join(', ') + ')' : '') + '. ' + M.overThousand.replace(/^Over \$1,000[^.]*\.\s*/, '');
      extra.appendChild(n);
    }
    if (current.vin) {
      const n = document.createElement('div'); n.className = 'notice';
      const a2 = document.createElement('a'); a2.href = 'https://www.nhtsa.gov/recalls?vin=' + current.vin; a2.target = '_blank'; a2.rel = 'noopener'; a2.textContent = 'Check this VIN for open recalls';
      const t = document.createElement('span');
      t.textContent = current.recalls ? current.recalls.count + ' recall' + (current.recalls.count === 1 ? '' : 's') + ' on file for this year/model. ' : '';
      n.append(t, a2); extra.appendChild(n);
    }
  }

  /* Year from the VIN's 10th character, and on a 2015-2020 F-150 the engine from the 8th, with no signal needed.
     Marked local: the NHTSA lookup replaces it when it answers. */
  const VIN_YEAR = 'ABCDEFGHJKLMNPRSTVWXY';   // A = 2010 ... Y = 2030 (I, O, Q, U, Z are never used)
  const F150_ENGINE = { 8: ['3.5', 'No'], F: ['5.0', 'No'], 5: ['5.0', 'No'], G: ['3.5', 'Yes'], P: ['2.7', 'Yes'], B: ['3.3', 'No'] };   // F = 5.0 through 2017, 5 = 5.0 from 2018
  function vinBasics(vin) {
    if (!vin || vin.length !== 17) return null;
    const i = VIN_YEAR.indexOf(vin[9]); if (i < 0) return null;
    const year = 2010 + i;
    const f150 = /^1FT/.test(vin) && vin[5] === '1' && /[CE]/.test(vin[6]) && year >= 2015 && year <= 2020;
    const en = f150 ? F150_ENGINE[vin[7]] : null;
    const ok = en && !(en[0] === '3.3' && year < 2018) && !(en[0] === '3.5' && en[1] === 'No' && year > 2017) && !(vin[7] === 'F' && year > 2017) && !(vin[7] === '5' && year < 2018);
    const engine = ok ? en[0] + 'L ' + (en[0] === '5.0' ? 'V8' : 'V6') + (en[1] === 'Yes' ? ' EcoBoost' : '') : '';
    return { year: String(year), make: f150 ? 'FORD' : '', model: f150 ? 'F-150' : '', trim: '', engine, drive: vin[6] === 'E' && f150 ? '4WD' : '', gears: null, trans: '', body: '', cab: '', series: '',
      cyl: ok ? (en[0] === '5.0' ? 8 : 6) : null, turbo: ok ? en[1] : '', local: true, label: [year, f150 ? 'Ford F-150' : '', engine].filter(Boolean).join(' ') };
  }
  async function decodeVin(rec) {
    if (!rec.vin || rec.vin.length !== 17 || !navigator.onLine) return false;
    try {
      // Give up after 10 seconds (a hung request otherwise never ends) and try again shortly
      const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 10000);
      const res = await fetch('https://vpic.nhtsa.dot.gov/api/vehicles/DecodeVinValues/' + rec.vin + '?format=json', { signal: ctl.signal }).finally(() => clearTimeout(tm));
      const j = await res.json(); const v = j.Results && j.Results[0];
      if (!v || !v.ModelYear) { rec.lookup = 'notfound'; if (rec === current) renderVehicle(); return; }
      const eng = [v.DisplacementL ? (+v.DisplacementL).toFixed(1) + 'L' : '', v.EngineCylinders ? 'V' + v.EngineCylinders : '', /diesel/i.test(v.FuelTypePrimary || '') ? 'diesel' : ''].filter(Boolean).join(' ');
      rec.lookup = null; rec.lookupTries = 0;
      rec.decoded = { year: v.ModelYear, make: v.Make, model: v.Model, trim: v.Trim || v.Series || '', engine: eng, drive: v.DriveType || '',
        gears: +v.TransmissionSpeeds || null, trans: v.TransmissionStyle || '', body: v.BodyClass || '', cab: v.BodyCabType || '', series: v.Series || '',
        cyl: +v.EngineCylinders || null, turbo: v.Turbo || '',
        label: [v.ModelYear, titleCase(v.Make), v.Model, v.Trim].filter(Boolean).join(' ') + (eng ? ' \u00b7 ' + eng : '') };
      if (rec === current) { renderVehicle(); if (picked()) { renderScan(); renderEstimate(); suggestName(); renderChecks(); if (isBid()) { renderBid(); renderCall(); } } renderScreen(); }
      updateHist(rec);
      try {
        const rr = await fetch('https://api.nhtsa.gov/recalls/recallsByVehicle?make=' + encodeURIComponent(v.Make) + '&model=' + encodeURIComponent(v.Model) + '&modelYear=' + v.ModelYear);
        const rj = await rr.json();
        rec.recalls = { count: (rj.results || rj.Results || []).length, items: (rj.results || rj.Results || []).slice(0, 8).map((x) => ({ id: x.NHTSACampaignNumber, part: x.Component })) };
        if (rec === current && picked()) renderScan();
        updateHist(rec);
      } catch (e) {}
    } catch (e) { /* offline or NHTSA slow or down: retried shortly, and when signal comes back */
      if (!rec.decoded || rec.decoded.local) {
        rec.lookup = 'waiting'; if (rec === current) renderVehicle();
        rec.lookupTries = (rec.lookupTries || 0) + 1;
        if (rec.lookupTries <= 8) setTimeout(() => { if (rec === current && (!rec.decoded || rec.decoded.local)) decodeVin(rec); }, Math.min(120, 10 * 2 ** (rec.lookupTries - 1)) * 1000);
      }
    }
  }

  /* ---------- steps that start by themselves (modes with autoSteps) ----------
     While nothing runs, read speed and RPM every second or so. Engine running and standing still for 3 reads:
     the idle check starts. Rolling at 5 mph or more: the drive starts. Auction: it finishes by itself after a hard
     pull and the code recheck that follows; otherwise once the truck has been over 15 mph and then sits stopped. The buttons stay for a rerun or a manual start. */
  let watching = false;
  async function watchSteps() {
    if (watching || !M.autoSteps) return; watching = true;
    let still = 0, blind = 0, lowT = 0, offT = 0; const rec = current;
    try {
      while (elm && current === rec && picked() && M.autoSteps && !rec.demo && !rec.finished) {
        await new Promise((r) => setTimeout(r, 1000));
        if (busy || !elm || current !== rec || rec.finished) { still = 0; continue; }
        const v = await OBD.liveSpeedRpm(elm);
        if (busy || current !== rec) continue;
        if (v.rpm == null && v.mph == null) { if (++blind >= 6 && !autoBlind) { autoBlind = true; connLog('Truck isn\u2019t sharing RPM or speed: showing the start buttons'); stageNow(); } continue; }
        blind = 0;
        // Engine shut off after it ran (idle or drive done, or it idled): the scan is finished. It saves and the app
        // closes the scanner link itself, so the unplug that follows doesn't drop a live link (Jan 1: the app died
        // a few seconds after the engine went off, when he unplugged). Starting it again: reconnect and it picks up.
        lastRpm = v.rpm == null ? lastRpm : Math.round(v.rpm);
        if (v.rpm != null && v.rpm > 400) rec.engineRan = true;
        if (rec.engineRan && v.rpm != null && v.rpm < 200 && !(v.mph >= 1)) { offT = offT || Date.now(); if (Date.now() - offT > 3500) { connLog('Engine off after running: finishing the scan'); finishScan('engine'); break; } } else offT = 0;
        if (v.mph != null && v.mph < (M.hardFromMph || 8)) lowT = Date.now();
        if (!rec.idleAssessment && !rec.driveAssessment && !(v.mph >= 5)) stage(v.rpm > 400 ? 'Running idle test' : 'Start the truck', v.rpm > 400 ? 'wait' : 'act', v.rpm > 400 ? '' : 'The idle check starts by itself once it\u2019s running in park.');
        // After End test drive by hand, no drive starts by itself on this truck (Jonathan, Dec 30: "when I press that
        // button, I should be overriding that restart"); Record another test drive (or Resume) is the way back in.
        // Auction: rolling again after a stop carries on the same drive, so the misfire watch keeps going.
        if (v.mph != null && v.mph >= 5 && !rec.handEnded && (!(rec.driveAssessment && rec.hardRuns > 0) || (M.quietDrive && M.checks && M.checks.cruise))) { startDrive({ auto: true, lowAt: lowT }); still = 0; continue; }
        // Idle test not done yet: it runs at any stop with the engine idling (0 mph, under 1,200 RPM; Jonathan, Dec 30),
        // before the drive, or after it at the end of the lane or back in the spot
        if (v.rpm > 400 && v.rpm < 1200 && (v.mph == null || v.mph < 1) && !rec.idleAssessment) { if (++still >= 3) { still = 0; runIdle(idleSecs(), { atStop: !!rec.driveAssessment }); } }
        else still = 0;
      }
    } finally { watching = false; }
  }

  /* ---------- Auction lists (modes/auction-list.js): retail and buy fees, sealed for this phone ---------- */
  const AL = window.LCC_AUCTION_LIST, LIST = P + 'auctionLists', KEYDB = P.replace('.', '') + '-keys';
  let alist = AL ? AL.prune(store.get(LIST, null)) : null, listMsg = '';
  const shortAuction = (a) => String(a || 'auction').replace(/\s*auto auction/i, '').replace(/\s*auction/i, '') || 'auction';
  const listUrl = () => 'https://raw.githubusercontent.com/littlecountrycars/' + (TEST ? 'lcc-vehicle-scan-test' : 'lcc-vehicle-scan') + '/auction-lists/auction-list.json';
  function keyDb() { return new Promise((res, rej) => { const r = indexedDB.open(KEYDB, 1); r.onupgradeneeded = () => r.result.createObjectStore('k'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  async function keyOp(mode, fn) { const db = await keyDb(); return new Promise((res, rej) => { const tx = db.transaction('k', mode), st = tx.objectStore('k'); const q = fn(st); tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error); }); }
  const getPhoneKey = () => keyOp('readonly', (st) => st.get('phone')).catch(() => null);
  function saveList(l) { alist = l && AL.count(l) ? l : null; if (alist) store.set(LIST, alist); else localStorage.removeItem(LIST); renderListStatus(); if (current && current.mode) { applyListed(current); if (isBid()) { renderBid(); renderCall(); } } }
  function listWords() {
    if (!alist || !AL.count(alist)) return '';
    const fmt = (d) => new Date(d + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' });
    return 'Auction list: ' + alist.sales.map((s) => shortAuction(s.auction) + ' ' + (s.sale ? fmt(s.sale) : '') + ' (' + (s.trucks || []).length + ')').join(', ') +
      (alist.updated ? ' \u00b7 updated ' + new Date(alist.updated).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  }
  async function renderListStatus() {
    if (!AL) return;
    const k = await getPhoneKey();
    $('listStatus').textContent = [listWords() || 'No auction list on this phone.', k ? '' : 'This phone isn\u2019t set up yet.', listMsg].filter(Boolean).join(' ');
    $('listSetup').textContent = k ? 'Show this phone\u2019s code' : 'Set up this phone';
    const lw = listWords(); $('listLine').textContent = lw; show($('listLine'), !!lw && M.id === 'auction' && !!M.auctionList);
  }
  // Fetch the sealed list (when there's signal) and open it with this phone's key; the copy on the phone is used with no signal
  let listChecked = 0;
  async function checkList(manual) {
    if (!AL || !(MODES.auction && MODES.auction.auctionList)) return;
    if (!navigator.onLine) { if (manual) { listMsg = 'No signal; using the list already on the phone.'; renderListStatus(); } return; }
    const k = await getPhoneKey(); if (!k) { if (manual) { listMsg = 'Set up this phone first.'; renderListStatus(); } return; }
    listChecked = Date.now();
    // The answer goes in the Settings box itself: a toast sits behind the open Settings window, so a tap that
    // found the same list looked like the button did nothing (Jonathan, Dec 29)
    const btn = $('listCheck'); if (manual) { btn.textContent = 'Checking\u2026'; listMsg = ''; renderListStatus(); }
    try {
      const res = await fetch(listUrl() + '?t=' + Date.now(), { cache: 'no-store' });
      if (res.status === 404) { listMsg = manual ? 'No list waiting.' : ''; renderListStatus(); return; }
      const plain = await AL.open(await res.json(), k.pair, k.code);
      if (!plain) { listMsg = 'The waiting list isn\u2019t sealed for this phone yet.'; renderListStatus(); return; }
      listMsg = manual ? (AL.count(AL.prune(plain)) ? 'Checked just now: this is the newest list.' : 'Checked just now: no vehicles waiting, so the list was cleared.') : '';
      saveList(AL.prune(plain));
    } catch (e) { listMsg = manual ? 'Couldn\u2019t get the list: ' + ((e && e.message) || 'error') : ''; renderListStatus(); }
    finally { if (manual) btn.textContent = 'Check for a new list'; }
  }
  // The truck on screen: is it on the list? Fills the expected sale price with the retail (unless one was typed)
  function applyListed(rec) {
    if (!AL || !rec || !modeOf(rec).auctionList) return;
    const t = AL.find(alist, rec.vin);
    if (!t) { if (rec.listed && rec.salePrice === rec.listed.retail && !rec.priceTyped) rec.salePrice = null; rec.listed = null; }
    else {
      rec.listed = { retail: t.retail, miles: t.miles || null, auction: t.auction, sale: t.sale, lane: t.lane || '', comps: t.comps || null, notes: t.notes || '', fees: t.fees || null };
      if (t.retail && !rec.priceTyped && !(+rec.salePrice && rec.salePrice !== t.retail)) rec.salePrice = t.retail;
      if (t.lane && !rec.stockTyped && !rec.stock) rec.stock = String(t.lane);
    }
    if (rec === current) $('salePrice').value = rec.salePrice || '';
  }
  function renderListed(c) {
    const L = current && current.listed;
    const parts = L ? ['On the ' + shortAuction(L.auction) + (L.sale ? ' ' + new Date(L.sale + 'T12:00:00').toLocaleDateString([], { month: 'short', day: 'numeric' }) : '') + ' list',
      L.lane ? 'lane ' + L.lane : '', 'retail ' + money(L.retail) + (L.comps ? ' from ' + L.comps + ' comps' : '')].filter(Boolean) : [];
    let warn = '';
    if (L && L.miles && current.miles && Math.abs(current.miles - L.miles) > 2500) warn = ' The list says ' + (+L.miles).toLocaleString() + ' mi and the truck says ' + (+current.miles).toLocaleString() + ': check the retail.';
    $('callList').textContent = L ? parts.join(' \u00b7 ') + '.' + warn + (L.notes ? ' ' + L.notes : '') : ''; show($('callList'), !!L);
    const mb = c && c.mb, sum = $('callMath');
    if (mb && M.compact) {
      const bits = [(mb.listed ? 'Retail ' : '') + money(mb.sale), '\u2212 repairs ' + money(mb.recon), '\u2212 profit ' + money(mb.profit)];
      if (mb.superCab) bits.push('\u2212 SuperCab ' + money(mb.superCab));
      if (mb.buyFee != null) bits.push('\u2212 buy fee ' + money(mb.buyFee) + (mb.feeEst ? ' (est.)' : ''));
      if (mb.fees) bits.push('\u2212 fees ' + money(mb.fees));
      sum.textContent = bits.join(' ') + ' = ' + (mb.bid > 0 ? money(mb.bid) : 'none');
    }
    show(sum, !!(mb && M.compact));
  }

  /* ---------- Auction extras ---------- */
  // Read-out (earbuds): the call, the top reasons and the max bid, when they change; step changes too
  let lastSaid = '';
  function say(text) {
    if (!text || !per().speak || !window.speechSynthesis || !M.readOut) return;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; speechSynthesis.speak(u); } catch (e) {}
  }
  function syncSay() { const on = per().speak; $('sayBtn').setAttribute('aria-pressed', on ? 'true' : 'false'); }
  let sayTimer = null;
  function sayCall(c, now, evenBusy) {   // evenBusy: the drive's done signal, said while the misfire watch still runs
    if (!M.readOut || !per().speak || (busy && !evenBusy) || c.held) return;
    const reasons = c.flags.slice().sort((a, b) => (a.sev === 'hard' ? 0 : 1) - (b.sev === 'hard' ? 0 : 1)).slice(0, 2).map((f) => f.title.replace(/\(.*?\)/g, ''));
    const bid = c.mb ? (c.mb.bid > 0 ? 'Max bid ' + money(c.mb.bid) + '.' : 'No max bid.') : '';
    const text = [c.word + '.', reasons.join('. ') + (reasons.length ? '.' : ''), bid].filter(Boolean).join(' ');
    if (text === lastSaid) return;
    clearTimeout(sayTimer); sayTimer = setTimeout(() => { lastSaid = text; say(text); }, now ? 0 : 1500);   // wait for typing to settle
  }
  // Run-sheet photo: a smaller copy kept in this app's own database on the phone, tied to the appraisal
  const PDB = 'lcc-vehicle-scan-photos';
  function photoDb() { return new Promise((res, rej) => { const r = indexedDB.open(PDB, 1); r.onupgradeneeded = () => r.result.createObjectStore('p'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  async function photoOp(mode, fn) { const db = await photoDb(); return new Promise((res, rej) => { const tx = db.transaction('p', mode), st = tx.objectStore('p'); const q = fn(st); tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error); }); }
  async function savePhoto(rec, file) {
    try {
      const img = await createImageBitmap(file), k = Math.min(1, 1100 / Math.max(img.width, img.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      const url = cv.toDataURL('image/jpeg', 0.6);
      await photoOp('readwrite', (st) => st.put(url, rec.id));
      rec.photo = true; showPhoto(rec); toast('Run sheet photo saved with this appraisal.');
    } catch (e) { toast('Couldn\u2019t save the photo: ' + ((e && e.message) || 'unknown error')); }
  }
  async function photoOf(rec) { if (!rec || !rec.photo) return null; try { return await photoOp('readonly', (st) => st.get(rec.id)); } catch (e) { return null; } }
  async function showPhoto(rec) { const el = $('callPhoto'); const url = await photoOf(rec); if (rec !== current) return; el.classList.remove('big'); if (url) el.src = url; show(el, !!url); }
  async function prunePhotos() {
    try { const keep = new Set(store.get(LS.hist, []).map((r) => r.id)); if (current) keep.add(current.id);
      const keys = await photoOp('readonly', (st) => st.getAllKeys()) || []; const gone = keys.filter((k) => !keep.has(k));
      if (gone.length) await photoOp('readwrite', (st) => { gone.forEach((k) => st.delete(k)); return null; }); } catch (e) {}
  }

  // What happened at the lane (Auction): Bought it (what was paid, optional) or Passed. Kept on the phone only.
  function outcomeWords(rec) { const o = rec && rec.outcome; return !o ? '' : o.kind === 'passed' ? 'Passed' : 'Bought' + (o.paid ? ' ' + money(o.paid) : ''); }
  function setOutcome(kind, paid) {
    if (!current) return;
    current.outcome = kind ? { kind, paid: paid || null, at: new Date().toISOString() } : null;
    renderOutcome(); saveHist();
  }
  function renderOutcome() {
    const on = !!(M.outcomes && current && picked()); show($('outcomeBox'), on); if (!on) return;
    const o = current.outcome;
    $('boughtBtn').className = 'btn' + (o && o.kind === 'bought' ? ' dark' : ''); $('passedBtn').className = 'btn' + (o && o.kind === 'passed' ? ' dark' : '');
    $('outcomeText').textContent = o ? outcomeWords(current) + ' \u00b7 ' + new Date(o.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
    show($('outcomeText'), !!o);
    show($('handoffBtn'), !!(M.handoff && o && o.kind === 'bought'));
  }
  /* Hand a bought truck's scan to Check-In (docs/auction-to-checkin.md). Built switched off (handoff: false in
     modes/auction.js) until Dylan answers the two open questions there. Never carries prices, the call or notes. */
  function handoffData(rec) {
    const s = rec.scan || {};
    const ck = modeOf(rec).checks ? modeOf(rec).checks.evaluate(rec) : null;
    return { v: 1, vin: rec.vin, at: rec.at, miles: rec.miles || s.odometerMi || null, label: vehicleLine(rec),
      codes: { stored: s.stored || [], pending: s.pending || [], permanent: s.permanent || [] }, mil: !!(s.status && s.status.mil),
      sinceClearMi: s.distSinceClearMi ?? null,
      findings: rec.assessment.findings.filter((f) => f.level !== 'good').map((f) => f.title),
      idle: rec.idleAssessment ? rec.idleAssessment.findings.filter((f) => f.level !== 'good').map((f) => f.title) : [],
      drive: rec.driveAssessment ? rec.driveAssessment.findings.filter((f) => f.level !== 'good').map((f) => f.title) : [],
      checks: ck ? ck.items.map((it) => it.title) : [] };
  }
  async function shareHandoff(rec) {
    const url = location.origin + location.pathname + '#auctionscan=' + encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(handoffData(rec))))));
    try { if (navigator.share) { await navigator.share({ title: 'Auction scan for check-in', url }); return; } await navigator.clipboard.writeText(url); toast('Link copied. Send it to whoever does the check-in.'); } catch (e) {}
  }
  // Lane list: compare two appraisals side by side
  let comparing = false, pickedForCompare = [];
  function compareTwo(a, b) {
    const row = (label, fa, cls) => '<tr><th>' + esc(label) + '</th>' + [a, b].map((r) => '<td' + (cls ? ' class="' + esc(cls(r) || '') + '"' : '') + '>' + esc(fa(r) == null || fa(r) === '' ? '\u2014' : String(fa(r))) + '</td>').join('') + '</tr>';
    const ck = (r) => { const m = modeOf(r); return m.checks ? m.checks.evaluate(r) : null; };
    const mis = (r) => { const e = ck(r); const it = e && e.items.find((x) => x.id === 'misfire'); return it ? it.title : ''; };
    const tr = (r) => { const e = ck(r); return e && e.trans && e.trans.gears ? e.trans.gears + '-speed' : ''; };
    const codes = (r) => r.assessment.findings.filter((f) => f.code && f.level !== 'good').map((f) => f.code).join(', ') || 'None in view';
    return '<table class="cmp">' + row('Truck', (r) => vehicleLine(r) || r.vin) + row('Lane / run #', (r) => r.stock) +
      row('Call', (r) => r.call && r.call.word, (r) => r.call && r.call.level) + row('Max bid', (r) => r.call && r.call.bid != null ? (r.call.bid > 0 ? money(r.call.bid) : 'None') : '') +
      row('Recon', (r) => money(estTotal(r))) + row('Codes', codes) + row('Misfire', mis) + row('Transmission', tr) +
      row('Test drive', (r) => r.driveAssessment ? (r.driveAssessment.overall === 'good' ? 'Fine' : 'Needs a look') : 'Not done') + '</table>';
  }
  function openCompare(a, b) {
    $('sumTitle').textContent = 'Side by side'; $('sumMeta').textContent = 'Tap Close to go back to the lane list.';
    $('sumBody').innerHTML = compareTwo(a, b);
    ['sumMonday', 'sumSend', 'sumCust', 'sumShare'].forEach((id) => $(id) && show($(id), false));
    sumRec = null; if (!$('sumDlg').open) $('sumDlg').showModal(); $('sumDlg').scrollTop = 0;
  }

  /* ---------- step status bar (modes with stages: true) ----------
     One big line at the bottom of the screen that says what to do right now: key on, start it, idling,
     ready for the drive, driving, park it. tone: wait (black), act (orange), ready (green). */
  function stage(text, tone, sub) {
    const el = $('stageBar'); if (!el) return;
    if (!M.stages || !picked() || !text) { show(el, false); document.body.classList.remove('has-stage'); return; }
    el.className = 'stage ' + (tone || 'wait');
    const tap = !!(M.nextFromBar && /^Done/.test(text) && !busy);
    el.classList.toggle('tap', tap); el.onclick = tap ? nextVehicle : null; el.setAttribute('role', tap ? 'button' : 'status');
    if (tap) sub = (sub ? sub + ' \u00b7 ' : '') + 'Tap here for the next truck';
    if ($('stageText').textContent !== text && !/^Done/.test(text) && !/s left/.test(sub || '')) say(text);   // read-out: each new step once (the call itself is read separately)
    $('stageText').textContent = text; $('stageSub').textContent = sub || ''; show($('stageSub'), !!sub);
    // While a test runs in Auction the live card is at the top and says the same, so the bar stays out of the way,
    // except during the drive: then it's the End test drive button, always on screen (Jonathan, Dec 30: "I have to
    // scroll past this to get to the end test drive button"). After ending by hand it offers Resume for 20 seconds.
    const endBtn = M.autoSteps && driving, resumeBtn = M.autoSteps && !busy && resumeUntil > Date.now();
    // Done: finish and save without (more) driving, whenever a read truck is on screen and nothing's driving
    const doneBtn = !!(M.autoSteps && current && picked() && current.scan && !current.finished && !driving && !resumeBtn && !doneAfterIdle && !/^Finishing/.test(text));
    const sb = $('stageEnd'); if (sb) { show(sb, !!(endBtn || resumeBtn)); sb.textContent = endBtn ? 'End ' + M.driveName.toLowerCase() : 'Resume ' + M.driveName.toLowerCase(); }
    const db = $('stageDone'); if (db) show(db, doneBtn);
    const quiet = !!(M.autoSteps && busy && !endBtn && !doneBtn && !/^Done|dropped|Finishing/i.test(text));
    show(el, !quiet); document.body.classList.toggle('has-stage', !quiet);
  }
  let driving = false, resumeUntil = 0, endedByHand = false;
  // What the bar says when nothing is running, from what's been done so far
  function stageNow() {
    if (M.autoSteps && current && picked() && !busy) setTimeout(watchSteps, 0);
    // Compact: a step that's done shrinks to its result, with a small button to run it again
    $('idleCard').classList.toggle('done', !!(current && current.idleAssessment));
    $('driveCard').classList.toggle('done', !!(current && current.driveAssessment));
    // Auction: while the app is watching for the engine and the roll, the start buttons stay out of the way
    // (shown again when a step is done, for the demo truck, or if the truck won't share RPM or speed)
    const auto = !!(M.autoSteps && current && picked() && !current.demo && elm && !autoBlind);
    show($('idleBtn'), !auto || !!(current && current.idleAssessment));
    if (!busy) show($('driveBtn'), !auto || !!(current && current.driveAssessment));
    if (!current || !M.stages || !picked()) { stage(null); return; }
    if (current.finished && !busy) { const c = isBid() ? theCall(current) : null;
      stage(c ? 'Done: ' + c.word : 'Done', c && c.level === 'good' ? 'ready' : 'wait', 'Scan saved. You can unplug the scanner.'); return; }
    if (!elm && !busy) { stage('Scanner dropped', 'act', reconnectUntil ? 'Looking for it\u2026 What was read so far is saved.' : 'Tap Connect scanner. What was read so far is saved.'); return; }
    if (busy) return;
    const running = current.scan && current.scan.engineRunning;
    if (current.driveAssessment) { const c = isBid() ? theCall(current) : null;
      const noIdle = M.autoSteps && !current.idleAssessment ? 'Idle not checked: stop and let it idle. ' : '';
      if (c && c.held) stage('Done: no hard pull yet', 'wait', noIdle.trim());
      else stage(c ? 'Done: ' + c.word : 'Done', c && c.level === 'good' ? 'ready' : 'wait', M.codesOnTop ? noIdle.trim() : noIdle + (c ? c.why : '')); }
    else if (current.idleAssessment) stage('Ready for ' + M.driveName.toLowerCase(), 'ready', M.autoSteps ? 'Just drive: it starts recording when you roll.' : 'Tap Start ' + M.driveName.toLowerCase() + ' before you roll.');
    else if (current.crankAssessment || running) stage(M.autoSteps ? 'In park: idle check starts by itself' : 'Engine running: run the idle check', 'act', 'Foot off the gas, A/C off.');
    else stage(M.autoSteps ? 'Start the truck' : 'Key on, engine off', 'act', M.autoSteps ? 'The idle check starts by itself once it\u2019s running in park.' : 'Tap Start cranking test, then start the truck.');
  }
  // Checks card (modes with deepChecks): items, some asking a question
  function renderChecks() {
    // Bid modes (Auction): the checks sit in the call card at the top; other modes (Check-In) get their own card
    if (!$('checksCard')) return;
    const on = !!(M.checks && current && picked()), inCall = on && isBid();
    show($('checksBox'), inCall); show($('checksCard'), on && !inCall);
    if (!on) return;
    (inCall ? $('checksBox') : $('checksCard')).appendChild($('checksList'));
    $('checksList').style.marginTop = inCall ? '6px' : ''; // same spacing as before inside the call card
    $(inCall ? 'checksBoxTitle' : 'checksTitle').textContent = M.checksName || 'Checks';
    const ev = M.checks.evaluate(current), ul = $('checksList'); ul.textContent = '';
    // Compact: what needs a look (or a question) first; the fine ones fold into "More checks"; details on tap
    // Auction: only what needs a look or an answer leads; fine and info-only lines fold away (Jonathan, Dec 30: "What's the point of this displaying?")
    const tight = !!M.compact, lead = tight ? ev.items.filter((it) => M.quietDrive ? (it.level === 'problem' || (it.level === 'watch' && !it.ask)) : (it.ask || /problem|watch/.test(it.level) || it.big)) : ev.items;
    const rest = tight ? ev.items.filter((it) => !lead.includes(it)) : [];
    let restUl = null;
    if (rest.length) {
      const fd = document.createElement('details'); fd.className = 'fold';
      const sm = document.createElement('summary'); sm.textContent = 'More checks '; const n = document.createElement('span'); n.className = 'n'; n.textContent = '(' + rest.length + ')'; sm.appendChild(n);
      restUl = document.createElement('ul'); restUl.className = 'findings'; fd.append(sm, restUl);
      const holder = document.createElement('li'); holder.className = 'foldrow'; holder.appendChild(fd); ul._rest = holder;
    }
    for (const it of [...lead, ...rest]) {
      const li = document.createElement('li'); li.className = it.level + (it.big ? ' big' : '');
      const d = document.createElement('div');
      const b = document.createElement('b'); b.textContent = it.title; d.appendChild(b);
      if (it.detail) {
        const sp = document.createElement('span'); sp.textContent = it.detail; d.appendChild(sp);
        if (tight) { sp.className = 'cd'; const w = document.createElement('button'); w.type = 'button'; w.className = 'why'; w.textContent = 'Why'; w.onclick = () => li.classList.toggle('showd'); b.after(w); }
      }
      if (it.ask) {
        const row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '8px';
        const cur = (current.answers || {})[it.id];
        for (const [val, label] of it.ask.options) {
          const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn' + (cur === val && val !== '' ? ' dark' : ''); btn.style.flex = '1'; btn.textContent = label;
          btn.onclick = () => { M.checks.answer(current, it.id, val || null); renderChecks(); after(); };
          row.appendChild(btn);
        }
        d.appendChild(row);
      }
      li.appendChild(d); (rest.includes(it) ? restUl : ul).appendChild(li);
    }
    if (ul._rest) { ul.appendChild(ul._rest); ul._rest = null; }
  }

  /* ---------- battery, idle ---------- */
  function after() { renderEstimate(); if (isBid()) { renderBid(); renderCall(); } renderChecks(); if (M.checks && current) renderFacts(); saveHist(); stageNow(); }
  async function runCrank() {
    if (!elm || busy || !current) return;
    busy = true; setPill(); $('crankBtn').disabled = true;
    show($('crankLive')); show($('crankFindings'), false);
    if (current.demo) { OBD.DEMO_TRUCK.demoRunning = false; OBD.DEMO_TRUCK.crankAt = Date.now(); }
    try {
      const r = await OBD.crankTest(elm, { seconds: 12, onSample: (v, frac) => {
        $('voltNow').textContent = v.toFixed(1); $('crankBar').style.width = Math.min(100, frac * 100) + '%';
        $('crankCue').textContent = frac < 0.45 ? 'Start the truck now' : 'Keep it running';
        stage(frac < 0.45 ? 'Start the truck now' : 'Keep it running\u2026', frac < 0.45 ? 'act' : 'wait', v.toFixed(1) + ' volts');
      } });
      const a = OBD.assessCrank(r);
      current.crank = r; current.crankAssessment = a;
      renderFindings($('crankFindings'), a.findings); show($('crankFindings'));
      current.scan.engineRunning = a.last > 13 || current.scan.engineRunning;
      prepIdle(); after();
    } finally {
      if (current.demo) OBD.DEMO_TRUCK.crankAt = 0;
      busy = false; setPill(); $('crankBtn').disabled = false; $('crankCue').textContent = ''; stageNow();
    }
  }
  const idleSecs = () => M.quick ? 15 : 30;   // Auction and Trade: a quick 15-second idle
  function prepIdle() {
    const running = current.scan.engineRunning, demo = current.demo;
    show($('crankMore'), !(M.autoSteps && !demo));   // Auction hands-free: no cranking test (it needs a tap and a cold start)
    show($('crankBox'), !current.crankAssessment ? !running : true);
    if (!current.crankAssessment) { show($('crankLive'), false); show($('crankFindings'), false); }
    const secs = idleSecs();
    $('idleIntro').textContent = M.autoSteps && !demo && !autoBlind && !current.idleAssessment
      ? 'Starts by itself once the engine is running in park. Takes ' + secs + ' seconds; don\u2019t touch the gas.'
      : running || demo
      ? 'Truck warmed up, in park, A/C and lights off. Takes ' + secs + ' seconds; don\u2019t touch the gas.'
      : 'Start the engine and let it warm up, then run this. It watches the idle for ' + secs + ' seconds and reads the engine\u2019s own misfire counters.';
    $('idleBtn').textContent = 'Run ' + secs + '-second idle check' + (demo && !running ? ' (demo starts the engine)' : '');
  }
  async function runIdle(seconds, opts) {
    seconds = typeof seconds === 'number' ? seconds : 30;
    const atStop = !!(opts && opts.atStop);   // run at a stop in the middle of the drive: it may be in gear, not park
    if (!elm || busy || !current) return;
    busy = true; setPill(); $('idleBtn').disabled = true;
    show($('idleLive')); show($('idleResult'), false); liveTop($('idleCard'));
    let wake = null; try { wake = await navigator.wakeLock.request('screen'); } catch (e) {}
    if (current.demo) OBD.DEMO_TRUCK.demoRunning = true;
    const pts = [];
    try {
      // Jonathan, Dec 30: "running idle test and test drive are plenty": one status line per step, no instructions
      if (M.checks && M.checks.beforeIdle) { stage('Running idle test', 'wait', ''); await M.checks.beforeIdle(current, { elm, OBD }); }
      const r = await OBD.idleCheck(elm, {
        seconds, supported: current.scan.supported, stopIfMoving: !!(M.autoSteps && !current.demo),
        onSample: (rpm, frac) => { pts.push(rpm); $('rpmNow').textContent = Math.round(rpm); $('idleBar').style.width = Math.min(100, frac * 100) + '%'; drawSpark(pts);
          stage('Running idle test', 'wait', Math.max(0, Math.ceil(seconds * (1 - frac))) + ' s left'); }
      });
      if (r.lost) throw new Error('SCANNER_LOST');
      // At a stop mid-drive and it rolled before the idle test finished: drop this try, the next stop runs it again
      if (atStop && r.moved && (r.rpm || []).length < 8) { show($('idleLive'), false); connLog('Rolled before the idle test finished; it runs again at the next stop'); return; }
      if (M.checks && M.checks.afterIdle) M.checks.afterIdle(current, r);
      $('idleBar').style.width = '100%';
      const a = r.moved && (r.rpm || []).length < 8
        ? { overall: 'watch', findings: [{ level: 'watch', title: 'Idle check cut short: it rolled first', detail: 'The test drive took over. Misfire counts are still read after each hard pull.' }], stats: null }
        : OBD.assessIdle(r, { codes: [...(current.scan.stored || []), ...(current.scan.pending || [])] });
      // In gear at a light the idle can sit lower and shake more than in park, so a reading taken there is never a
      // red flag by itself: problems become "look at it" with a note
      if (atStop) { a.atStop = true; a.findings = a.findings.map((f) => f.level === 'problem' ? Object.assign({}, f, { level: 'watch', detail: (f.detail ? f.detail + ' ' : '') + 'Taken at a stop during the drive, maybe in gear; recheck in park.' }) : f);
        if (a.overall === 'problem') a.overall = 'watch'; }
      current.idle = r; current.idleAssessment = a;
      showIdle(a);
      if (M.compact) { show($('idleLive'), false); $('crankMore').open = false; }   // compact: just the result once it's done
      after();
    } catch (e) {
      err($('scanErr'), !transport ? 'The scanner dropped during the idle check. Reconnect and run it again.' : 'Idle check stopped: ' + ((e && e.message) || 'unknown error'));
      show($('idleLive'), false);   // the live RPM would sit frozen on screen
    } finally {
      if (wake) try { wake.release(); } catch (e) {}
      busy = false; setPill(); $('idleBtn').disabled = false; liveTop(null); stageNow();
      if (doneAfterIdle) setTimeout(finishScan, 0);
    }
  }
  /* Whatever is running takes the top of the screen by itself (Auction, Jonathan Dec 30: "I'm scrolling down to look
     for active scan info"): the idle or drive card moves above the call, the codes shrink to one line (tap to open),
     and everything goes back when the test ends. */
  const liveHome = {};
  function liveTop(card) {
    if (!M.autoSteps) return;
    const cc = $('callCard');
    ['idleCard', 'driveCard'].forEach((id) => { const el = $(id); if (liveHome[id] && el.previousSibling !== liveHome[id] && el !== card) liveHome[id].after(el); });
    if (card) {
      if (!liveHome[card.id]) { liveHome[card.id] = document.createComment(card.id); card.before(liveHome[card.id]); }
      cc.before(card); if ($('driveHow')) $('driveHow').open = false;
    }
    cc.classList.toggle('testing', !!card); cc.classList.remove('codesopen');
    if (current && M.codesOnTop) renderCodeBox();
    if (card) window.scrollTo(0, 0);
  }
  function showIdle(a) {
    renderVerdict($('idleVerdict'), a.overall, a.stats ? 'Average idle ' + a.stats.mean + ' RPM over ' + a.stats.samples + ' readings' : '');
    renderFindings($('idleFindings'), a.findings); foldCount('idleMore', 'What the idle found', a.findings.length + (a.findings.length === 1 ? ' item' : ' items'));
    show($('idleResult'));
  }
  function drawSpark(pts) {
    const c = $('spark'), g = c.getContext('2d');
    const W = c.width, H = c.height, pad = 16;
    g.clearRect(0, 0, W, H);
    if (pts.length < 2) return;
    const lo = Math.min(...pts) - 20, hi = Math.max(...pts) + 20;
    const css = getComputedStyle(document.documentElement);
    g.strokeStyle = css.getPropertyValue('--muted').trim() || '#666'; g.lineWidth = 1; g.setLineDash([6, 6]);
    const mean = pts.reduce((a, b) => a + b, 0) / pts.length;
    const y = (v) => H - pad - ((v - lo) / (hi - lo || 1)) * (H - pad * 2);
    g.beginPath(); g.moveTo(0, y(mean)); g.lineTo(W, y(mean)); g.stroke(); g.setLineDash([]);
    g.strokeStyle = '#FF8C00'; g.lineWidth = 4; g.lineJoin = 'round'; g.beginPath();
    pts.forEach((v, i) => { const x = (i / Math.max(pts.length - 1, 1)) * W; i ? g.lineTo(x, y(v)) : g.moveTo(x, y(v)); });
    g.stroke();
  }

  /* ---------- drive ---------- */
  let driveAbort = null, lastDrive = null;
  // (Re)judge the last drive: the VIN tells us the gear count, and the driver says whether it felt like it slipped
  function assessDriveNow() {
    if (!current || !lastDrive || lastDrive.id !== current.id) return;
    const { r, aft } = lastDrive;
    const manual = isManual(current);
    const a = OBD.assessDrive(r, { stored: current.scan.stored, pending: current.scan.pending }, aft,
      { lane: !!M.lane, manual, gears: manual ? null : M.checks ? M.checks.gears(current) : current.decoded && current.decoded.gears, felt: current.driveFelt });
    current.drive = { start: r.start, end: r.end, stats: a.stats, lane: !!M.lane, felt: current.driveFelt || null, rate: r.rate }; current.driveAssessment = a;
    if (M.quietDrive) quietDrive(current, a);
    else {
      renderVerdict($('driveVerdict'), a.overall, a.stats ? a.stats.minutes + ' min, ' + a.stats.miles + ' mi, top ' + a.stats.maxMph + ' mph' : '');
      renderFindings($('driveFindings'), a.findings); show($('driveResult')); foldCount('driveMore', 'What the drive found', a.findings.length + (a.findings.length === 1 ? ' item' : ' items'));
    }
    const flare = a.findings.some((f) => f.flare);
    show($('feltBox'), flare);
    $('feltYes').className = 'btn' + (current.driveFelt === 'yes' ? ' dark' : ''); $('feltNo').className = 'btn' + (current.driveFelt === 'no' ? ' dark' : '');
    after();
  }
  /* Auction drive result (Jonathan, Dec 30): no length, time or top speed on screen (still stored); the box says
     the drive's own result in words that can't be read as a verdict on the truck ("Drive done: ..."), names what
     wasn't checked (hard pull, boost), and shows "Shifts" and "No new codes" with a check mark. Anything else that's
     fine stays off; only problems are listed. */
  function quietDrive(rec, a) {
    const bad = a.findings.filter((f) => f.level === 'problem' || f.level === 'watch');
    const cv = M.checks && M.checks.cruiseVerdict ? M.checks.cruiseVerdict(rec) : null;
    if (cv && cv.flag) bad.unshift({ level: 'watch', title: cv.title, detail: cv.detail });
    const turbo = !!(M.checks && M.checks.turbo && M.checks.turbo(rec)), b = rec.boost || {};
    const turboCode = codeRows(rec).some((r) => causeOf(r.code) === 'Turbo');
    const missing = [];
    if (!(rec.hardRuns > 0)) missing.push('no hard pull from a stop');
    else if (turbo && !b.read) missing.push('boost not checked');
    let level = a.overall, head;
    if (bad.length) head = 'Drive done: ' + bad[0].title.replace(/:.*$/, '').toLowerCase().replace(/^\w/, (x) => x.toUpperCase()) + (bad.length > 1 ? ' (+' + (bad.length - 1) + ' more)' : '');
    else if (missing.length) { head = 'Drive done: ' + missing.join(', '); if (level === 'good') level = 'watch'; }
    else head = 'Drive done: no problems found';
    const el = $('driveVerdict'); el.className = 'verdict ' + level; el.textContent = '';
    const k = document.createElement('span'); k.className = 'kpi'; k.textContent = head; el.appendChild(k);
    const oks = [];
    if (a.findings.some((f) => f.level === 'good' && /^Shifts looked clean|^Small RPM blips/.test(f.title))) oks.push('Shifts \u2705');
    if (a.findings.some((f) => f.level === 'good' && /^No new codes/.test(f.title))) oks.push('No new codes \u2705');
    if (cv && cv.level === 'good') oks.push('No misfires while driving \u2705');
    else if (cv && !cv.checked) oks.push('Misfires: not enough driving to tell');
    // Boost: shown when it matters (a turbo code on the truck) or when it couldn't be read on a turbo truck
    if (turbo && rec.hardRuns > 0) { if (!b.read) oks.push('Boost not read'); else if (turboCode) oks.push('Boost peak ' + b.peakPsi + (b.maxed ? '+' : '') + ' psi'); }
    if (oks.length) { const sub = document.createElement('span'); sub.textContent = oks.join('   '); el.appendChild(sub); }
    renderFindings($('driveFindings'), bad); show($('driveMore'), bad.length > 0);
    foldCount('driveMore', 'What the drive found', bad.length + (bad.length === 1 ? ' item' : ' items'));
    show($('driveResult'));
  }
  // Manual transmission (from the VIN lookup): shift checks and the slip question don't apply
  function isManual(rec) { return /manual|standard/i.test((rec && rec.decoded && rec.decoded.trans) || ''); }
  function felt(ans) { if (!current) return; current.driveFelt = ans; assessDriveNow(); }
  async function startDrive(opts) {
    if (!elm || busy || !current) return;
    const rec = current, auto = !!(opts && opts.auto);
    if (!auto) { rec.handEnded = false; rec.doneSaid = false; }   // Record another test drive: auto start comes back for this truck
    // Rolling again after the drive settled: carry on the same drive (Auction: the whole outing is one drive)
    const prev = auto && M.autoSteps && lastDrive && lastDrive.id === rec.id && lastDrive.r ? lastDrive.r : null, prevS = prev ? prev.samples : [];
    let peak = prevS.reduce((x, s) => Math.max(x, s.mph || 0), 0), stopAt = 0, offAt = 0;   // auto end: over 15 mph, then stopped (6 s, or Auction's driveSettleSecs), or the engine off
    // Hard pull: from under hardFromMph to hardToMph within hardSecs. lowAt starts from the watcher's last slow reading:
    // before Dec 30 it started at 0, so the launch that started the drive (already past 8 mph on the first reading)
    // never counted, which is why the Dec 30 drive to 65 mph didn't finish by itself.
    let lowAt = (opts && opts.lowAt) || 0, armed = true, recheck = false, enough = null, pullAt = 0, idleAt = 0, idleNext = false, coolF = null;   // hard pull: from under hardFromMph to hardToMph within hardSecs
    busy = true; driving = true; endedByHand = false; resumeUntil = 0; setPill(); show($('driveBtn'), false); show($('driveLive')); show($('driveResult'), !!(prev && rec.hardRuns > 0 && rec.driveAssessment)); liveTop(prev && rec.hardRuns > 0 && rec.driveAssessment ? null : $('driveCard'));
    let wake = null; try { wake = await navigator.wakeLock.request('screen'); } catch (e) {}
    if (current.demo) { OBD.DEMO_TRUCK.demoRunning = true; OBD.DEMO_TRUCK.driveAt = Date.now(); }
    driveAbort = new AbortController();
    const t0 = Date.now(); let miles = 0, last = null, finished = false;
    try {
      stage(M.driveName, 'wait', '');
      const t0iso = prev ? prev.start : new Date().toISOString();
      // After each hard pull, once it slows under 25 mph: codes (pending too) and each cylinder's misfire count again,
      // and the call updates while still driving
      // Misfire watch (Auction checks; Jonathan, Dec 30: "i'd like the 20 second check to just keep running in the
      // background"). Each cylinder's misfire counter (Mode 06, this trip) is read once the truck is moving and then
      // every 15 s while it moves, for the whole drive, with or without the idle test. Each reading is kept with the
      // speed and RPM between it and the last one, so a misfire he feels shows which cylinder, how often, and where.
      // A stop closes the stretch (idle time isn't counted as driving). Each read pauses the live readings 1-2 s.
      // How quickly a truck updates these counts isn't known yet: untested on a real truck.
      let mBase = null, mBusy = false, mOff = false;
      const misStep = async (S, last, final) => {
        if (!(M.quietDrive && M.checks && M.checks.cruise) || !elm || mBusy || mOff || !last || last.mph == null) return;
        const moving = last.mph >= 5;
        if (!mBase) {
          if (!moving || final) return;
          mBusy = true; const mis = await OBD.readMisfires(elm); mBusy = false;
          if (mis) mBase = { t: Date.now(), mis }; else { mOff = true; connLog('Misfire check: this truck doesn\u2019t share per-cylinder misfire counts'); }
          return;
        }
        const age = Date.now() - mBase.t;
        if (!moving && !final && age < 5000) { mBase = null; return; }
        if (!(final || !moving || age >= 15000)) return;
        if (final && age < 5000) return;
        mBusy = true; const mis = await OBD.readMisfires(elm); mBusy = false;
        if (!mis) { mBase = null; return; }
        const part = S.filter((x) => x.t >= mBase.t - 500 && x.mph != null);
        const vals = (k) => part.filter((x) => x[k] != null).map((x) => x[k]);
        const avg = (v) => v.length ? Math.round(v.reduce((x, y) => x + y, 0) / v.length) : null;
        const mphs = vals('mph'), rpms = vals('rpm');
        const steadyN = part.filter((x) => x.mph >= 45 && x.mph <= 62 && (x.rpm == null || x.rpm < 2300)).length;
        const w = { t0: new Date(mBase.t).toISOString(), secs: Math.round((Date.now() - mBase.t) / 1000), mph: avg(mphs), mphMin: mphs.length ? Math.round(Math.min(...mphs)) : null, mphMax: mphs.length ? Math.round(Math.max(...mphs)) : null,
          rpm: avg(rpms), rpmMax: rpms.length ? Math.round(Math.max(...rpms)) : null, load: avg(vals('load')), steady: part.length > 0 && steadyN / part.length >= 0.8, d: M.checks.cruiseDelta(mBase.mis, mis), start: mBase.mis, end: mis };
        mBase = moving && !final ? { t: Date.now(), mis } : null;
        if (!w.d) return;
        M.checks.addCruise(rec, w);
        const hit = w.d.filter((x) => x.n);
        connLog('Misfire check: ' + w.secs + ' s at ' + (w.mphMax - w.mphMin > 10 ? w.mphMin + '-' + w.mphMax : w.mph) + ' mph, ' + (w.rpm != null ? w.rpm + ' RPM, ' : '') + (hit.map((x) => 'cyl ' + x.cyl + ' +' + x.n).join(', ') || 'no misfires'));
        if (hit.length && rec.driveAssessment && current === rec && lastDrive && lastDrive.id === rec.id) { assessDriveNow(); renderCall(); }
      };
      const between = async (S) => {
        const last = S[S.length - 1];
        if (last) await misStep(S, last);
        // Recheck once it slows under 25 mph, or (Auction) 5 seconds after the pull, so a quick 0-45 that keeps rolling still finishes
        if (!recheck || !elm || !last || last.mph == null) return;
        if (last.mph > 25 && !(M.autoSteps && M.holdCall && pullAt && last.t - pullAt > 5000)) return;
        recheck = false;
        const rr = { start: t0iso, samples: prevS.concat(S), errors: [], multi: false, rate: null };
        const aft = await OBD.afterDrive(elm);
        rec.afterRead = { at: new Date().toISOString(), stored: aft.stored, pending: aft.pending, raw: aft.raw };
        if (M.checks && M.checks.afterDrive && elm) await M.checks.afterDrive(rec, rr, { elm, OBD });
        if (current !== rec) return;
        rec.driveFelt = rec.driveFelt || null; lastDrive = { id: rec.id, r: rr, aft }; assessDriveNow(); renderCall();
        // Auction: a hard pull and the code and misfire recheck after it is all the drive needs, so it finishes here
        // (Jonathan, Dec 30: "when it has enough for the test drive it should it just complete"). Before, it waited
        // until the truck sat stopped for driveSettleSecs (25 s) or the engine went off.
        // Dec 30 (later): he keeps driving to feel for a misfire, so the drive no longer ends here while the truck moves.
        // The call shows and "Test drive done." is said now; the misfire watch carries on until he stops (6 s), turns
        // the engine off or taps End. A stop ends it; rolling again carries on the same drive.
        if (M.autoSteps && M.holdCall && rec.hardRuns > 0 && driveAbort) {
          enough = { r: rr, aft }; liveTop(null);
          if (M.quietDrive && M.checks && M.checks.cruise && !mOff) stage(M.driveName, 'wait', 'Done \u00b7 still watching for misfires');
          if (!rec.doneSaid) { rec.doneSaid = true; doneSignal(rec); }
          if (!(M.quietDrive && M.checks && M.checks.cruise) || mOff) driveAbort.abort();
        }
      };
      const turbo = !!(M.checks && M.checks.turbo && M.checks.turbo(rec)), sup = new Set(current.scan.supported || []);
      if (turbo && !rec.baroKpa && sup.has(0x33)) { const b = await OBD.readPid(elm, 0x33); if (b) rec.baroKpa = b[0]; }
      const r = await OBD.driveLog(elm, { signal: driveAbort.signal, supported: current.scan.supported, between, always: turbo ? [[0x0b, 'mapKpa', (d) => d[0]]] : [], extras: M.checks && M.checks.driveExtras ? M.checks.driveExtras(current, OBD) : [], onSample: (smp) => {
        if (smp.mph != null) $('mphNow').textContent = Math.round(smp.mph);
        if (M.autoSteps && smp.mph != null) {
          peak = Math.max(peak, smp.mph);
          if (peak >= 15 && smp.mph < 1) { stopAt = stopAt || smp.t; if (smp.t - stopAt > (enough ? 6 : (M.driveSettleSecs || 6)) * 1000 && driveAbort) driveAbort.abort(); } else stopAt = 0;
          if (smp.rpm != null && smp.rpm < 200 && !(smp.mph >= 1)) { offAt = offAt || smp.t; if (smp.t - offAt > 4000 && driveAbort) driveAbort.abort(); } else offAt = 0;   // engine off
          // Idle test not done yet and it's sitting at a stop, engine idling: pause the drive and run it (Dec 30: "Should
          // it recognize I'm idle and run the idle test?"). The drive keeps what it has and carries on when it rolls.
          if (smp.coolantF != null) coolF = smp.coolantF;
          if (M.holdCall && !rec.idleAssessment && smp.mph < 1 && smp.rpm > 400 && smp.rpm < (coolF != null && coolF < 160 ? 1400 : 1200)) { idleAt = idleAt || smp.t; if (smp.t - idleAt > 4000 && driveAbort) { idleNext = true; driveAbort.abort(); } } else idleAt = 0;
        }
        if (M.holdCall && smp.mph != null) {
          if (smp.mph < M.hardFromMph) { lowAt = smp.t; armed = true; }
          else if (armed && lowAt && smp.mph >= M.hardToMph && smp.t - lowAt <= M.hardSecs * 1000) {
            armed = false; rec.hardRuns = (rec.hardRuns || 0) + 1; recheck = true; pullAt = smp.t;
            connLog('Hard pull ' + rec.hardRuns + ': ' + Math.round(smp.mph) + ' mph in ' + Math.round((smp.t - lowAt) / 1000) + ' s');
            stage(M.driveName, 'wait', 'Hard pull recorded');
          }
        }
        if (smp.rpm != null) $('driveRpm').textContent = Math.round(smp.rpm);
        if (last && smp.mph != null && last.mph != null) miles += ((smp.mph + last.mph) / 2) * ((smp.t - last.t) / 3600000);
        if (smp.mph != null) last = smp;
        $('driveSoFar').textContent = Math.floor((Date.now() - t0) / 60000) + ' min \u00b7 ' + miles.toFixed(1) + ' mi';
      } });
      if (current.demo) OBD.DEMO_TRUCK.driveAt = 0;
      if (prev) { r.samples = prevS.concat(r.samples); r.start = prev.start; }
      if (r.lost || !elm) {
        // Scanner dropped on the drive: keep what was recorded and judge it; the after-drive code read waits for the scanner
        r.lost = true; rec.driveFelt = null; lastDrive = { id: rec.id, r, aft: { stored: rec.scan.stored || [], pending: rec.scan.pending || [] } };
        assessDriveNow(); rec.driveLost = r.samples.length;
        connLog('Drive kept with ' + r.samples.length + ' readings after the scanner dropped');
        return;
      }
      if (turbo) boostOf(rec, r.samples);
      if (last) await misStep(r.samples, last, true);   // closes the last stretch
      // Finished on enough (hard pull + recheck just now): those codes are the after-drive read
      let aft = enough && enough.aft;
      if (!aft) {
        $('driveSoFar').textContent = 'Checking for new codes\u2026';
        stage(M.driveName, 'wait', M.stages ? 'Checking for new codes' : '');
        aft = await OBD.afterDrive(elm);
        current.afterRead = { at: new Date().toISOString(), stored: aft.stored, pending: aft.pending, raw: aft.raw };
      }
      if (M.checks && M.checks.afterDrive) await M.checks.afterDrive(current, r, { elm, OBD });
      if (!prev) current.driveFelt = null;
      lastDrive = { id: current.id, r, aft };
      assessDriveNow();
      if (M.autoSteps && M.stages && !idleNext) finished = true;
    } catch (e) {
      err($('scanErr'), !transport ? 'The scanner dropped during the ' + M.driveName.toLowerCase() + '. What it recorded is kept.' : M.driveName + ' stopped: ' + ((e && e.message) || 'unknown error'));
    } finally {
      if (wake) try { wake.release(); } catch (e) {}
      busy = false; driving = false; if (endedByHand) { rec.handEnded = true; resumeUntil = Date.now() + 20000; setTimeout(() => { if (!busy) stageNow(); }, 20500); }
      setPill(); show($('driveLive'), false); show($('driveBtn')); $('driveBtn').textContent = 'Record another ' + M.driveName.toLowerCase(); liveTop(null); if (!idleNext) stageNow();
      if (finished && current === rec && !rec.doneSaid) { rec.doneSaid = true; doneSignal(rec); }
      if (doneAfterIdle && current === rec) setTimeout(finishScan, 0);
      else if (idleNext && current === rec && elm) { connLog('Stopped and idling mid-drive: running the idle test'); setTimeout(() => runIdle(idleSecs(), { atStop: true }), 0); }
    }
  }
  // Peak boost from manifold pressure (PID 0B) over the truck's barometric pressure (PID 33, else 100 kPa). Read
  // through 0B it tops out at 255 kPa, so a very high boost would show as at least that. Untested on a real truck.
  function boostOf(rec, samples) {
    const maps = samples.filter((x) => x.mapKpa != null).map((x) => x.mapKpa);
    const prev = rec.boost || {};
    if (!maps.length) { rec.boost = Object.assign(prev, { read: !!prev.read }); return; }
    const baro = rec.baroKpa || 100, peak = Math.max(...maps);
    const psi = Math.max(0, Math.round((peak - baro) * 0.1450377 * 10) / 10);
    rec.boost = { read: true, peakPsi: Math.max(psi, prev.peakPsi || 0), baroKpa: rec.baroKpa || null, maxed: peak >= 255 };
  }
  // One clear "done" so he doesn't have to look: a buzz, and with read-out on, the words and then the call
  function doneSignal(rec) {
    try { if (navigator.vibrate) navigator.vibrate([150, 80, 150]); } catch (e) {}
    const c = isBid() ? theCall(rec) : null;
    lastSaid = ''; clearTimeout(sayTimer);
    say(M.driveName + ' done.' + (c && c.held ? ' No hard pull was recorded, so no call yet.' : ''));
    if (c && !c.held) setTimeout(() => sayCall(theCall(rec), true, true), 1800);
  }

  /* ---------- estimate / recon cost ---------- */
  const mid = (r) => Math.round(((r[0] + r[1]) / 2) / 10) * 10;
  function suggestedLines(rec) {
    const L = []; const add = (id, label, range, sub) => { if (range && range[1] > 0 && !L.some((x) => x.id === id)) L.push({ id, label, sub: sub || '', range, amount: mid(range) }); };
    const a = rec.assessment;
    const codes = new Set();
    for (const f of a.findings) {
      if (f.code && f.level !== 'good') { const fx = OBD.fixFor(f.code); codes.add(f.code); add('code:' + f.code, f.code + ' ' + OBD.describeCode(f.code), fx.range, fx.parts.join(', ')); }
      // Auction (oldModuleCodesInRecon false): a stored module code that may be old adds no recon line; active codes and airbag faults still do
      const oldOk = modeOf(rec).oldModuleCodesInRecon !== false || /active now/.test(f.title) || (/Airbag/.test(f.module || '') && !modeOf(rec).airbagIsNote);
      if (f.moduleCode && f.level !== 'good' && oldOk && !(modeOf(rec).airbagIsNote && /Airbag/.test(f.module || ''))) { const fx = OBD.moduleFix(f.module); add('mod:' + f.module + ':' + f.moduleCode, f.module + ' ' + f.moduleCode, fx.range, fx.parts.join(', ')); }
    }
    const misfireCode = [...codes].some((c) => /^P03/.test(c));
    // What it costs us, not retail: Walmart or a used battery, cheap parts, our labor
    if (rec.crankAssessment && rec.crankAssessment.findings.some((f) => /battery/i.test(f.title) && f.level !== 'good')) add('battery', 'Battery', [50, 100], 'Walmart or used');
    else if (a.findings.some((f) => /^Battery low/.test(f.title))) add('battery', 'Battery', [50, 100], 'Walmart or used');
    if (rec.idleAssessment) for (const f of rec.idleAssessment.findings) {
      if (f.level === 'good' || f.level === 'info') continue;
      // Only an active misfire or a rough idle earns plugs and coils; occasional misfires are normal
      if (f.level === 'problem' && /Active misfire|Rough idle/i.test(f.title) && !misfireCode) add('tuneup', 'Plugs and coils', /Active misfire on cylinder \d+$/.test(f.title) ? [30, 120] : [100, 350], 'spark plugs, ignition coil');
      if (/lean/i.test(f.title) && !codes.has('P0171') && !codes.has('P0174')) add('vacuum', 'Vacuum leak / MAF cleaning', [20, 150]);
    }
    if (rec.driveAssessment) for (const f of rec.driveAssessment.findings) {
      if (f.level !== 'problem') continue;
      if (f.flare) add('trans', 'Transmission: fluid service, then shop diagnosis', [150, 3500], 'fluid and adaptive relearn first; used transmission if it\u2019s internal');
      if (/wavering/i.test(f.title)) add('tcc', 'Torque converter shudder', [150, 2000], 'fluid service first');
      if (/Ran hot/i.test(f.title)) add('cooling', 'Cooling system', [60, 300], 'thermostat, coolant');
      if (f.code && !codes.has(f.code)) { const fx = OBD.fixFor(f.code); add('code:' + f.code, f.code + ' ' + OBD.describeCode(f.code), fx.range, fx.parts.join(', ')); }
    }
    return L;
  }
  function renderEstimate() {
    if (!current) return;
    const est = current.estimate || (current.estimate = { lines: [], removed: [] });
    const keep = new Map(est.lines.map((l) => [l.id, l]));
    const lines = [];
    for (const l of suggestedLines(current)) { if (est.removed.includes(l.id)) continue; lines.push(keep.has(l.id) ? keep.get(l.id) : l); keep.delete(l.id); }
    for (const l of keep.values()) if (l.manual) lines.push(l);
    est.lines = lines;
    const ul = $('estLines'); ul.textContent = '';
    for (const l of lines) {
      const li = document.createElement('li');
      const lab = document.createElement('span'); lab.textContent = l.label;
      const sm = document.createElement('small'); sm.textContent = l.manual ? 'Added by hand' : 'Our cost $' + l.range[0].toLocaleString() + '\u2013$' + l.range[1].toLocaleString() + (l.sub ? ' \u00b7 ' + l.sub : ''); lab.appendChild(sm);
      const inp = document.createElement('input'); inp.type = 'number'; inp.inputMode = 'numeric'; inp.value = l.amount; inp.setAttribute('aria-label', 'Amount for ' + l.label);
      inp.oninput = () => { l.amount = Math.max(0, +inp.value || 0); totals(); };
      inp.onchange = () => saveHist();
      const x = document.createElement('button'); x.textContent = '\u00d7'; x.setAttribute('aria-label', 'Remove ' + l.label);
      x.onclick = () => { if (!l.manual) est.removed.push(l.id); est.lines = est.lines.filter((y) => y !== l); renderEstimate(); saveHist(); };
      li.append(lab, inp, x); ul.appendChild(li);
    }
    foldCount('estMore', 'Recon lines', est.lines.length + (est.lines.length === 1 ? ' line' : ' lines'));
    totals();
  }
  function estTotal(rec) { return ((rec && rec.estimate && rec.estimate.lines) || []).reduce((s, l) => s + (+l.amount || 0), 0); }
  function totals() {
    $('estTotal').textContent = '$' + estTotal(current).toLocaleString();
    const over = bigTicket(current).any;
    $('estWarn').textContent = over ? M.overThousand : '';
    show($('estWarn'), over);
    if (isBid()) { renderBid(); renderCall(); }
  }
  function addLine() {
    const d = $('estNewDesc').value.trim(), amt = +$('estNewAmt').value || 0;
    if (!d || !current) return;
    current.estimate.lines.push({ id: 'm' + Date.now(), label: d, amount: amt, manual: true, range: [0, 0] });
    $('estNewDesc').value = ''; $('estNewAmt').value = '';
    renderEstimate(); saveHist();
  }

  /* ---------- red flags, the call, max bid / trade offer (Auction and Trade) ---------- */
  function modeOf(rec) { return MODES[rec && rec.mode] || M; }
  // Codes the mode says never to buy (Auction: walkAwayCodes in modes/auction.js)
  function walkAwayCodes(m, codes) {
    const R = m.walkAwayCodes || [], n = (c) => /^P[0-9A-F]{4}$/.test(c) ? parseInt(c.slice(1), 16) : -1;
    return codes.filter((c) => R.some(([a, b]) => n(c) >= n(a) && n(c) <= n(b || a)));
  }
  // SuperCab from the NHTSA VIN lookup: "Super Cab" anywhere, or a Ford with an Extended cab (Ford's name for it)
  function isSuperCab(rec) {
    const d = rec && rec.decoded; if (!d) return false;
    if (/super\s*cab/i.test([d.cab, d.series, d.trim, d.model, d.body].join(' '))) return true;
    return /ford/i.test(d.make || '') && /^extended/i.test(d.cab || '');
  }
  function redFlags(rec) {
    const F = []; const add = (sev, title, detail) => F.push({ sev, title, detail: detail || '' });
    const s = rec.scan || {}, st = s.status;
    const recent = (s.distSinceClearMi != null && s.distSinceClearMi < 60) || (s.warmupsSinceClear != null && s.warmupsSinceClear < 5);
    const notReady = st ? (st.monitors || []).filter((m) => !m.complete) : [];
    if (recent) add(notReady.length >= 2 ? 'hard' : 'soft', 'Codes cleared recently',
      [s.distSinceClearMi != null ? s.distSinceClearMi + ' mi' : '', s.warmupsSinceClear != null ? s.warmupsSinceClear + ' warm-ups' : ''].filter(Boolean).join(', ') + ' since the last reset. Problems may be hidden.');
    if (notReady.length >= 2) add('soft', notReady.length + ' self-tests not finished', notReady.map((m) => m.name).join(', '));
    const dash = rec.milesSource === 'dash' ? rec.miles : null;
    if (dash && s.odometerMi && Math.abs(s.odometerMi - dash) > 1000) add('hard', 'Odometer mismatch', 'Computer says ' + Math.round(s.odometerMi).toLocaleString() + ' mi, dash ' + (+dash).toLocaleString() + ' mi.');
    if (rec.vin && s.vinValid === false) add('soft', 'VIN doesn\u2019t check out', 'Compare the computer VIN to the dash plate and door jamb.');
    if (st && st.mil) add('soft', 'Check engine light is on', '');
    const codes = [...new Set([...(s.stored || []), ...(s.pending || []), ...(s.permanent || [])])];
    // Codes at the top (Auction): a flag about codes names them, so every word about a code points to one on screen
    const m0 = modeOf(rec), named = (t, cs) => m0.codesOnTop ? t.replace(/\bcodes?\b/i, (w) => w + ' ' + cs.join(', ')) : t;
    const never = walkAwayCodes(m0, codes);
    if (never.length) add('hard', named(m0.walkAwayReason || 'Code we don\u2019t buy', never), never.map((c) => c + ' ' + OBD.describeCode(c)).join('; '));
    const trans = codes.filter((c) => /^P0(7|8)/.test(c));
    if (trans.length) add('hard', named('Transmission code' + (trans.length > 1 ? 's' : ''), trans), trans.join(', '));
    const mods = (s.modules && s.modules.modules) || [];
    mods.forEach((m) => {
      if (!m.codes.length) return;
      const mt = (t) => m0.codesOnTop ? t + ': ' + [...new Set(m.codes.map((c) => c.code))].join(', ') : t;
      if (/Airbag/.test(m.name) && modeOf(rec).airbagIsNote) return;   // Auction: a note beside the codes, not a red flag (Jonathan, Dec 28: "we generally sell around those")
      if (/Airbag/.test(m.name)) add('hard', mt('Airbag fault'), m.codes.map((c) => c.code).join(', ') + '. Must be fixed before sale.');
      else if (/Transmission/.test(m.name) && m.codes.some((c) => c.active)) add('hard', mt('Transmission module fault'), m.codes.map((c) => c.code).join(', '));
      else if (/ABS|steering|4x4/i.test(m.name) && m.codes.some((c) => c.active)) add('soft', mt(m.name + ' fault'), m.codes.map((c) => c.code).join(', '));
    });
    const big = codes.filter((c) => OBD.fixFor(c).tier === '$$$' && !/^P0(7|8)/.test(c) && !never.includes(c));
    if (big.length) add('soft', named('Big-ticket code' + (big.length > 1 ? 's' : ''), big), big.map((c) => c + ' ' + OBD.describeCode(c)).join('; '));
    const ia = rec.idleAssessment;
    if (ia) ia.findings.forEach((f) => { if (f.level === 'problem' && /Misfire|Rough|lean|rich/i.test(f.title)) add('soft', f.title, ''); });
    const da = rec.driveAssessment;
    if (da) da.findings.forEach((f) => { if (f.level === 'problem') add(f.flare || /wavering/i.test(f.title) ? 'hard' : 'soft', f.title, ''); });
    if (rec.crankAssessment) rec.crankAssessment.findings.forEach((f) => { if (f.level === 'problem') add('soft', f.title, ''); });
    const mc = modeOf(rec).checks;
    if (mc) mc.evaluate(rec).flags.forEach((f) => add(f.sev, f.title, f.detail));
    F.sort((a, b) => (a.sev === 'hard' ? 0 : 1) - (b.sev === 'hard' ? 0 : 1));
    return F;
  }
  function maxBid(rec) {
    const sale = +rec.salePrice || 0;
    if (!sale) return null;
    const m = modeOf(rec), p = per(m.id);
    const recon = estTotal(rec), profit = p.minProfit, fees = p.fees;
    const superCab = p.superCabOff && m.superCabOff != null && isSuperCab(rec) ? p.superCabOff : 0;
    const payoff = +rec.payoff || 0;
    // On an auction list with the auction's fee scale: the fee depends on the bid, so solve for the bid that fits
    const scale = m.auctionList && rec.listed && rec.listed.fees;
    if (scale) {
      const room = sale - recon - profit - superCab - fees, w = window.LCC_AUCTION_LIST.bidWithFee(room, scale);
      return { sale, recon, profit, superCab, fees, buyFee: w.fee, feeEst: w.est, auction: rec.listed.auction, bid: w.bid, payoff, equity: null, listed: true };
    }
    const bid = sale - recon - profit - superCab - fees;
    return { sale, recon, profit, superCab, fees, bid, payoff, equity: payoff ? bid - payoff : null };
  }
  function theCall(rec) {
    const m = modeOf(rec), words = m.calls || { good: 'Bid', watch: 'Caution', problem: 'Walk away' };
    const flags = redFlags(rec), hard = flags.filter((f) => f.sev === 'hard'), soft = flags.filter((f) => f.sev === 'soft');
    const mb = maxBid(rec), recon = estTotal(rec);
    let level = 'good', why = 'Nothing serious found.';
    if (hard.length) { level = 'problem'; why = hard.map((f) => f.title.replace(/\.$/, '')).join(', ') + '.'; }
    else if (mb && mb.bid <= 0) { level = 'problem'; why = 'Recon and profit eat the whole expected sale price.'; }
    else if (soft.length || recon > 1000) { level = 'watch'; why = (soft.length ? soft.map((f) => f.title).join(', ') + '. ' : '') + (recon > 1000 ? 'About ' + money(recon) + ' in likely recon.' : ''); }
    // Codes beside the call: say why they don't change it
    if (level === 'good' && m.codesInCall && shownCodes(rec)) why += ' The codes ' + (m.codesOnTop ? 'above' : 'below') + ' are priced into recon; none is serious enough to change the call.';
    // Auction: no call until a hard pull under load (Jonathan, Dec 28: misfires and bad shifts show under load, so an
    // early Bid misleads). A serious problem still shows at once.
    // No call yet only while the scanner is live on this truck; a scan that ended (Done, engine off, scanner dropped
    // or the app reopened) gives its call from what was read, noting the missing hard pull (Jan 1: Sarah's trade saved as "Not yet")
    const live = rec === current && !!elm && !rec.finished;
    const noDrive = !!(m.holdCall && !live && !(rec.hardRuns > 0));
    const held = !!(m.holdCall && level !== 'problem' && !(rec.hardRuns > 0) && live);
    // Before the hard pull only what's sure shows (hard flags make it Walk away above); anything less waits for load
    // A turbo code on the truck (stored, pending or still remembered after a clear) shows as Caution until the hard
    // pull: the pull is what checks boost (Jonathan, Dec 30: "green/yellow(caution)/red, then right underneath are the codes")
    const turboCodes = (held || noDrive) && m.codesOnTop ? codeRows(rec).filter((r) => causeOf(r.code) === 'Turbo').map((r) => r.code) : [];
    if (turboCodes.length) { level = 'watch'; why = 'Turbo code ' + turboCodes.join(', ') + ' on this truck. ' + (rec.driveAssessment ? 'No hard pull from a stop to ' + m.hardToMph + '+ mph yet, so boost isn\u2019t checked.' : 'Needs a hard pull from a stop to ' + m.hardToMph + '+ mph to check boost.'); }
    else if (noDrive) why = why + ' No hard pull (' + (rec.finished ? (rec.finishedBy === 'engine off' ? 'engine turned off' : 'finished with Done') : 'scanner off') + '), so shifts and misfires under load weren\u2019t checked.';
    else if (held) { level = 'wait'; why = 'Nothing serious yet. ' + (rec.driveAssessment ? 'Driven, but no hard pull from a stop to ' + m.hardToMph + '+ mph was recorded, so no call yet.' : 'Needs a hard pull from a stop to ' + m.hardToMph + '+ mph.'); }
    // A code the truck still remembers after a clear (permanent, no longer stored) keeps it yellow, even after a good
    // hard pull (Jonathan, Dec 30: "if the code is remembered and not fixed/cleared, it should stay yellow so i'm
    // aware when bidding"). Red rules are unchanged; green only once the truck no longer remembers it.
    let reason = null;
    const kept = m.codesOnTop ? clearedInfo(rec).kept : [];
    if (kept.length && !held && (level === 'good' || level === 'watch')) {
      const b = rec.boost || {}, turboKept = kept.some((c) => causeOf(c) === 'Turbo');
      const keptWhy = kept.map((c) => (causeOf(c) ? causeOf(c) + ' code ' : 'Code ') + c).join(', ') + ' cleared, not proven fixed.' + (turboKept && rec.hardRuns > 0 && b.read ? ' Boost on the hard pull: ' + b.peakPsi + ' psi.' : '');
      if (level === 'good') { level = 'watch'; why = keptWhy; reason = (causeOf(kept[0]) || 'code') + ' code cleared'; } else why = keptWhy + ' ' + why;
    }
    const checked = ['scan'];
    if (rec.idleAssessment) checked.push('idle'); if (rec.driveAssessment) checked.push(m.driveName.toLowerCase()); if (rec.crankAssessment) checked.push('battery');
    return { level, word: level === 'wait' ? 'Not yet' : words[level], why: why.trim(), flags, mb, checked, driveDone: !!rec.driveAssessment, held, m, turbo: turboCodes.length > 0, reason };
  }
  function renderCall() {
    if (!current || !isBid()) return;
    const c = theCall(current); current.call = { word: c.word, level: c.level, bid: c.mb ? c.mb.bid : null };
    $('callCard').className = 'card callcard ' + c.level;
    const w = $('callWord'); w.className = 'word ' + c.level; w.textContent = c.word;
    // The banner says why in a word or two ("Caution: turbo"), from the top reason (Jonathan, Dec 30)
    if ($('callReason')) { const hasCode = (f) => /\b[PCBU][0-9A-F]{4}\b/.test(f.title + ' ' + f.detail) ? 0 : 1;
      const top = c.reason ? { title: c.reason, detail: '' } : c.held ? (c.turbo ? { title: 'Turbo', detail: '' } : null) : [...c.flags].sort((a, b) => ((a.sev === 'hard' ? 0 : 2) + hasCode(a)) - ((b.sev === 'hard' ? 0 : 2) + hasCode(b)))[0];
      const code = top && ((top.title + ' ' + top.detail).match(/\b[PCBU][0-9A-F]{4}\b/) || [])[0];
      const why1 = top ? (code && causeOf(code)) || top.title.replace(/[.:(].*$/, '').replace(/\s+(P|C|B|U)[0-9A-F]{4}.*$/, '').trim() : '';
      $('callReason').textContent = M.codesOnTop && why1 ? why1.toLowerCase() : ''; }
    $('callWho').textContent = [current.decoded ? current.decoded.label : (current.vin || ''), current.stock ? M.stockShort + ' ' + current.stock : ''].filter(Boolean).join(' \u00b7 ');
    $('callWhy').textContent = c.why + (c.held || M.codesOnTop ? '' : ' Checked: ' + c.checked.join(', ') + (c.driveDone ? '.' : '. ' + M.driveName + ' not done yet.')) + (c.level === 'problem' && M.problemNote ? ' ' + M.problemNote : '');
    const ul = $('flags'); ul.textContent = '';
    // Compact: the reasons as one line each (tap for the detail), hard ones first, three shown and a "more" for the rest
    const tight = !!M.compact, fl = c.held ? [] : tight ? [...c.flags].sort((a, b) => (a.sev === 'hard' ? 0 : 1) - (b.sev === 'hard' ? 0 : 1)) : c.flags;
    fl.forEach((f, i) => {
      const li = document.createElement('li'); li.className = f.sev + (tight && i >= 3 ? ' extra' : ''); li.textContent = f.title;
      if (f.detail) { const sp = document.createElement('span'); sp.textContent = f.detail; li.appendChild(sp); if (tight) li.onclick = () => li.classList.toggle('showd'); }
      ul.appendChild(li);
    });
    if (tight && fl.length > 3) {
      const li = document.createElement('li'); li.className = 'morerow';
      const b = document.createElement('button'); b.type = 'button'; b.className = 'why'; b.textContent = '+ ' + (fl.length - 3) + ' more reason' + (fl.length - 3 > 1 ? 's' : '');
      b.onclick = () => { ul.classList.add('all'); li.remove(); }; li.appendChild(b); ul.appendChild(li);
    }
    if (M.codesOnTop && M.compact && picked()) renderCodeBox();
    show($('callBid'), !!c.mb);
    show($('callFees'), !!(M.feesReminder && !per().fees && !(c.mb && c.mb.buyFee != null) && !(current.listed && current.listed.fees)));
    renderListed(c);
    renderOutcome();
    sayCall(c);
    show($('scoutCallBtn'), !!M.scout && !c.mb);
    if (c.mb) $('callBidAmt').textContent = c.mb.bid > 0 ? money(c.mb.bid) : 'None';
    const eq = c.mb && c.mb.equity != null;
    show($('callEquity'), eq);
    if (eq) $('callEquity').textContent = 'Payoff ' + money(c.mb.payoff) + (c.mb.equity >= 0 ? ' \u00b7 customer equity ' + money(c.mb.equity) : ' \u00b7 customer is ' + money(-c.mb.equity) + ' upside down');
    show($('callCard'));
  }
  function renderBid() {
    if (!current || !isBid()) return;
    const el = $('bidMath'); el.textContent = '';
    const mb = maxBid(current);
    const row = (k, v, cls) => { const a = document.createElement('span'); a.textContent = k; const b = document.createElement('span'); b.textContent = v; if (cls) { a.className = cls; b.className = cls; } el.append(a, b); };
    if (!mb) { row('Enter the ' + M.priceLabel.toLowerCase() + ' to get the ' + M.resultName.toLowerCase() + '.', ''); return; }
    row(M.priceLabel, money(mb.sale));
    row(M.estimateName + ' (this vehicle)', '\u2212 ' + money(mb.recon));
    row(M.id === 'trade' ? 'Gross wanted' : 'Minimum profit', '\u2212 ' + money(mb.profit));
    if (mb.superCab) row('SuperCab', '\u2212 ' + money(mb.superCab));
    if (mb.buyFee) row('Buy fee, ' + shortAuction(mb.auction) + (mb.feeEst ? ' (estimate)' : ' (from past bills)'), '\u2212 ' + money(mb.buyFee));
    if (mb.fees) row(mb.buyFee != null ? 'Transport and other fees' : M.feesName, '\u2212 ' + money(mb.fees));
    row(M.resultName, mb.bid > 0 ? money(mb.bid) : 'None', 'tot');
    if (mb.equity != null) { row('Payoff', '\u2212 ' + money(mb.payoff)); row(mb.equity >= 0 ? 'Customer equity' : 'Upside down', money(Math.abs(mb.equity)), 'tot'); }
  }
  let awaitingScout = false;
  function lookupScout() {
    if (current) { current.notes = $('notes').value.trim(); updateHist(current); }
    const vin = current && current.vin;
    if (vin) { try { navigator.clipboard.writeText(vin); } catch (e) {} }
    awaitingScout = !!current;
    show($('scoutHint'), !!current);
    window.open(SCOUT_URL, '_blank', 'noopener');
  }
  // Back from SCOUT: put the cursor where the number goes
  function backFromScout() {
    if (document.visibilityState !== 'visible' || !awaitingScout || !current) return;
    awaitingScout = false;
    show($('sendCard'));
    $('bidBox').scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => { try { $('salePrice').focus(); } catch (e) {} }, 400);
    toast('Type SCOUT\u2019s expected sale price.');
  }
  // A link back from SCOUT can carry the number: ...#vin=1FT...&sale=24500
  function takeFromLink() {
    const q = new URLSearchParams((location.hash || '').replace(/^#/, ''));
    const sale = +String(q.get('sale') || '').replace(/[^0-9.]/g, '');
    if (!sale) return;
    const vin = String(q.get('vin') || '').toUpperCase();
    let rec = current && (!vin || current.vin === vin) ? current : null;
    if (!rec) rec = store.get(LS.hist, []).find((r) => (r.mode || 'checkin') !== 'checkin' && (!vin || r.vin === vin)) || null;
    history.replaceState(null, '', location.pathname + location.search);
    if (!rec) { toast('Got a sale price from SCOUT, but no matching appraisal on this phone.'); return; }
    rec.salePrice = sale;
    loadRecord(rec);
    updateHist(rec);
    if (current.scan) { $('salePrice').value = sale; renderBid(); renderCall(); }
    toast('Expected sale price ' + money(sale) + ' from SCOUT.');
  }

  /* ---------- next vehicle, reopening a saved one ---------- */
  function keepFields() { if (current && current.mode) { current.notes = $('notes').value.trim(); current.salePrice = +$('salePrice').value || current.salePrice || null; current.payoff = +$('payoff').value || null; saveHist(current); } }
  function clearScreen() {
    keepFields();
    current = null; match = null; pickOpen = false; lastDrive = null; autoBlind = false; resumeRec = null;
    ['autoNote', 'idleResult', 'idleLive', 'driveResult', 'driveLive', 'crankLive', 'crankFindings', 'scoutHint', 'feltBox'].forEach((id) => show($(id), false));
    show($('driveBtn')); $('driveBtn').textContent = 'Start ' + M.driveName.toLowerCase();
    $('miles').value = ''; $('stock').value = ''; $('color').value = ''; $('notes').value = ''; $('salePrice').value = ''; $('payoff').value = ''; $('sendMsg').classList.add('hidden'); awaitingScout = false;
    err($('scanErr'), '');
    if (transport && transport.name === 'Demo') { OBD.DEMO_TRUCK.demoRunning = false; OBD.DEMO_TRUCK.driveAt = 0; }
    applyMode(); renderChecks(); stage(null);
  }
  function nextVehicle() {
    if (busy) return;
    const lane = current && current.stock;
    nextLane = M.nextBumpsNumber && /^\d+$/.test(lane || '') ? String(+lane + 1) : '';
    clearScreen();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    toast(transport ? 'Ready. Move the scanner to the next vehicle and tap Read vehicle (or reconnect if it dropped).' : 'Ready for the next vehicle. Plug in the scanner and connect.');
  }
  // Put a saved record back on screen (used by the SCOUT link back)
  function loadRecord(rec) {
    if (busy) return;
    keepFields();
    current = rec; M = modeOf(rec); match = null; pickOpen = false; lastDrive = null;
    applyListed(rec);
    applyMode(); renderVehicle(); renderScan(); prepIdle(); renderEstimate(); renderChecks(); stageNow(); showPhoto(rec);
    if (rec.idleAssessment) showIdle(rec.idleAssessment);
    if (rec.driveAssessment && M.quietDrive) quietDrive(rec, rec.driveAssessment);
    $('notes').value = rec.notes || ''; $('salePrice').value = rec.salePrice || ''; $('payoff').value = rec.payoff || '';
    if (isBid()) { renderBid(); renderCall(); }
    if (isMonday() && !rec.sent) lookupMatch();
    renderScreen();
  }

  /* ---------- lookups that waited for signal ---------- */
  let retrying = false;
  async function retryPending() {
    if (retrying || !navigator.onLine) return;
    retrying = true;
    try {
      for (const rec of store.get(LS.hist, [])) {
        if (rec.vin && rec.vin.length === 17 && !rec.demo && (!rec.decoded || rec.decoded.local || !rec.recalls)) await decodeVin(current && current.id === rec.id ? current : rec);
      }
    } finally { retrying = false; renderHist(); }
  }

  /* ---------- reports ---------- */
  const TAG = { problem: 'PROBLEM', watch: 'WATCH', good: 'OK', info: 'NOTE' };
  function fixHtml(code, rec, moduleName) {
    const fx = moduleName ? OBD.moduleFix(moduleName) : OBD.fixFor(code);
    let h = '<br><i>Likely fix:</i> ' + esc(fx.fix);
    if (fx.tierWord) h += '<br><i>Cost:</i> ' + esc(fx.tier + ' ' + fx.tierWord);
    if (fx.parts.length && modeOf(rec).partsLinks !== false) h += partsHtml(fx.parts, rec);
    return h;
  }
  const li = (f, rec, withFix) => '<li><b>' + TAG[f.level] + ':</b> ' + esc(f.title) + (f.detail ? ' \u2014 ' + esc(f.detail) : '') +
    (withFix ? (f.code ? fixHtml(f.code, rec) : f.moduleCode ? fixHtml(f.moduleCode, rec, f.module) : f.parts ? partsHtml(f.parts, rec) : '') : '') + '</li>';
  // opts.customer: plain summary for a customer (Trade mode): no prices, parts links, flags or our math
  function reportLines(rec, opts) {
    opts = opts || {};
    const m = modeOf(rec), cust = !!opts.customer, L = [];
    const since = !cust && sinceLast(rec); if (since) L.push('<b>' + esc(sinceWords(since)) + '</b>');
    const a = rec.assessment, s = rec.scan;
    if (m.money === 'bid' && !cust) {
      const call = theCall(rec);
      L.push('<b>' + esc(call.word.toUpperCase()) + '</b>' + (call.mb ? ' \u00b7 ' + m.resultName + ' ' + esc(call.mb.bid > 0 ? money(call.mb.bid) : 'none') : '') + (rec.stock ? ' \u00b7 ' + esc(m.stockLabel) + ' ' + esc(rec.stock) : ''));
      if (call.flags.length) L.push('<b>Red flags:</b><ul>' + call.flags.map((f) => '<li>' + esc(f.title) + (f.detail ? ' \u2014 ' + esc(f.detail) : '') + '</li>').join('') + '</ul>');
      if (call.mb) L.push(m.resultName + ' math: sale ' + money(call.mb.sale) + ' \u2212 recon ' + money(call.mb.recon) + ' \u2212 ' + (m.id === 'trade' ? 'gross ' : 'profit ') + money(call.mb.profit) + (call.mb.superCab ? ' \u2212 SuperCab ' + money(call.mb.superCab) : '') + (call.mb.fees ? ' \u2212 ' + esc(m.feesName.toLowerCase()) + ' ' + money(call.mb.fees) : '') + ' = ' + (call.mb.bid > 0 ? money(call.mb.bid) : 'none') +
        (call.mb.equity != null ? '. Payoff ' + money(call.mb.payoff) + ', ' + (call.mb.equity >= 0 ? 'equity ' + money(call.mb.equity) : 'upside down ' + money(-call.mb.equity)) : ''));
    }
    if (m.checks && !cust) { const ev = m.checks.evaluate(rec); if (ev.items.length) L.push('<b>' + esc(m.checksName || 'Checks') + ':</b><ul>' + ev.items.map((it) => '<li>' + esc(it.title) + (it.detail ? ' \u2014 ' + esc(it.detail) : '') + '</li>').join('') + '</ul>'); }
    L.push('<b>' + (cust ? 'Vehicle health check' : m.id === 'checkin' ? 'OBD2 check-in scan' : m.basic ? 'Code read' : 'Scan health') + ': ' + esc(LEVEL_WORD[a.overall]) + '</b>');
    L.push(esc(new Date(rec.at).toLocaleString()) + (rec.tech ? ' \u00b7 ' + esc(rec.tech) : ''));
    if (rec.cleared && rec.cleared.ok && !cust) L.push('<b>Codes cleared</b> ' + esc(new Date(rec.cleared.at).toLocaleString()) + (rec.cleared.codes.length ? ' (' + esc(rec.cleared.codes.join(', ')) + ')' : '') + '. Self-tests reset.');
    const info = [];
    if (rec.vin) info.push('VIN ' + esc(rec.vin));
    if (rec.decoded) info.push(esc(rec.decoded.label));
    if (rec.color) info.push(esc(rec.color));
    if (rec.miles) info.push((rec.milesSource === 'truck' ? 'Truck computer ' : 'Dash ') + (+rec.miles).toLocaleString() + ' mi');
    if (info.length) L.push(info.join(' \u00b7 '));
    const bt = bigTicket(rec);
    if (bt.any && !cust) L.push('<b>' + (m.id === 'checkin' ? 'OVER $1,000' + (bt.codes.length ? ' (' + esc(bt.codes.join(', ')) + ')' : '') + ': Jonathan decides fix, wholesale or sell as-is before work starts.' : 'LIKELY OVER $1,000 IN RECON' + (bt.codes.length ? ' (' + esc(bt.codes.join(', ')) + ')' : '') + '.') + '</b>');
    L.push('<ul>' + a.findings.map((f) => li(f, rec, !cust)).join('') + '</ul>');
    if (rec.crankAssessment) L.push('<b>Cranking test:</b><ul>' + rec.crankAssessment.findings.map((f) => li(f, rec, !cust)).join('') + '</ul>');
    const dn = rec.drive && rec.drive.lane ? 'Test drive' : 'Test drive';
    const basic = !!m.basic;
    if (rec.driveAssessment) {
      const da = rec.driveAssessment;
      L.push('<b>' + dn + ': ' + esc(LEVEL_WORD[da.overall]) + '</b>' + (da.stats ? ' (' + da.stats.minutes + ' min, ' + da.stats.miles + ' mi, top ' + da.stats.maxMph + ' mph)' : ''));
      L.push('<ul>' + da.findings.map((f) => li(f, rec, !cust)).join('') + '</ul>');
      if (rec.drive && rec.drive.felt) L.push('Driver felt slipping on shifts: ' + (rec.drive.felt === 'yes' ? 'yes' : 'no'));
    } else if (!cust && !basic) L.push(m.driveName + ' not recorded in the app.');
    if (rec.estimate && rec.estimate.lines.length && !cust) {
      L.push('<b>' + esc(m.estimateName) + ': $' + estTotal(rec).toLocaleString() + '</b><ul>' + rec.estimate.lines.map((l) => '<li>' + esc(l.label) + ': $' + (+l.amount || 0).toLocaleString() + '</li>').join('') + '</ul>');
    }
    if (rec.idleAssessment) {
      const ia = rec.idleAssessment;
      L.push('<b>Idle &amp; misfire check: ' + esc(LEVEL_WORD[ia.overall]) + '</b>' + (ia.stats ? ' (avg ' + ia.stats.mean + ' RPM, range ' + ia.stats.min + '\u2013' + ia.stats.max + ')' : ''));
      L.push('<ul>' + ia.findings.map((f) => li(f, rec, !cust)).join('') + '</ul>');
      if (rec.idle && rec.idle.misfires && !cust) L.push('Misfire counters by cylinder: ' + rec.idle.misfires.map((x) => x.cyl + ': ' + Math.max(x.avg10 || 0, x.lastTrip || 0)).join(', '));
    } else if (!cust && !basic) L.push('Idle check not run.');
    const extra = [];
    if (s.distSinceClearMi != null) extra.push('Since codes cleared: ' + s.distSinceClearMi + ' mi' + (s.warmupsSinceClear != null ? ', ' + s.warmupsSinceClear + ' warm-ups' : ''));
    if (s.status && s.status.monitors.length) extra.push('Self-tests not finished: ' + (s.status.monitors.filter((x) => !x.complete).map((x) => x.name).join(', ') || 'none'));
    if (rec.recalls) extra.push(rec.recalls.count + ' recall(s) on file for this year/model');
    if (extra.length) L.push(extra.map(esc).join('<br>'));
    if (rec.vin) L.push('<a href="https://www.nhtsa.gov/recalls?vin=' + esc(rec.vin) + '">Check this VIN for open recalls</a>');
    if (rec.notes && !cust) L.push('<b>Notes:</b> ' + esc(rec.notes).replace(/\n/g, '<br>'));
    L.push('<i>Read-only scan ' + (cust ? 'by Little Country Cars' : 'from Vehicle Scan (' + m.label + ' mode)') + '; no codes were cleared.</i>');
    return L.join('<br>');
  }
  function shareText(rec, opts) {
    const html = reportLines(rec, opts).replace(/<br\s*\/?>(?!<ul>)/g, '\n').replace(/<li>/g, '\n\u2022 ').replace(/<\/(ul|li)>/g, '');
    const t = document.createElement('div'); t.innerHTML = html.replace(/<a [^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/g, '$2 ($1)');
    return t.textContent.replace(/\n{3,}/g, '\n\n').trim();
  }
  async function share(rec, opts) {
    rec = rec || current; if (!rec) return;
    opts = opts || {};
    if (rec === current) keepFields(); else saveHist(rec);
    const m = modeOf(rec);
    const what = opts.customer ? 'Vehicle health check' : (m.id === 'trade' ? 'Trade appraisal' : m.id === 'auction' ? 'Appraisal' : m.basic ? 'Code read' : 'Check-in scan');
    const title = what + ': ' + ((rec.decoded && rec.decoded.label) || rec.vin || 'vehicle') + (rec.stock && !opts.customer ? ' (' + m.stockShort + ' ' + rec.stock + ')' : '');
    const text = title + '\n\n' + shareText(rec, opts);
    const msg = $('sendMsg');
    try {
      if (navigator.share) { await navigator.share({ title, text }); return; }
      await navigator.clipboard.writeText(text);
      msg.className = 'notice ok'; msg.textContent = 'Summary copied. Paste it into a text or email.'; show(msg);
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      msg.className = 'notice err'; msg.textContent = 'Couldn\u2019t share. Use Save PDF instead.'; show(msg);
    }
  }

  /* Everything the app saved for one scan, as text to paste into the chat with Claude (Jonathan, Dec 30: he
     couldn't send last night's 2014 Lariat). Codes, raw replies, misfire counts, idle and drive results, auction
     checks and answers. Left out: prices, max bid, payoff, what was paid, the estimate, notes, the photo and any key. */
  function claudeData(rec) {
    const drop = new Set(['salePrice', 'payoff', 'call', 'listed', 'estimate', 'paid', 'outcome', 'notes', 'photo', 'sent', 'tech', 'equity']);
    const out = { app: 'Vehicle Scan test', version: (document.querySelector('meta[name=version]') || {}).content || '', saved: new Date().toISOString() };
    for (const [k, v] of Object.entries(rec)) if (!drop.has(k) && !/price|bid|token|key|cost|fee/i.test(k)) out[k] = v;
    if (rec.call) out.callWord = rec.call.word;
    out.scannerLog = clog.slice(-150);   // the connection log, so a drop or crash can be traced
    return out;
  }
  async function sendToClaude(rec) {
    const r = rec || current; if (!r) return;
    const label = (r.decoded && r.decoded.label) || r.vin || 'vehicle';
    const text = 'Vehicle Scan data for Claude: ' + label + ', ' + new Date(r.at).toLocaleString() + '\n' + JSON.stringify(claudeData(r));
    const msg = $('sumMsg');
    try {
      if (navigator.share) { await navigator.share({ title: 'Vehicle Scan data: ' + label, text }); return; }
      await navigator.clipboard.writeText(text);
      if (msg) { msg.textContent = 'Copied. Paste it into your chat with Claude.'; show(msg); }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      try { await navigator.clipboard.writeText(text); if (msg) { msg.textContent = 'Copied. Paste it into your chat with Claude.'; show(msg); } }
      catch (e2) { if (msg) { msg.textContent = 'Couldn\u2019t share or copy on this phone.'; show(msg); } }
    }
  }

  /* ---------- monday.com: Check-In mode only ---------- */
  async function mq(query, variables) {
    if (!settings.token) throw new Error('NO_TOKEN');
    const res = await fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: settings.token },
      body: JSON.stringify({ query, variables: variables || {} })
    });
    let j = null; try { j = await res.json(); } catch (e) {}
    if (res.status === 401 || res.status === 403) throw new Error('monday.com didn\u2019t accept the token. Check it in Settings.');
    if (!res.ok || !j) throw new Error('monday.com error (' + res.status + ')');
    if (j.errors && j.errors.length) throw new Error(j.errors.map((e) => e.message).join('; '));
    if (j.error_message) throw new Error(j.error_message);
    return j.data;
  }
  const ITEM_FIELDS = 'id name url column_values(ids:["' + COL.stock + '"]){ id text } subitems { id name column_values(ids:["' + SUB.status + '","' + SUB.notes + '","' + SUB.parts + '"]){ id text } }';
  async function findByStock(stock) {
    const d = await mq('query($b:ID!,$v:[String]!){ items_page_by_column_values(board_id:$b, limit:5, columns:[{column_id:"' + COL.stock + '", column_values:$v}]){ items{ ' + ITEM_FIELDS + ' } } }',
      { b: BOARD, v: [stock] });
    return (d.items_page_by_column_values && d.items_page_by_column_values.items) || [];
  }
  async function searchByName(q) {
    const d = await mq('query($b:[ID!]){ boards(ids:$b){ items_page(limit:10, query_params:{rules:[{column_id:"name", compare_value:["' + q.replace(/["\\]/g, '') + '"], operator:contains_text}]}){ items{ ' + ITEM_FIELDS + ' } } } }', { b: [BOARD] });
    return (d.boards && d.boards[0] && d.boards[0].items_page.items) || [];
  }
  async function lookupMatch() {
    if (!isMonday() || !current) return;
    const box = $('matchBox'); match = null; sendMode = 'match';
    show($('newBox'), false); show($('searchBox'), false);
    $('fillSubs').checked = settings.fill;
    $('sendBtn').disabled = true;
    const stock = current.stock;
    if (current.demo) { box.innerHTML = '<span><b>Practice scan.</b> Demo trucks don\u2019t post to monday.com. Connect the real scanner to send.</span>'; $('sendBtn').textContent = 'Send to monday.com'; return; }
    if (!settings.token) { box.innerHTML = '<span>Add your monday.com token (gear at the top) to send this scan to Inventory Recon.</span>'; return; }
    if (!stock) { box.innerHTML = '<span>No VIN came back, so there\u2019s no stock # to match. Type the stock # above, or search the board.</span>'; show($('searchBox')); return; }
    box.innerHTML = '<span class="muted small">Looking up stock # ' + esc(stock) + ' on Inventory Recon\u2026</span>';
    try {
      const items = await findByStock(stock);
      if (items.length === 1) setMatch(items[0], 'Matched by stock #');
      else if (items.length > 1) {
        box.innerHTML = '<span><b>' + items.length + ' vehicles</b> on the board have stock # ' + esc(stock) + '. Pick one:</span>';
        show($('searchBox')); listResults(items);
      } else {
        box.innerHTML = '<span>No vehicle with stock # <b>' + esc(stock) + '</b> on Inventory Recon yet. Send will add it as a new vehicle, or search for it if it\u2019s there under another stock #.</span>';
        sendMode = 'new'; show($('newBox')); show($('searchBox')); suggestName();
        $('sendBtn').disabled = sending; $('sendBtn').textContent = 'Add vehicle & send';
      }
    } catch (e) {
      box.innerHTML = '';
      const s = document.createElement('span'); s.textContent = e.message === 'NO_TOKEN' ? 'Add your monday.com token in Settings.' : 'Couldn\u2019t reach monday.com: ' + e.message + '. The scan is saved on this phone; send it later from Recent scans.';
      box.appendChild(s);
    }
  }
  function setMatch(item, how) {
    match = item; sendMode = 'match';
    const box = $('matchBox'); box.textContent = '';
    const a = document.createElement('span'); a.className = 'muted small'; a.textContent = how;
    const link = document.createElement('a'); link.href = item.url; link.target = '_blank'; link.rel = 'noopener'; link.textContent = item.name;
    const stockTxt = (item.column_values.find((c) => c.id === COL.stock) || {}).text;
    const b = document.createElement('span'); b.className = 'muted small'; b.textContent = 'Stock # ' + (stockTxt || '(blank, will be set to ' + current.stock + ')');
    box.append(a, link, b);
    show($('newBox'), false); show($('searchBox'), false);
    $('sendBtn').disabled = sending; $('sendBtn').textContent = 'Send to monday.com';
  }
  function suggestName() {
    if (!isMonday() || sendMode !== 'new' || !current || $('newName').value) return;
    const d = current.decoded; const miles = current.miles;
    const parts = d ? [d.year, (d.model || '').replace(/-/g, ''), d.trim] : [];
    if (current.color) parts.push(current.color);
    if (miles) parts.push(Math.round(miles / 1000) + 'k');
    $('newName').value = parts.filter(Boolean).join(' ');
  }
  function listResults(items) {
    const ul = $('searchResults'); ul.textContent = '';
    if (!items.length) { const l = document.createElement('li'); l.textContent = 'Nothing found.'; ul.appendChild(l); return; }
    for (const it of items) {
      const l = document.createElement('li');
      const s = document.createElement('span'); s.textContent = it.name;
      const b = document.createElement('button'); b.className = 'btn'; b.textContent = 'Use'; b.style.minHeight = '40px';
      b.onclick = () => setMatch(it, 'Picked from search');
      l.append(s, b); ul.appendChild(l);
    }
  }
  let testArmedAt = 0;
  // One send at a time. A second tap (or a Recent scans Send) while the first is still
  // creating the vehicle used to add the same truck twice (2014 F-150 A15733, 11/11/2026).
  let sending = false;
  async function send(rec, opts = {}) {
    rec = rec || current;
    if (!rec || rec.demo || (rec.mode && rec.mode !== 'checkin')) return;
    if (sending) return;
    const msg = $('sendMsg');
    if (TEST && Date.now() - testArmedAt > 8000) {
      testArmedAt = Date.now();
      msg.className = 'notice err'; show(msg);
      msg.textContent = 'This is the TEST app, but it posts to the real Inventory Recon board. Tap Send again within 8 seconds to send it.';
      return;
    }
    testArmedAt = 0;
    sending = true;
    msg.className = 'notice'; msg.textContent = 'Sending\u2026'; show(msg);
    $('sendBtn').disabled = true;
    try {
      rec.notes = opts.fromHistory ? rec.notes : $('notes').value.trim();
      let item = opts.item || (rec === current ? match : null);
      if (!item) {
        const found = rec.stock ? await findByStock(rec.stock) : [];
        if (found.length === 1) item = found[0];
        else if (found.length > 1) throw new Error('More than one vehicle has stock # ' + rec.stock + '. Open the scan and pick one.');
      }
      if (!item) {
        const name = (rec === current ? $('newName').value.trim() : '') || [rec.decoded && rec.decoded.year, rec.decoded && rec.decoded.model, rec.stock].filter(Boolean).join(' ') || 'Stock ' + rec.stock;
        const cv = {}; cv[COL.stock] = rec.stock; cv[COL.stage] = { label: 'Initial Inspection' }; cv[COL.location] = { label: 'On Site' };
        const d = await mq('mutation($b:ID!,$n:String!,$cv:JSON!){ create_item(board_id:$b, item_name:$n, column_values:$cv){ ' + ITEM_FIELDS + ' } }',
          { b: BOARD, n: name, cv: JSON.stringify(cv) });
        item = d.create_item;
      } else {
        const stockTxt = (item.column_values.find((c) => c.id === COL.stock) || {}).text;
        if (!stockTxt && rec.stock) {
          const cv = {}; cv[COL.stock] = rec.stock;
          await mq('mutation($b:ID!,$i:ID!,$cv:JSON!){ change_multiple_column_values(board_id:$b, item_id:$i, column_values:$cv){ id } }', { b: BOARD, i: item.id, cv: JSON.stringify(cv) });
        }
      }
      await mq('mutation($i:ID!,$body:String!){ create_update(item_id:$i, body:$body){ id } }', { i: item.id, body: reportLines(rec) });
      if (rec.estimate && rec.estimate.lines.length) {
        const cv = {}; cv[COL.estimate] = String(estTotal(rec));
        await mq('mutation($b:ID!,$i:ID!,$cv:JSON!){ change_multiple_column_values(board_id:$b, item_id:$i, column_values:$cv){ id } }', { b: BOARD, i: item.id, cv: JSON.stringify(cv) });
      }
      const fill = opts.fromHistory ? settings.fill : $('fillSubs').checked;
      let filled = 0;
      if (fill && item.subitems && item.subitems.length) {
        const day = new Date(rec.at).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' });
        const findSub = (re) => item.subitems.find((s) => re.test(s.name));
        const cel = findSub(/^walk-around:\s*check engine/i);
        const bat = findSub(/^walk-around:\s*battery/i);
        const s = rec.scan, a = rec.assessment;
        const celFindings = a.findings.filter((f) => /^[PCBU][0-9A-F]{4}|Check engine|cleared recently|self-tests not finished/i.test(f.title) && f.level !== 'good');
        const celOk = !(s.status && s.status.mil) && !celFindings.some((f) => f.level === 'problem') && !(s.stored || []).length && !(s.pending || []).length;
        const updates = [];
        if (cel) {
          const note = 'Scan ' + day + ': ' + (s.status && s.status.mil ? 'light ON. ' : 'light off. ') +
            ((s.stored || []).length ? 'Stored ' + s.stored.join(', ') + '. ' : '') + ((s.pending || []).length ? 'Pending ' + s.pending.join(', ') + '. ' : '') +
            (s.distSinceClearMi != null ? s.distSinceClearMi + ' mi since codes cleared.' : '');
          const codes = codesOf(rec);
          const fixes = codes.map((c) => c + ': ' + OBD.fixFor(c).fix).join('\n');
          const parts = [...new Set(codes.flatMap((c) => OBD.fixFor(c).parts))].join(', ');
          updates.push([cel, celOk ? 'Done' : 'Needs Attention', (note.trim() + (fixes ? '\n' + fixes : '')), parts]);
        }
        const batF = a.findings.find((f) => /Battery|charging|Overcharging/i.test(f.title));
        if (bat && batF) updates.push([bat, batF.level === 'good' ? 'Done' : 'Needs Attention', 'Scan ' + day + ': ' + batF.title + '.']);
        for (const [sub, label, note, parts] of updates) {
          const old = (sub.column_values.find((c) => c.id === SUB.notes) || {}).text || '';
          const cv = {}; cv[SUB.status] = { label }; cv[SUB.notes] = { text: old ? old + '\n' + note : note };
          if (parts) {
            const oldParts = (sub.column_values.find((c) => c.id === SUB.parts) || {}).text || '';
            cv[SUB.parts] = oldParts ? oldParts + ', ' + parts : parts;
          }
          await mq('mutation($b:ID!,$i:ID!,$cv:JSON!){ change_multiple_column_values(board_id:$b, item_id:$i, column_values:$cv){ id } }', { b: SUB_BOARD, i: sub.id, cv: JSON.stringify(cv) });
          filled++;
        }
      }
      const bt = bigTicket(rec);
      if (bt.any && !(rec.sent && rec.sent.flagged)) {
        try {
          await mq('mutation($u:ID!,$t:ID!,$x:String!){ create_notification(user_id:$u, target_id:$t, target_type:Project, text:$x){ text } }',
            { u: JONATHAN, t: item.id, x: 'Check-in scan on ' + item.name + ': Day-1 estimate $' + bt.total.toLocaleString() + (bt.codes.length ? ' (' + bt.codes.join(', ') + ')' : '') + '. Fix, wholesale or sell as-is?' });
          rec.flagged = true;
        } catch (e) { /* notification is a bonus; the update already carries the flag */ }
      }
      rec.sent = { itemId: item.id, url: item.url, name: item.name, at: new Date().toISOString(), flagged: !!rec.flagged };
      saveHist(rec);
      msg.className = 'notice ok'; msg.textContent = '';
      const t = document.createElement('span'); t.textContent = 'Sent to ' + item.name + (filled ? ' and filled in ' + filled + ' walk-around item' + (filled > 1 ? 's' : '') : '') + '. ';
      const l = document.createElement('a'); l.href = item.url; l.target = '_blank'; l.rel = 'noopener'; l.textContent = 'Open in monday.com';
      msg.append(t, l);
      if (rec === current) setMatch(item, 'Sent');
      $('sendBtn').textContent = 'Send again';
    } catch (e) {
      msg.className = 'notice err';
      msg.textContent = e.message === 'NO_TOKEN' ? 'Add your monday.com token in Settings (gear at the top).' : 'Not sent: ' + e.message + '. The scan is saved on this phone; try again from Recent scans.';
      saveHist(rec);
    } finally {
      sending = false;
      $('sendBtn').disabled = false;
      renderHist();
    }
  }
  async function testToken() {
    const prev = settings.token; settings.token = $('token').value.trim();
    $('testMsg').textContent = 'Checking\u2026';
    try {
      const d = await mq('query($b:[ID!]){ me { name } boards(ids:$b){ name } }', { b: [BOARD] });
      $('testMsg').textContent = 'Works: signed in as ' + d.me.name + (d.boards && d.boards[0] ? ', can see ' + d.boards[0].name : ', but can\u2019t see Inventory Recon');
      if (!$('techName').value && d.me.name) $('techName').value = d.me.name.split(' ')[0];
    } catch (e) { $('testMsg').textContent = e.message === 'NO_TOKEN' ? 'Paste a token first.' : e.message; }
    settings.token = prev;
  }

  /* ---------- history (one list on the phone, shown per mode) ---------- */
  function keepRecent(h) {
    const now = Date.now();
    return h.filter((r) => (current && r.id === current.id) || now - new Date(r.at).getTime() < per(r.mode || 'checkin').keepDays * 86400000).slice(0, 500);
  }
  /* Same truck scanned before (same VIN, any mode): the newest earlier scan, and which codes are new or gone */
  const codeSet = (rec) => new Set(((rec && rec.scan) ? [...(rec.scan.stored || []), ...(rec.scan.pending || []), ...(rec.scan.permanent || [])] : []));
  function scansOf(rec) { return rec && rec.vin ? store.get(LS.hist, []).filter((x) => x.vin === rec.vin && x.id !== rec.id && !x.demo === !rec.demo).sort((a, b) => (a.at < b.at ? 1 : -1)) : []; }
  function sinceLast(rec) {
    const prev = scansOf(rec).find((x) => x.at < rec.at); if (!prev) return null;
    const now = codeSet(rec), was = codeSet(prev);
    return { prev, added: [...now].filter((c) => !was.has(c)), gone: [...was].filter((c) => !now.has(c)) };
  }
  function sinceWords(d) {
    if (!d) return '';
    const bits = [];
    if (d.added.length) bits.push('new ' + d.added.join(', '));
    if (d.gone.length) bits.push('gone ' + d.gone.join(', '));
    return 'Scanned before ' + new Date(d.prev.at).toLocaleDateString() + ': ' + (bits.length ? bits.join('; ') : 'same codes');
  }
  function saveHist(rec) {
    rec = rec || current; if (!rec || !rec.mode) return;
    const h = store.get(LS.hist, []).filter((x) => x.id !== rec.id);
    h.unshift(rec);
    let k = keepRecent(h), dropped = 0;
    // Phone storage full: before, the save failed with no word and the scan was lost. Now the oldest saved scans
    // go (never the one on screen) until it fits, and it says so once.
    let saved = store.set(LS.hist, k);
    while (!saved && k.length > 1) { const n = Math.max(1, Math.floor(k.length / 4)); k = k.slice(0, k.length - n); dropped += n; saved = store.set(LS.hist, k); }
    if (!saved) toast('Phone storage is full, so this scan couldn\u2019t be saved. Free up space on the phone.');
    else if (dropped) toast('Phone storage was full, so the ' + dropped + ' oldest saved scan' + (dropped > 1 ? 's were' : ' was') + ' removed to save this one.');
    renderHist();
  }
  function purgeOld() { const h = store.get(LS.hist, []), k = keepRecent(h); if (k.length !== h.length) store.set(LS.hist, k); prunePhotos(); }
  function updateHist(rec) {
    if (!rec) return;
    const h = store.get(LS.hist, []); const i = h.findIndex((x) => x.id === rec.id);
    if (i >= 0) { h[i] = rec; store.set(LS.hist, h); renderHist(); } else if (rec.mode) saveHist(rec);
  }
  const daysWord = (d) => d === 1 ? '1 day' : d + ' days';
  // Start screen: every saved scan, newest first. Inside a mode: that mode's only. Tap one for its summary.
  let histAll = false;
  function renderHist() {
    const on = picked();
    // One row per truck (VIN): the newest scan, with a count and what changed since the one before
    const seen = new Map(), lane = on && M.laneList;
    show($('laneBar'), lane);
    const today = new Date().toDateString(), lvl = { good: 0, watch: 1, problem: 2 };
    let h = store.get(LS.hist, []).filter((r) => r.mode && (!on || r.mode === M.id)).filter((r) => !lane || !$('todayOnly').checked || new Date(r.at).toDateString() === today).filter((r) => {
      if (!r.vin) return true;
      const k = r.vin + (r.demo ? ':demo' : '');
      if (seen.has(k)) { seen.get(k).n++; return false; }
      seen.set(k, { n: 1 }); r._group = seen.get(k); return true;
    });
    // Lane list sorting: best call first (then highest max bid), or by lane / run #
    const srt = lane ? $('histSort').value : 'new';
    if (srt === 'best') h = h.slice().sort((a, b) => (lvl[(a.call || {}).level] ?? 3) - (lvl[(b.call || {}).level] ?? 3) || ((b.call || {}).bid || -1e9) - ((a.call || {}).bid || -1e9));
    else if (srt === 'lane') h = h.slice().sort((a, b) => String(a.stock || '~').localeCompare(String(b.stock || '~'), undefined, { numeric: true }));
    $('hist').classList.toggle('picking', comparing);
    $('histTitle').textContent = on ? 'Recent ' + M.records : 'Recent scans';
    $('keepNote').textContent = on ? 'Kept on this phone for ' + daysWord(per().keepDays) + ', then cleared automatically. Change it in Settings.' : 'Tap one to see its summary. Each kind is kept on this phone for its own number of days.';
    show($('histCard'), h.length > 0);
    // Rows are updated in place (keyed by scan id), so a tap isn't lost when a field saves and the list refreshes
    const ul = $('hist'), old = new Map([...ul.children].map((li) => [li.dataset.id, li])), keep = new Set();
    // Auction: Recent is a closed dropdown showing the latest two; the rest one tap away (Jonathan, Jan 1: "maybe show 1 or 2,
    // but it should definitely be a drop down")
    const fold = !!M.recentFold, lim = fold && !histAll && !comparing && !window.__histAll ? 2 : 60;
    const hf = $('histFold'), wasNo = hf.classList.contains('nofold') || !hf.dataset.set;
    hf.classList.toggle('nofold', !fold); hf.dataset.set = '1';
    if (!fold) hf.open = true; else if (wasNo && !window.__histAll) hf.open = false;   // starts closed whenever the dropdown comes on (the demo test keeps it open)
    $('histCount').textContent = fold ? '(' + h.length + ')' : '';
    h.slice(0, lim).forEach((rec, idx) => {
      const m = modeOf(rec);
      let l = old.get(rec.id);
      if (!l) {
        l = document.createElement('li'); l.dataset.id = rec.id;
        const left = document.createElement('button'); left.type = 'button'; left.className = 'histopen';
        left.append(document.createElement('i'), document.createElement('span'));
        const act = document.createElement('button'); act.className = 'btn histact'; act.style.minHeight = '40px';
        l.append(left, act);
      }
      keep.add(rec.id);
      const left = l.querySelector('.histopen'), act = l.querySelector('.histact');
      left.querySelector('i').className = 'dot ' + ((rec.call && rec.call.level) || rec.assessment.overall);
      let label = vehicleLine(rec) || rec.vin || 'No VIN';
      if (rec.stock && !m.stockFromVin) label += ' \u00b7 ' + m.stockShort + ' ' + rec.stock;
      if (rec.call) label += ' \u00b7 ' + rec.call.word + (rec.call.bid != null ? ' \u00b7 ' + (rec.call.bid > 0 ? money(rec.call.bid) : 'none') : '');
      const pend = rec.vin && !rec.decoded && !rec.demo ? ' \u00b7 lookup waiting for signal' : '';
      const sent = m.id === 'checkin' ? (rec.sent ? ' \u00b7 sent' : rec.demo ? '' : ' \u00b7 not sent') : outcomeWords(rec) ? ' \u00b7 ' + outcomeWords(rec) : '';
      const grp = rec._group && rec._group.n > 1 ? ' \u00b7 ' + rec._group.n + ' scans' + (() => { const d = sinceLast(rec); return d && (d.added.length || d.gone.length) ? ' (' + [d.added.length ? 'new ' + d.added.join(' ') : '', d.gone.length ? 'gone ' + d.gone.join(' ') : ''].filter(Boolean).join(', ') + ')' : ''; })() : '';
      delete rec._group;
      const d0 = new Date(rec.at), when = d0.toDateString() === today ? d0.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d0.toLocaleDateString() + ' ' + d0.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      left.querySelector('span').textContent = (on ? '' : m.label + ' \u00b7 ') + label + ' \u00b7 ' + when + (rec.demo ? ' (demo)' : '') + grp + sent + pend;
      l.classList.toggle('sel', comparing && pickedForCompare.some((x) => x.id === rec.id));
      left.onclick = () => {
        if (!comparing) return openSummary(rec);
        pickedForCompare = pickedForCompare.some((x) => x.id === rec.id) ? pickedForCompare.filter((x) => x.id !== rec.id) : [...pickedForCompare, rec].slice(-2);
        if (pickedForCompare.length === 2) { const [a, b] = pickedForCompare; comparing = false; pickedForCompare = []; $('compareBtn').textContent = 'Compare 2'; renderHist(); openCompare(a, b); } else renderHist();
      };
      const canSend = m.id === 'checkin' && !rec.sent && !rec.demo;
      act.textContent = canSend ? 'Send' : 'Open';
      act.onclick = canSend ? () => send(rec, { fromHistory: true }) : () => openSummary(rec);
      if (ul.children[idx] !== l) ul.insertBefore(l, ul.children[idx] || null);   // move only when the order changed
    });
    for (const [id, li] of old) if (!keep.has(id) && !li.classList.contains('olderrow') && !li.classList.contains('morerow')) li.remove();
    let mrow = ul.querySelector('.morerow');
    if (h.length > lim) {
      if (!mrow) { mrow = document.createElement('li'); mrow.className = 'morerow'; const b = document.createElement('button'); b.type = 'button'; b.className = 'btn link'; b.id = 'moreHist';
        b.onclick = () => { histAll = true; renderHist(); }; mrow.appendChild(b); }
      mrow.firstChild.textContent = 'Show ' + (h.length - lim) + ' more'; ul.appendChild(mrow);
    } else if (mrow) mrow.remove();
    // Today only hides older scans that are still kept: one row to show them (Dec 30: "it's only showing my last 5 scans")
    const hiddenN = lane && $('todayOnly').checked ? store.get(LS.hist, []).filter((r) => r.mode === M.id && new Date(r.at).toDateString() !== today).length : 0;
    let orow = ul.querySelector('.olderrow');
    if (hiddenN && h.length <= lim) {
      if (!orow) { orow = document.createElement('li'); orow.className = 'olderrow'; const b = document.createElement('button'); b.type = 'button'; b.className = 'btn link'; b.id = 'olderBtn';
        b.onclick = () => { $('todayOnly').checked = false; renderHist(); }; orow.appendChild(b); }
      orow.firstChild.textContent = 'Show older scans (' + hiddenN + ')'; ul.appendChild(orow);
    } else if (orow) orow.remove();
    show($('histCard'), h.length > 0 || hiddenN > 0);
  }
  /* Summary page for a saved scan: the same report that's shared or sent to monday.com */
  let sumRec = null;
  function openSummary(rec) {
    sumRec = rec; const m = modeOf(rec);
    $('sumTitle').textContent = vehicleLine(rec) || rec.vin || 'Vehicle';
    $('sumMeta').textContent = m.label + ' · ' + new Date(rec.at).toLocaleString() + (rec.demo ? ' · demo' : '') + (rec.stock ? ' · ' + m.stockLabel + ' ' + rec.stock : '');
    $('sumBody').innerHTML = reportLines(rec);
    show($('sumShare'));
    photoOf(rec).then((url) => { if (url && sumRec === rec) { const im = document.createElement('img'); im.src = url; im.alt = 'Run sheet photo'; im.className = 'callphoto big'; $('sumBody').prepend(im); } });
    const older = scansOf(rec);
    if (older.length) {
      const box = document.createElement('div'); box.className = 'earlier';
      const p = document.createElement('p'); p.className = 'muted small'; p.textContent = 'Earlier scans of this truck:'; box.appendChild(p);
      older.slice(0, 6).forEach((o) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn link'; b.textContent = new Date(o.at).toLocaleString() + ' \u00b7 ' + modeOf(o).label + (o.call ? ' \u00b7 ' + o.call.word : ''); b.onclick = () => openSummary(o); box.appendChild(b); });
      $('sumBody').appendChild(box);
    }
    $('sumBody').querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener'; });
    const mon = $('sumMonday');
    show(mon, !!(rec.sent && rec.sent.url)); if (rec.sent) mon.href = rec.sent.url;
    show($('sumSend'), m.id === 'checkin' && !rec.sent && !rec.demo);
    show($('sumCust'), m.id === 'trade');
    $('sumMsg').textContent = ''; show($('sumMsg'), false);
    if (!$('sumDlg').open) $('sumDlg').showModal();
    $('sumDlg').scrollTop = 0;
  }

  /* ---------- settings ---------- */
  function openSettings() {
    const p = per();
    $('techName').value = settings.name; $('token').value = settings.token; $('fillDefault').checked = settings.fill; $('testMsg').textContent = '';
    $('minProfit').value = p.minProfit; $('feesTransport').value = p.fees || '';
    $('superCabOff').value = p.superCabOff || ''; $('speakSet').checked = p.speak;
    const sel = $('keepDays'); sel.textContent = '';
    const opts = [...new Set([...(M.keepOptions || [M.keepDays]), p.keepDays])].sort((a, b) => a - b);
    for (const d of opts) { const o = document.createElement('option'); o.value = d; o.textContent = daysWord(d) + (d === M.keepDays ? ' (default)' : ''); sel.appendChild(o); }
    sel.value = String(p.keepDays);
    $('settings').showModal();
  }
  function saveSettings() {
    const pm = Object.assign({}, settings.per[M.id]);
    if (isBid()) { pm.minProfit = $('minProfit').value === '' ? M.minProfit : +$('minProfit').value; pm.fees = +$('feesTransport').value || 0; }
    if (M.id === 'auction') { pm.superCabOff = $('superCabOff').value === '' ? (+M.superCabOff || 0) : +$('superCabOff').value; pm.speak = $('speakSet').checked; }
    pm.keepDays = +$('keepDays').value || M.keepDays;
    settings = Object.assign(settings, { name: $('techName').value.trim(), token: $('token').value.trim(), fill: $('fillDefault').checked });
    settings.per[M.id] = pm;
    store.set(LS.settings, settings);
    purgeOld(); renderHist(); updateSetup();
    if (current) { if (isBid()) { renderBid(); renderCall(); } if (isMonday() && !current.sent) lookupMatch(); }
  }
  function updateSetup() {
    const needToken = isMonday() && !settings.token;
    show($('setupCard'), needToken || store.get(LS.port, null) == null);
    $('setupToken').style.opacity = needToken ? 1 : .5;
  }

  /* ---------- wire up ---------- */
  $('connectBtn').onclick = () => connect('serial');
  $('otherBtn').onclick = () => connect('choose');
  $('bleBtn').onclick = () => connect('ble');
  $('demoBtn').onclick = () => connect('demo');
  $('retryBtn').onclick = () => connect(lastKind === 'demo' ? 'serial' : lastKind);
  $('logCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(clog.join('\n')); $('logCopy').textContent = 'Copied'; }
    catch (e) { $('logCopy').textContent = 'Select the text to copy'; }
    setTimeout(() => { $('logCopy').textContent = 'Copy log'; }, 2000);
  };
  $('logClear').onclick = () => { clog.length = 0; $('connLog').textContent = ''; };
  $('disconnectBtn').onclick = disconnect;
  $('rescanBtn').onclick = readVehicle;
  /* Clear codes (test copy): Read codes and Check-In only, two taps, then the codes are read back */
  $('clearBtn').onclick = () => {
    if (!elm || !current) { toast('Connect the scanner first.'); return; }
    if (busy) { toast('Finish the current check first.'); return; }
    show($('clearAsk')); show($('clearMsg'), false);
  };
  $('clearNo').onclick = () => show($('clearAsk'), false);
  $('clearYes').onclick = async () => {
    show($('clearAsk'), false);
    if (!elm || !current || busy || !['codes', 'checkin'].includes(M.id)) return;
    const rec = current, before = [...new Set([...(rec.scan.stored || []), ...(rec.scan.pending || []), ...(rec.scan.permanent || [])])];
    busy = true; setPill(); $('clearBtn').disabled = true; $('clearBtn').textContent = 'Clearing codes\u2026';
    try {
      const r = await OBD.clearCodes(elm);
      Object.assign(rec.scan, { stored: r.stored, pending: r.pending, permanent: r.permanent });
      if (r.status) rec.scan.status = r.status;
      rec.cleared = { at: new Date().toISOString(), ok: r.ok, codes: before };
      rec.assessment = buildAssessment(rec.scan, null, M);
      const left = [...new Set([...r.stored, ...r.pending])];
      const m = $('clearMsg'); m.className = 'notice ' + (r.ok && !left.length ? 'ok' : 'err');
      m.textContent = !r.ok ? 'The truck didn\u2019t accept the clear (' + (r.reply || 'no reply') + '). Turn the engine off, leave the key on, and try again.'
        : left.length ? 'Cleared, but these came right back: ' + left.join(', ') + '. The problem is still there.'
        : 'Codes cleared' + (before.length ? ' (' + before.join(', ') + ')' : '') + '. Self-tests are reset; drive it 50\u2013100 miles before inspection.';
      show(m);
      if (rec === current) renderScan();
      saveHist();
    } finally {
      busy = false; setPill(); $('clearBtn').disabled = false; $('clearBtn').textContent = 'Clear codes\u2026';
    }
  };
  $('salePrice').addEventListener('input', () => { if (current) current.priceTyped = true; });
  if (AL) {
    $('listSetup').onclick = async () => {
      let k = await getPhoneKey();
      if (!k) { const made = await AL.makePhoneKey(); await keyOp('readwrite', (st) => st.put({ pair: made.pair, code: made.code, kid: made.kid, at: new Date().toISOString() }, 'phone')); k = await getPhoneKey(); connLog('Auction lists: this phone set up'); }
      $('listCode').value = k.code; show($('listCodeBox')); renderListStatus();
    };
    $('listCopy').onclick = () => { try { navigator.clipboard.writeText($('listCode').value); $('listCopy').textContent = 'Copied'; setTimeout(() => { $('listCopy').textContent = 'Copy code'; }, 2000); } catch (e) {} };
    $('listCheck').onclick = () => checkList(true);
    $('listLoad').onclick = () => {
      try { const l = AL.parsePaste($('listPaste').value); saveList(AL.prune(AL.merge(alist, l))); $('listPaste').value = ''; listMsg = ''; toast('Pasted list loaded: ' + AL.count(alist || {}) + ' vehicles.'); }
      catch (e) { listMsg = 'Couldn\u2019t read that: ' + e.message; renderListStatus(); }
    };
    $('listClear').onclick = () => { saveList(null); listMsg = 'Cleared from this phone.'; renderListStatus(); };
    window.addEventListener('online', () => checkList(false));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - listChecked > 10 * 60000) checkList(false); });
  }
  $('nextBtn').onclick = nextVehicle; $('nextTop').onclick = nextVehicle;
  $('feltYes').onclick = () => felt('yes'); $('feltNo').onclick = () => felt('no');
  $('sumClose').onclick = () => $('sumDlg').close();
  $('sumShare').onclick = () => { if (sumRec) share(sumRec); };
  $('sumClaude').onclick = () => { if (sumRec) sendToClaude(sumRec); };
  $('sumCust').onclick = () => { if (sumRec) share(sumRec, { customer: true }); };
  $('sumSend').onclick = async () => {
    if (!sumRec) return;
    await send(sumRec, { fromHistory: true });
    $('sumMsg').textContent = $('sendMsg').textContent; show($('sumMsg'), true);
    if (sumRec.sent) { show($('sumSend'), false); show($('sumMonday'), true); $('sumMonday').href = sumRec.sent.url; }
  };
  $('scoutBtn').onclick = lookupScout;
  $('scoutCallBtn').onclick = lookupScout;
  document.addEventListener('visibilitychange', backFromScout);
  window.addEventListener('hashchange', takeFromLink);
  $('salePrice').addEventListener('input', () => { if (current) { current.salePrice = +$('salePrice').value || null; renderBid(); renderCall(); } });
  $('salePrice').addEventListener('change', () => { if (current) updateHist(current); });
  $('payoff').addEventListener('input', () => { if (current) { current.payoff = +$('payoff').value || null; renderBid(); renderCall(); } });
  $('payoff').addEventListener('change', () => { if (current) updateHist(current); });
  window.addEventListener('online', retryPending);
  setInterval(retryPending, 60000);
  $('idleBtn').onclick = () => runIdle(idleSecs());
  // Auction extras: read-out, run-sheet photo, fees reminder, lane list
  $('sayBtn').onclick = () => { const pm = settings.per[M.id] = Object.assign({}, settings.per[M.id]); pm.speak = !per().speak; store.set(LS.settings, settings); syncSay(); if (pm.speak) { lastSaid = ''; if (current && isBid()) sayCall(theCall(current), true); } else if (window.speechSynthesis) speechSynthesis.cancel(); };
  $('photoBtn').onclick = () => $('photoIn').click();
  $('photoIn').onchange = async () => { const f = $('photoIn').files[0]; $('photoIn').value = ''; if (f && current) { await savePhoto(current, f); after(); } };
  $('callPhoto').onclick = () => $('callPhoto').classList.toggle('big');
  $('feesBtn').onclick = openSettings;
  $('boughtBtn').onclick = () => { if (!current) return; show($('paidRow')); $('paidAmt').value = (current.outcome && current.outcome.paid) || ''; $('paidAmt').focus(); setOutcome('bought', current.outcome && current.outcome.paid); };
  $('paidSave').onclick = () => { setOutcome('bought', +$('paidAmt').value || null); show($('paidRow'), false); };
  $('passedBtn').onclick = () => { show($('paidRow'), false); setOutcome(current && current.outcome && current.outcome.kind === 'passed' ? null : 'passed'); };
  $('handoffBtn').onclick = () => { if (current) shareHandoff(current); };
  $('todayOnly').onchange = renderHist; $('histSort').onchange = renderHist;
  $('compareBtn').onclick = () => { comparing = !comparing; pickedForCompare = []; $('compareBtn').textContent = comparing ? 'Cancel compare' : 'Compare 2'; renderHist(); };
  $('crankBtn').onclick = runCrank;
  $('driveBtn').onclick = startDrive;
  $('driveEnd').onclick = () => { if (driveAbort) { endedByHand = true; driveAbort.abort(); } };
  $('stageEnd').onclick = (ev) => { ev.stopPropagation();
    if (driving) { if (driveAbort) { endedByHand = true; driveAbort.abort(); } }
    else if (resumeUntil > Date.now() && current) { resumeUntil = 0; current.handEnded = false; startDrive({ auto: true }); } };
  $('stageDone').onclick = (ev) => { ev.stopPropagation(); finishScan(); };
  $('estAdd').onclick = addLine;
  $('shareBtn').onclick = () => share(current);
  $('custBtn').onclick = () => share(current, { customer: true });
  $('sendBtn').onclick = () => send(current, sendMode === 'match' && match ? { item: match } : {});
  $('printBtn').onclick = $('printBtnM').onclick = () => { keepFields(); window.print(); };
  $('searchBtn').onclick = async () => {
    const q = $('searchQ').value.trim(); if (!q) return;
    try { listResults(await searchByName(q)); } catch (e) { listResults([]); }
  };
  $('miles').addEventListener('change', () => { if (current) { current.miles = +$('miles').value || null; current.milesSource = 'dash'; renderVehicle(); if (picked()) { renderScan(); renderCall(); suggestName(); updateHist(current); } } });
  $('stock').addEventListener('change', () => { if (current) { current.stock = $('stock').value.trim().toUpperCase(); current.stockTyped = true; $('stock').value = current.stock; saveHist(); if (picked() && isMonday()) lookupMatch(); } });
  $('color').addEventListener('change', () => { if (current) { current.color = titleCase($('color').value.trim()); $('color').value = current.color; renderVehicle(); if (picked()) { if (isBid()) renderCall(); updateHist(current); } renderScreen(); } });
  $('settingsBtn').onclick = openSettings;
  $('settings').addEventListener('close', saveSettings);
  $('testBtn').onclick = testToken;
  $('modeBtn').onclick = openPick;
  $('clearHist').onclick = () => {
    const on = picked();
    if (!confirm('Delete ' + (on ? 'the ' + M.records : 'all scans') + ' saved on this phone? Anything already sent stays in monday.com.')) return;
    store.set(LS.hist, on ? store.get(LS.hist, []).filter((r) => r.mode !== M.id) : []); renderHist();
  };

  const sm = supportMsg(); if (sm) err($('connectErr'), sm);
  if (!('bluetooth' in navigator)) show($('bleBtn'), false);
  { const el = $('connLog'); if (el) el.textContent = clog.join('\n'); }   // the saved log shows at once, before any new line
  purgeOld(); setPill(); applyMode(); takeFromLink(); setTimeout(retryPending, 3000);
  // Reopened within 30 minutes of an unfinished scan (the app closed or died mid-appraisal): that scan comes back on
  // screen with its call from what was read; plugging the scanner into the same truck carries on with it
  if (startResume && !startResume.finished && startResume.scan && startResume.scan.at && !current && Date.now() - new Date(startResume.at).getTime() < 30 * 60000) {
    try { loadRecord(startResume); renderScreen(); toast('Picked up your last scan. Plug the scanner in to carry on.'); } catch (e) { connLog('Couldn\u2019t reopen the last scan: ' + ((e && e.message) || e)); } }
  if (AL) { if (alist && !AL.count(alist)) saveList(null); renderListStatus(); setTimeout(() => checkList(false), 1500); }
  { const linkMode = new URLSearchParams(location.search).get('mode'), next = MODES[linkMode] ? linkMode : store.get(LS.mode, '');
    if (MODES[next] && MODES[next].autoConnect) setTimeout(() => autoConnect(60000), 300); }
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
