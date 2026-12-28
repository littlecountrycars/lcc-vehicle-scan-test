/* Seal an auction list for the phones in lists/phones.json (Claude's tool; see modes/auction-list.js).
     node tools/auction-list.mjs seal <plain-list.json> <out.json>   seal for every phone code
     node tools/auction-list.mjs clear <out.json>                    a sealed file with no sales (clears phones)
     node tools/auction-list.mjs check <plain-list.json>             list what's in a plain list
   The plain list holds retail numbers and LCC's buy fees: never commit it, and never put it anywhere public.
   Only the sealed output goes to the auction-lists branch (an orphan branch holding just auction-list.json). */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const AL = require(path.join(ROOT, 'modes/auction-list.js'));
const [cmd, a, b] = process.argv.slice(2);
const phones = JSON.parse(fs.readFileSync(path.join(ROOT, 'lists/phones.json'), 'utf8')).phones || [];
const codes = phones.map((p) => p.code).filter(Boolean);
const vinOk = (v) => /^[A-HJ-NPR-Z0-9]{17}$/.test(v || '');

function check(list) {
  const errs = [];
  if (!Array.isArray(list.sales)) errs.push('sales must be a list');
  for (const s of list.sales || []) {
    if (!s.auction) errs.push('a sale has no auction name');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s.sale || '')) errs.push((s.auction || '?') + ': sale must be YYYY-MM-DD');
    for (const t of s.trucks || []) {
      if (!vinOk(String(t.vin || '').toUpperCase())) errs.push((s.auction || '?') + ': bad VIN ending ' + String(t.vin || '').slice(-6));
      if (!(t.retail > 0)) errs.push('no retail for VIN ending ' + String(t.vin || '').slice(-6));
    }
    if (s.fees && !(s.fees.bands || []).length) errs.push((s.auction || '?') + ': fees has no bands');
  }
  return errs;
}
if (cmd === 'check' || cmd === 'seal') {
  const list = JSON.parse(fs.readFileSync(a, 'utf8'));
  const errs = check(list);
  for (const s of list.sales || []) console.error(s.auction + ' ' + s.sale + ': ' + (s.trucks || []).length + ' trucks' + (s.fees ? ', buy fee scale with ' + s.fees.bands.length + ' bands' : ', no fee scale'));
  if (errs.length) { console.error('Problems:\n- ' + errs.join('\n- ')); process.exit(1); }
  if (cmd === 'seal') {
    if (!codes.length) { console.error('No phone codes in lists/phones.json yet: set up a phone first (Settings > Auction lists).'); process.exit(1); }
    list.updated = new Date().toISOString();
    fs.writeFileSync(b, JSON.stringify(await AL.seal(list, codes)));
    console.error('Sealed for ' + codes.length + ' phone(s) into ' + b);
  }
} else if (cmd === 'clear') {
  if (!codes.length) { console.error('No phone codes in lists/phones.json yet.'); process.exit(1); }
  fs.writeFileSync(a, JSON.stringify(await AL.seal({ updated: new Date().toISOString(), sales: [] }, codes)));
  console.error('Sealed an empty list into ' + a + ' (clears phones on their next check)');
} else { console.error('Use: seal <plain.json> <out.json> | clear <out.json> | check <plain.json>'); process.exit(1); }
