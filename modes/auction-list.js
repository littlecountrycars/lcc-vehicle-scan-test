/* Auction lists. Owner: Jonathan. Auction mode only.
   Before a sale, Claude pulls DealerCenter Market Data retail for the trucks Jonathan picked from the run list and
   sends it to this phone with the auction's buy fee scale. The night before, Jonathan says "I'm going to the sale
   tomorrow, look at these vehicles"; nothing to carry to the phone.

   How it stays private while the app and its repo are public:
   - Each phone makes its own key pair once (Settings > Auction lists > Set up this phone). The private half never
     leaves the phone (kept by the browser, not readable even by this app's code). The public half is a "phone code"
     that's safe to share; it sits in lists/phones.json.
   - Claude seals the list for those phone codes (tools/auction-list.mjs) and pushes the sealed file to the
     auction-lists branch. Only a phone holding a matching private key can open it. The repo, the page and anyone
     who reads the sealed file see only scrambled bytes; there's no shared password anywhere.
   - The opened list is kept on the phone for no-signal use, and dropped a week after its sale date, or with
     Clear in Settings. A sealed file with no sales clears every phone's copy next time it checks.
   Sealing: ECDH P-256 with a one-time key per phone, HKDF-SHA-256, AES-GCM-256 (Web Crypto, in the browser and Node).

   Plain list (what Claude seals; also what Paste takes): see /mnt/project-files/vehicle-scan/Auction list layout.md
     { "updated": ISO time, "sales": [ { "auction": "Lincoln Auto Auction", "sale": "2026-12-30",
         "fees": { "bands": [[0, 290], [2500, 300], ...], "addOn": 45, "source": "...", "estimated": [[11000, 11999], [14000, null]] },
         "trucks": [ { "vin": "...", "miles": 120000, "retail": 14000, "lane": "12", "comps": 13, "notes": "" } ] } ] } */
(function (root) {
  const C = (root.crypto && root.crypto.subtle) ? root.crypto : require('crypto').webcrypto;
  const S = C.subtle;
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = (buf) => { const b = new Uint8Array(buf); let s = ''; for (const x of b) s += String.fromCharCode(x); return (typeof btoa === 'function' ? btoa(s) : Buffer.from(s, 'binary').toString('base64')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64 = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const bin = typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('binary'); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
  const INFO = enc.encode('lcc-auction-list v1');
  const ECDH = { name: 'ECDH', namedCurve: 'P-256' };

  async function kidOf(raw) { return Array.from(new Uint8Array(await S.digest('SHA-256', raw))).slice(0, 8).map((x) => x.toString(16).padStart(2, '0')).join(''); }
  async function wrapKey(shared, salt, usage) {
    const k = await S.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
    return S.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: INFO }, k, { name: 'AES-GCM', length: 256 }, false, [usage]);
  }
  // A new key pair for this phone. Returns { pair, code }: keep pair (private half can't be read out), share code.
  async function makePhoneKey() {
    const pair = await S.generateKey(ECDH, false, ['deriveBits']);
    const raw = await S.exportKey('raw', pair.publicKey);
    return { pair, code: b64(raw), kid: await kidOf(raw) };
  }
  // Seal a plain list for one or more phone codes
  async function seal(list, codes) {
    const ck = C.getRandomValues(new Uint8Array(32)), iv = C.getRandomValues(new Uint8Array(12));
    const dataKey = await S.importKey('raw', ck, 'AES-GCM', false, ['encrypt']);
    const data = await S.encrypt({ name: 'AES-GCM', iv }, dataKey, enc.encode(JSON.stringify(list)));
    const recipients = [];
    for (const code of codes) {
      const raw = unb64(code), pub = await S.importKey('raw', raw, ECDH, false, []);
      const eph = await S.generateKey(ECDH, true, ['deriveBits']);
      const epk = new Uint8Array(await S.exportKey('raw', eph.publicKey));
      const shared = await S.deriveBits({ name: 'ECDH', public: pub }, eph.privateKey, 256);
      const wk = await wrapKey(shared, epk, 'encrypt'), wiv = C.getRandomValues(new Uint8Array(12));
      recipients.push({ kid: await kidOf(raw), epk: b64(epk), iv: b64(wiv), key: b64(await S.encrypt({ name: 'AES-GCM', iv: wiv }, wk, ck)) });
    }
    return { v: 1, updated: list.updated || new Date().toISOString(), recipients, iv: b64(iv), data: b64(data) };
  }
  // Open a sealed file with this phone's key. Returns the plain list, or null when it isn't sealed for this phone.
  async function open(file, pair, code) {
    if (!file || file.v !== 1) throw new Error('Not an auction list file');
    const kid = await kidOf(unb64(code)), r = (file.recipients || []).find((x) => x.kid === kid);
    if (!r) return null;
    const epk = unb64(r.epk), pub = await S.importKey('raw', epk, ECDH, false, []);
    const shared = await S.deriveBits({ name: 'ECDH', public: pub }, pair.privateKey, 256);
    const wk = await wrapKey(shared, epk, 'decrypt');
    const ck = await S.decrypt({ name: 'AES-GCM', iv: unb64(r.iv) }, wk, unb64(r.key));
    const dataKey = await S.importKey('raw', ck, 'AES-GCM', false, ['decrypt']);
    return JSON.parse(dec.decode(await S.decrypt({ name: 'AES-GCM', iv: unb64(file.iv) }, dataKey, unb64(file.data))));
  }

  /* ---------- the list itself ---------- */
  const DAY = 86400000;
  const vinOk = (v) => /^[A-HJ-NPR-Z0-9]{17}$/.test(String(v || '').toUpperCase());
  // Keep sales until a week after the sale date (Jonathan: "make sure that log gets cleared out occasionally")
  function prune(list, now) {
    now = now || Date.now();
    const sales = ((list && list.sales) || []).filter((s) => !s.sale || new Date(s.sale + 'T23:59:59').getTime() + 7 * DAY >= now);
    return { updated: (list && list.updated) || null, sales };
  }
  function count(list) { return ((list && list.sales) || []).reduce((n, s) => n + ((s.trucks || []).length), 0); }
  // The truck on the list for a VIN (exact, or the last 8 when the scanner's VIN read is partial)
  function find(list, vin) {
    vin = String(vin || '').toUpperCase(); if (vin.length < 8) return null;
    for (const s of (list && list.sales) || []) for (const t of s.trucks || []) {
      const tv = String(t.vin || '').toUpperCase();
      if (tv === vin || (tv.length === 17 && tv.slice(-8) === vin.slice(-8))) return { ...t, auction: s.auction, sale: s.sale, fees: s.fees || null };
    }
    return null;
  }
  // Buy fee for a price from the auction's scale: the fee of the highest band at or below the price, plus add-ons.
  // est: the price falls in a band marked estimated (no bill behind it).
  function feeAt(fees, price) {
    if (!fees || !(fees.bands || []).length) return null;
    const bands = [...fees.bands].sort((a, b) => a[0] - b[0]);
    let f = bands[0][1]; for (const [from, fee] of bands) if (price >= from) f = fee;
    const est = (fees.estimated || []).some(([a, b]) => price >= a && (b == null || price <= b));
    return { fee: f + (+fees.addOn || 0), est };
  }
  /* The most to bid when the fee depends on the bid: the highest bid (in $25 steps, auction increments) where
     bid + fee(bid) still fits under the room left (retail - repairs - profit - SuperCab). */
  function bidWithFee(room, fees) {
    if (!(room > 0)) return { bid: Math.floor(room), fee: 0, est: false };
    let bid = Math.floor(room / 25) * 25;
    for (let i = 0; i < 400 && bid > 0; i++) { const f = feeAt(fees, bid); if (bid + f.fee <= room) return { bid, fee: f.fee, est: f.est }; bid -= 25; }
    return { bid: 0, fee: 0, est: false };
  }
  // Paste: the plain JSON list, or CSV with a header row (vin, miles, retail, then any of lane, comps, notes, auction, sale)
  function parsePaste(text, defaults) {
    text = String(text || '').trim(); if (!text) throw new Error('Nothing pasted');
    if (/^[{[]/.test(text)) { const j = JSON.parse(text); return Array.isArray(j) ? { updated: new Date().toISOString(), sales: [{ ...(defaults || {}), trucks: j }] } : j; }
    const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map(splitCsv);
    const head = rows.shift().map((h) => h.toLowerCase().replace(/[^a-z_]/g, ''));
    const at = (k) => head.indexOf(k);
    if (at('vin') < 0 || at('retail') < 0) throw new Error('The first line needs at least vin and retail');
    const sales = {};
    for (const r of rows) {
      const get = (k) => (at(k) >= 0 ? (r[at(k)] || '').trim() : '');
      if (!vinOk(get('vin'))) continue;
      const auction = get('auction') || (defaults && defaults.auction) || 'Auction', sale = get('sale') || get('sale_date') || (defaults && defaults.sale) || '';
      const key = auction + '|' + sale; sales[key] = sales[key] || { auction, sale, fees: (defaults && defaults.fees) || null, trucks: [] };
      sales[key].trucks.push({ vin: get('vin').toUpperCase(), miles: +get('miles').replace(/[^0-9]/g, '') || null, retail: +get('retail').replace(/[^0-9.]/g, '') || null, lane: get('lane'), comps: +get('comps') || null, notes: get('notes') });
    }
    return { updated: new Date().toISOString(), sales: Object.values(sales) };
  }
  function splitCsv(line) { const out = []; let cur = '', q = false; for (const ch of line) { if (ch === '"') q = !q; else if ((ch === ',' || ch === '\t') && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; }
  // Merge a new list over the old: a sale in the new list replaces the same auction + date; others are kept
  function merge(old, add) {
    const map = new Map(((old && old.sales) || []).map((s) => [s.auction + '|' + s.sale, s]));
    for (const s of (add && add.sales) || []) map.set(s.auction + '|' + s.sale, s);
    return { updated: (add && add.updated) || new Date().toISOString(), sales: [...map.values()] };
  }

  const AL = { makePhoneKey, seal, open, kidOf, prune, count, find, feeAt, bidWithFee, parsePaste, merge, b64, unb64 };
  if (typeof module !== 'undefined' && module.exports) module.exports = AL; else root.LCC_AUCTION_LIST = AL;
})(typeof window !== 'undefined' ? window : globalThis);
