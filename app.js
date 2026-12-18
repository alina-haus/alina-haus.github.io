// Alina – vermietetes Haus (Nebenkosten, Belege, Steuer)
// Läuft als installierbare Web-App (PWA) auf iPhone und Windows.
// Daten: lokal (IndexedDB) oder in Supabase (Cloud-Abgleich). Belege-Auslesen: kostenlose Texterkennung (Tesseract, pdf.js) auf dem Gerät.

/* ---------- Hilfsfunktionen ---------- */
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = v => {
  if (v === '' || v == null) return 0;
  if (typeof v === 'number') return isFinite(v) ? v : 0;
  let s = String(v).trim().replace(/[\s€]|EUR/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = parseFloat(s);
  return isFinite(n) ? n : 0;
};
const r2 = n => Math.round(n * 100) / 100;
const eur = n => r2(n).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const fe = n => r2(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' EUR';
const fin = n => (n === '' || n == null) ? '' : String(r2(n)).replace('.', ',');
const p2 = n => String(n).padStart(2, '0');
const today = () => { const t = new Date(); return `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}`; };
const dDE = s => { if (!s) return ''; const [y, m, d] = String(s).split('-'); return d ? `${d}.${m}.${y}` : s; };
const pd = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const dayCount = (a, b) => Math.round((pd(b) - pd(a)) / 864e5) + 1;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const LS = {
  get(k, d) { try { const v = localStorage.getItem('alina.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('alina.' + k, JSON.stringify(v)); } catch { } },
  del(k) { try { localStorage.removeItem('alina.' + k); } catch { } }
};
function toast(t, ms = 4000) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => e.hidden = true, ms); }
function setConn(t) { const e = $('#conn'); e.textContent = t || ''; e.hidden = !t; }
const safeName = s => String(s || '').normalize('NFKD').replace(/[^\w\-]+/g, '_').replace(/_+/g, '_').slice(0, 40);

/* ---------- Fachliche Konstanten ---------- */
const BK = [ // Betriebskosten nach § 2 BetrKV
  ['grundsteuer', 'Grundsteuer', 1], ['wasser', 'Wasserversorgung', 2], ['abwasser', 'Entwässerung / Abwasser', 3],
  ['heizung', 'Heizkosten (Brennstoff, Wartung, Messung)', 4], ['warmwasser', 'Warmwasser', 5],
  ['strasse', 'Straßenreinigung, Winterdienst', 8], ['muell', 'Müllabfuhr', 8], ['reinigung', 'Ungezieferbekämpfung', 9],
  ['garten', 'Gartenpflege', 10], ['strom', 'Allgemeinstrom (z. B. Außenbeleuchtung)', 11], ['schornstein', 'Schornsteinfeger', 12],
  ['versicherung', 'Gebäude- und Haftpflichtversicherung', 13], ['hauswart', 'Hauswart', 14], ['kabel', 'Antenne / Breitband', 15],
  ['sonstige', 'Sonstige (z. B. Rauchmelder-Wartung)', 17]
];
const BKK = new Set(BK.map(b => b[0]));
const KAT = [
  ['bk', 'Nebenkosten (Wasser, Müll, Heizung …)'], ['grundsteuer', 'Grundsteuer'], ['versicherung', 'Versicherung'],
  ['zinsen', 'Darlehenszinsen'], ['reparatur', 'Reparatur, Instandhaltung'], ['verwaltung', 'Verwaltung, Konto, Beratung'],
  ['fahrt', 'Fahrtkosten'], ['einrichtung', 'Einrichtung, Küche'], ['kauf', 'Kauf und Kaufnebenkosten'],
  ['miete', 'Mietvertrag, Mieter'], ['sonstiges', 'Sonstiges']
];
const KATK = new Set(KAT.map(k => k[0]));
const katName = k => (KAT.find(x => x[0] === k) || [, 'Sonstiges'])[1];
const bkName = k => (BK.find(x => x[0] === k) || [, ''])[1];
const ST_E = [
  ['kalt', 'Mieteinnahmen (Kaltmiete)'], ['uml', 'Umlagen (Nebenkosten-Vorauszahlungen)'],
  ['nkNach', 'Nachzahlung (+) / Erstattung (−) aus Nebenkostenabrechnung'], ['sonstE', 'Sonstige Einnahmen']
];
const ST_W = [
  ['afa', 'Abschreibung (AfA) Gebäude'], ['zinsen', 'Schuldzinsen Darlehen'], ['grundsteuer', 'Grundsteuer'],
  ['versicherung', 'Versicherungen'], ['bk', 'Nebenkosten (Wasser, Müll, Heizung …)'], ['reparatur', 'Erhaltungsaufwand (Reparaturen)'],
  ['verwaltung', 'Verwaltung, Konto, Steuerberatung'], ['fahrt', 'Fahrtkosten'], ['einrichtung', 'Einrichtung, Küche'],
  ['sonstiges', 'Sonstige Werbungskosten']
];

/* ---------- Speicher: lokal (IndexedDB) und Cloud (Supabase) ---------- */
const dbs = {};
function idb(name) {
  return dbs[name] || (dbs[name] = new Promise((res, rej) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('items', { keyPath: 'id' }); d.createObjectStore('files'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
}
async function idbDo(name, store, mode, fn) {
  const d = await idb(name);
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode), s = t.objectStore(store); let out;
    const q = fn(s); if (q) q.onsuccess = () => out = q.result;
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
const IDBX = name => ({
  all: () => idbDo(name, 'items', 'readonly', s => s.getAll()),
  put: it => idbDo(name, 'items', 'readwrite', s => s.put(it)),
  del: id => idbDo(name, 'items', 'readwrite', s => s.delete(id)),
  fput: (k, b) => idbDo(name, 'files', 'readwrite', s => s.put(b, k)),
  fget: k => idbDo(name, 'files', 'readonly', s => s.get(k)),
  fdel: k => idbDo(name, 'files', 'readwrite', s => s.delete(k)),
  fkeys: () => idbDo(name, 'files', 'readonly', s => s.getAllKeys())
});
const LOCAL = IDBX('alina-lokal'), CACHE = IDBX('alina-cloud');

let sb = null, user = null;
// Eigenes Supabase-Projekt „alina“ (Publishable Key ist für den Browser gedacht und darf öffentlich sein)
const DEFAULT_CLOUD = { url: 'https://viibeqcrccnorqbdjsoy.supabase.co', key: 'sb_publishable_dFsIwxi7Eh9QLPANeC1E4Q_E7FNxKqH' };
const mode = () => LS.get('mode', 'local');
const isCloud = () => mode() === 'cloud' && !!sb && !!user;
const DB = () => mode() === 'cloud' ? CACHE : LOCAL;

let switchedToCloud = false;
async function cloudInit() {
  const c = LS.get('cloud', null) || DEFAULT_CLOUD;
  sb = null; user = null;
  if (!c?.url || !c?.key || !window.supabase) return false;
  try {
    sb = window.supabase.createClient(c.url, c.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'alina-auth' } });
    const { data } = await sb.auth.getSession();
    user = data.session?.user || null;
    if (user && mode() !== 'cloud') { LS.set('mode', 'cloud'); switchedToCloud = true; } // angemeldet = Cloud (z. B. nach Klick auf den Bestätigungslink)
    sb.auth.onAuthStateChange((_e, s) => { const nu = s?.user || null; if (nu?.id !== user?.id) { user = nu; if (nu) LS.set('mode', 'cloud'); reload(); } });
    return true;
  } catch (e) { console.warn(e); sb = null; return false; }
}
const Cloud = {
  async all() {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('items').select('id,kind,data,updated_at').range(from, from + 999);
      if (error) throw error; out.push(...data); if (data.length < 1000) break;
    }
    return out;
  },
  async put(it) { const { error } = await sb.from('items').upsert({ user_id: user.id, id: it.id, kind: it.kind, data: it.data, updated_at: it.updated_at }, { onConflict: 'user_id,id' }); if (error) throw error; },
  async del(id) { const { error } = await sb.from('items').delete().eq('user_id', user.id).eq('id', id); if (error) throw error; },
  async fput(path, blob) { const { error } = await sb.storage.from('belege').upload(user.id + '/' + path, blob, { upsert: true, contentType: blob.type || 'application/octet-stream' }); if (error) throw error; },
  async fget(path) { const { data, error } = await sb.storage.from('belege').download(user.id + '/' + path); if (error) throw error; return data; },
  async fdel(path) { await sb.storage.from('belege').remove([user.id + '/' + path]); }
};

// Warteschlange für Änderungen, die noch nicht in der Cloud sind (offline)
let outbox = LS.get('outbox', []);
function queue(op, id, it) { outbox = outbox.filter(o => o.id !== id); outbox.push({ op, id, it }); LS.set('outbox', outbox); flush(); }
let flushing = false;
async function flush() {
  if (flushing || !isCloud() || !navigator.onLine) return showPending();
  flushing = true;
  try {
    while (outbox.length) {
      const o = outbox[0];
      if (o.op === 'put') await Cloud.put(o.it); else await Cloud.del(o.id);
      outbox = outbox.filter(x => x !== o); LS.set('outbox', outbox);
    }
  } catch (e) { console.warn('Abgleich', e); }
  finally { flushing = false; showPending(); }
}
function showPending() {
  if (mode() !== 'cloud') return;
  if (outbox.length) setConn(`${outbox.length} Änderung${outbox.length > 1 ? 'en' : ''} noch nicht in der Cloud – wird übertragen, sobald Internet da ist.`);
  else if (!$('#conn').dataset.keep) setConn('');
}

const Store = {
  async load() {
    if (mode() === 'cloud' && !isCloud()) return [];
    if (!isCloud()) return LOCAL.all();
    try {
      let items = await Cloud.all();
      const pend = new Map(outbox.map(o => [o.id, o]));
      items = items.filter(i => !pend.has(i.id));
      outbox.forEach(o => { if (o.op === 'put') items.push(o.it); });
      const old = await CACHE.all();
      const keep = new Set(items.map(i => i.id));
      for (const o of old) if (!keep.has(o.id)) await CACHE.del(o.id);
      for (const i of items) await CACHE.put(i);
      $('#conn').dataset.keep = ''; showPending();
      return items;
    } catch (e) {
      console.warn(e);
      $('#conn').dataset.keep = '1';
      setConn('Keine Verbindung zur Cloud – du siehst den zuletzt geladenen Stand. Änderungen werden später übertragen.');
      return CACHE.all();
    }
  },
  async put(it) { await DB().put(it); if (isCloud()) queue('put', it.id, it); },
  async del(id) { await DB().del(id); if (isCloud()) queue('del', id); },
  async fput(path, blob) { await DB().fput(path, blob); if (isCloud()) await Cloud.fput(path, blob); },
  async fget(path) {
    let b = await DB().fget(path).catch(() => null);
    if (!b && isCloud()) { b = await Cloud.fget(path); DB().fput(path, b).catch(() => { }); }
    return b;
  },
  async fdel(path) { await DB().fdel(path).catch(() => { }); if (isCloud()) await Cloud.fdel(path).catch(() => { }); }
};

/* ---------- Zustand ---------- */
const S = { items: new Map(), y: LS.get('y', new Date().getFullYear()), view: 'uebersicht', f: { q: '', k: '', all: false }, nm: null, chat: [] };
const get = id => S.items.get(id)?.data;
const list = kind => [...S.items.values()].filter(i => i.kind === kind).map(i => ({ id: i.id, ...i.data }));
const W = () => get('wohnung') || {};
const mieter = () => list('mieter').sort((a, b) => (a.von || '').localeCompare(b.von || '') || (a.created || 0) - (b.created || 0));
const belege = () => list('beleg');
const ABR = y => get('abr-' + y) || {};
const ST = y => get('st-' + y) || {};
const editData = id => structuredClone(get(id) || {});
const deb = {};
function setItem(id, kind, data, delay = 600) {
  const it = { id, kind, data, updated_at: new Date().toISOString() };
  S.items.set(id, it);
  clearTimeout(deb[id]?.t);
  const run = () => { delete deb[id]; return Store.put(it).catch(e => toast('Speichern fehlgeschlagen: ' + (e.message || e))); };
  if (!delay) return run();
  deb[id] = { t: setTimeout(run, delay), run };
}
async function flushDeb() { for (const k of Object.keys(deb)) { clearTimeout(deb[k].t); await deb[k].run(); } }
async function delItem(id) { clearTimeout(deb[id]?.t); delete deb[id]; S.items.delete(id); await Store.del(id); }
const hasKey = () => true; // Texterkennung ist immer verfügbar (kostenlos, auf dem Gerät)

/* ---------- Berechnungen ---------- */
function periodFor(m, y) {
  if (!m) return null;
  const a = [m.von || `${y}-01-01`, `${y}-01-01`].sort()[1], b = [m.bis || `${y}-12-31`, `${y}-12-31`].sort()[0];
  return a <= b ? { a, b } : null;
}
function monthsIn(m, y) {
  let c = 0;
  for (let i = 1; i <= 12; i++) {
    const ms = `${y}-${p2(i)}-01`, me = `${y}-${p2(i)}-${p2(new Date(y, i, 0).getDate())}`;
    if ((m.von || '0000') <= me && (m.bis || '9999') >= ms) c++;
  }
  return c;
}
const filled = v => v != null && String(v).trim() !== '';
function bkAuto(y) { // Summe der Belege je Betriebskostenart im Jahr
  const o = {};
  for (const b of belege()) if (+b.jahr === y && BKK.has(b.bk)) { const x = o[b.bk] || (o[b.bk] = { sum: 0, lohn: 0, n: 0 }); x.sum += num(b.betrag); x.lohn += num(b.lohn); x.n++; }
  return o;
}
function abrCalc(y, mid) {
  const A = ABR(y), m = mieter().find(x => x.id === mid);
  if (!m) return null;
  const P = periodFor(m, y);
  const td = P ? dayCount(P.a, P.b) : 0, yd = dayCount(`${y}-01-01`, `${y}-12-31`), f = td / yd;
  const au = bkAuto(y);
  const rows = BK.map(([k, l, nr]) => {
    const p = (A.pos || {})[k] || {}, a = au[k] || { sum: 0, lohn: 0, n: 0 };
    const an = p.aus ? 0 : filled(p.betrag) ? num(p.betrag) : a.sum;
    const lo = p.aus ? 0 : filled(p.lohn) ? num(p.lohn) : a.lohn;
    return { k, l, nr, p, auto: a, an, mt: an * f, lohn: lo * f };
  });
  const used = rows.filter(r => r.an);
  const sum = used.reduce((s, r) => s + r.mt, 0), lohn = used.reduce((s, r) => s + r.lohn, 0);
  const mon = monthsIn(m, y), vzO = (A.vz || {})[mid];
  const vz = vzO != null && String(vzO).trim() !== '' ? num(vzO) : mon * num(m.nk);
  const jahr = rows.reduce((s, r) => s + r.an, 0);
  return { m, P, td, yd, f, rows, used, sum, lohn, vz, mon, saldo: sum - vz, vorschlag: Math.ceil(jahr / 12 / 5) * 5 };
}
function afa(y) {
  const w = W(), ak = num(w.kaufpreis) + num(w.kaufnk), basis = ak * (1 - num(w.boden) / 100), satz = num(w.afa || '2') / 100;
  if (!w.kaufdatum || !ak) return { basis, satz, f: 0, v: 0, ak };
  const [ky, km] = w.kaufdatum.split('-').map(Number), f = y < ky ? 0 : y === ky ? (13 - km) / 12 : 1;
  return { basis, satz, f, v: basis * satz * f, ak };
}
function anschaffungsnah() {
  const w = W(); if (!w.kaufdatum || !num(w.kaufpreis)) return null;
  const [ky, km, kd] = w.kaufdatum.split('-');
  const end = `${+ky + 3}-${km}-${kd}`;
  const rep = belege().filter(b => b.kat === 'reparatur' && b.datum && b.datum >= w.kaufdatum && b.datum < end).reduce((s, b) => s + num(b.betrag) / 1.19, 0);
  const geb = (num(w.kaufpreis) + num(w.kaufnk)) * (1 - num(w.boden) / 100);
  return { rep, grenze: geb * 0.15, end, aktiv: today() < end };
}
function steuer(y) {
  const st = ST(y), B = belege().filter(b => +b.jahr === y);
  const sb_ = k => B.filter(b => b.kat === k).reduce((s, b) => s + num(b.betrag), 0);
  const cnt = k => B.filter(b => b.kat === k).length;
  let kalt = 0, uml = 0; mieter().forEach(m => { const n = monthsIn(m, y); kalt += n * num(m.kalt); uml += n * num(m.nk); });
  let nkPrev = 0; mieter().forEach(m => { const c = abrCalc(y - 1, m.id); if (c && c.used.length && (ABR(y - 1).erstellt || {})[m.id]) nkPrev += c.saldo; });
  const auto = {
    kalt, uml, nkNach: nkPrev, sonstE: 0, afa: afa(y).v, zinsen: sb_('zinsen'),
    grundsteuer: sb_('grundsteuer'), versicherung: sb_('versicherung'), reparatur: sb_('reparatur'), bk: sb_('bk'),
    verwaltung: sb_('verwaltung'), fahrt: sb_('fahrt') + num(st.km) * 0.30, einrichtung: sb_('einrichtung'), sonstiges: sb_('sonstiges')
  };
  const src = {
    kalt: 'aus den Mietverträgen', uml: 'aus den Mietverträgen', nkNach: nkPrev ? `aus Abrechnung ${y - 1}` : '', afa: W().afaStb ? 'ermittelt der Steuerberater – seinen Betrag als eigenen Wert eintragen' : 'aus den Hausdaten',
    fahrt: num(st.km) ? `${st.km} km × 0,30 €` : (cnt('fahrt') ? `${cnt('fahrt')} Beleg(e)` : '')
  };
  for (const k of ['zinsen', 'grundsteuer', 'versicherung', 'reparatur', 'bk', 'verwaltung', 'einrichtung', 'sonstiges']) src[k] = cnt(k) ? `${cnt(k)} Beleg(e)` : '';
  // Beträge, die nur in der Nebenkosten-Tabelle stehen (ohne Beleg), zählen auch als Werbungskosten
  const nkOhne = { grundsteuer: 0, versicherung: 0, bk: 0 };
  for (const [k, p] of Object.entries(ABR(y).pos || {})) {
    if (p.aus || !filled(p.betrag) || B.some(b => b.bk === k)) continue;
    const z = k === 'grundsteuer' || k === 'versicherung' ? k : 'bk'; nkOhne[z] += num(p.betrag);
  }
  for (const z in nkOhne) if (nkOhne[z]) { auto[z] += nkOhne[z]; src[z] = [src[z], `${eur(nkOhne[z])} aus der Nebenkosten-Tabelle`].filter(Boolean).join(' + '); }
  const val = k => { const o = st['o_' + k]; return filled(o) ? num(o) : auto[k]; };
  const ein = ST_E.reduce((s, [k]) => s + val(k), 0);
  const wk = ST_W.reduce((s, [k]) => s + val(k), 0);
  return { auto, src, val, ein, wk, erg: ein - wk };
}
function years() {
  const cur = new Date().getFullYear(); let min = cur - 1;
  const k = W().kaufdatum; if (k) min = Math.min(min, +k.slice(0, 4));
  belege().forEach(b => { if (+b.jahr > 1990) min = Math.min(min, +b.jahr); });
  const out = []; for (let y = cur + 1; y >= min; y--) out.push(y); return out;
}

/* ---------- Ansichten ---------- */
const band = inner => `<section class="band"><div class="wrap">${inner}</div></section>`;
const fig = (l, v, neg) => `<div class="fig"><div class="l">${esc(l)}</div><div class="v${neg ? ' neg' : ''}">${esc(v)}</div></div>`;

function checks(y) {
  const w = W(), B = belege(), ms = mieter().filter(m => periodFor(m, y));
  const has = k => B.some(b => b.kat === k && +b.jahr === y);
  const offen = B.filter(b => b.status === 'pruefen' || b.status === 'fehler').length;
  const abrDone = ms.length && ms.every(m => (ABR(y).erstellt || {})[m.id]);
  return [
    w.afaStb
      ? { ok: B.some(b => b.kat === 'kauf'), t: 'Kaufunterlagen hochgeladen (Kaufvertrag, Notar, Grunderwerbsteuer) – die AfA ermittelt der Steuerberater', h: '#belege' }
      : { ok: !!(num(w.wf) && num(w.kaufpreis) && w.kaufdatum && filled(w.boden)), t: 'Hausdaten: Wohnfläche, Kaufpreis, Kaufdatum, Bodenanteil (oder Häkchen „AfA ermittelt der Steuerberater“)', h: '#wohnung' },
    { ok: ms.length > 0, t: `Mieter für ${y} erfasst`, h: '#wohnung' },
    { ok: has('grundsteuer'), t: 'Grundsteuerbescheid hochgeladen', h: '#belege' },
    { ok: B.some(b => +b.jahr === y && ['wasser', 'abwasser', 'muell'].includes(b.bk)), t: `Jahresabrechnungen ${y} für Wasser/Abwasser und Müll (kommen meist Anfang ${y + 1})`, h: '#belege' },
    { ok: B.some(b => +b.jahr === y && b.bk === 'versicherung'), t: `Gebäudeversicherung ${y}`, h: '#belege' },
    { ok: has('zinsen'), t: `Zinsbescheinigung der Bank für ${y}`, h: '#belege' },
    { ok: !!abrDone, t: `Nebenkostenabrechnung ${y} erstellt (Frist: 31.12.${y + 1})`, h: '#nebenkosten' },
    { ok: offen === 0, t: offen ? `${offen} Beleg${offen > 1 ? 'e' : ''} noch prüfen` : 'Alle Belege geprüft', h: '#belege' }
  ];
}
function alerts() {
  const out = [], t = today(), cy = new Date().getFullYear();
  for (const yy of [cy - 2, cy - 1]) {
    const dl = `${yy + 1}-12-31`; if (t > dl) continue;
    for (const m of mieter().filter(m => periodFor(m, yy))) {
      if ((ABR(yy).erstellt || {})[m.id]) continue;
      const d = dayCount(t, dl) - 1;
      out.push(`<div class="alert"><b>Frist:</b> Die Nebenkostenabrechnung ${yy} für ${esc(m.name || 'den Mieter')} muss bis <b>31.12.${yy + 1}</b> beim Mieter sein – noch ${d} Tag${d === 1 ? '' : 'e'}. Danach darf keine Nachzahlung mehr verlangt werden (§ 556 Abs. 3 BGB). <a href="#nebenkosten" data-year="${yy}">Jetzt erstellen</a></div>`);
    }
  }
  if (mode() === 'local' && !LS.get('hideLocalHint', false)) out.push(`<div class="alert">Die Daten liegen gerade <b>nur auf diesem Gerät</b>. Für den Abgleich zwischen iPhone und PC richte unter <a href="#einstellungen">Einstellungen</a> die Cloud ein.</div>`);
  return out.join('');
}
function vU() {
  const y = S.y, s = steuer(y), w = W(), cl = checks(y), done = cl.filter(c => c.ok).length;
  const fresh = !num(w.kaufpreis) && !mieter().length && !belege().length;
  const head = fresh ? 'Willkommen bei Alina' : `${y}: ${s.erg >= 0 ? 'Überschuss' : 'Verlust'} von ${eur(Math.abs(s.erg))}`;
  const lines = ST_W.map(([k, l]) => [l, s.val(k)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
  const mx = Math.max(1, ...lines.map(x => x[1]));
  const nk = mieter().filter(m => periodFor(m, y)).map(m => { const c = abrCalc(y, m.id); return c.used.length ? `<div class="sum" style="margin-bottom:12px"><div><span>${esc(m.name || 'Mieter')}</span><b class="${c.saldo > 0 ? 'acc-t' : ''}">${c.saldo >= 0 ? 'Nachzahlung ' + eur(c.saldo) : 'Guthaben ' + eur(-c.saldo)}</b></div></div>` : `<p class="mut">${esc(m.name || 'Mieter')}: noch keine Kosten eingetragen.</p>`; }).join('');
  return `${band(alerts())}
  <section class="band"><div class="wrap g2">
    <div class="panel">
      <p class="kick">Vermietung · Jahr ${y}</p>
      <h1>${esc(head)}</h1>
      ${fresh ? `<p>So geht's: 1. Haus und Mieter eintragen. 2. Rechnungen fotografieren oder als PDF hochladen – Alina liest sie aus und ordnet sie zu. 3. Nebenkostenabrechnung und Steuer-Paket erstellen lassen.</p><div class="row"><a class="btn acc" href="#wohnung">Haus eintragen</a><a class="btn" href="#einstellungen">Einstellungen</a></div>` :
      `<div class="figs">${fig('Einnahmen', eur(s.ein))}${fig('Werbungskosten', eur(s.wk))}${fig(s.erg >= 0 ? 'Überschuss' : 'Verlust (mindert die Steuer)', eur(s.erg), s.erg < 0)}</div>
      <p class="mut small">Vorläufige Zusammenstellung für die Anlage V – Details unter <a href="#steuer">Steuer</a>.</p>`}
    </div>
    <div class="panel"><h2>Was noch fehlt <span class="mut">(${done}/${cl.length})</span></h2>
      <ul class="chk">${cl.map(c => `<li class="${c.ok ? 'ok' : ''}"><span class="dot">${c.ok ? '✓' : ''}</span><span class="t">${esc(c.t)}${c.ok ? '' : ` · <a href="${c.h}">erledigen</a>`}</span></li>`).join('')}</ul>
    </div>
  </div></section>
  ${fresh ? '' : `<section class="band"><div class="wrap g2">
    <div class="panel"><h2>Werbungskosten ${y} nach Posten</h2>
      ${lines.length ? `<div class="bars">${lines.map(([l, v], i) => `<div class="bar${i === 0 ? ' hl' : ''}"><span>${esc(l)}</span><span class="tr"><i style="width:${(v / mx * 100).toFixed(1)}%"></i></span><b class="num">${eur(v)}</b></div>`).join('')}</div>` : '<p class="mut">Noch keine Kosten für dieses Jahr.</p>'}
    </div>
    <div class="panel"><h2>Nebenkosten ${y}</h2>${nk || '<p class="mut">Kein Mieter in diesem Jahr.</p>'}<a class="btn" href="#nebenkosten">Zur Abrechnung</a></div>
  </div></section>`}`;
}

function belegRows() {
  const q = S.f.q.trim().toLowerCase();
  return belege().filter(b => (S.f.all || +b.jahr === S.y) && (!S.f.k || b.kat === S.f.k) &&
    (!q || [b.firma, b.beschr, b.notiz, katName(b.kat)].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => (b.datum || '').localeCompare(a.datum || '') || (b.created || 0) - (a.created || 0));
}
const STAT = { liest: ['liest …', 'run'], pruefen: ['prüfen', 'warn'], fehler: ['Fehler', 'warn'], ok: ['ok', ''] };
function belegTable() {
  const L = belegRows();
  if (!L.length) return `<div class="empty"><h2>Noch keine Belege${S.f.all ? '' : ' für ' + S.y}</h2><p>Fotografiere eine Rechnung oder wähle ein PDF. Alina liest Datum, Firma, Betrag und Kategorie automatisch aus.</p><label class="btn acc">Beleg hochladen<input type="file" multiple accept="image/*,application/pdf" hidden data-upl></label></div>`;
  const sum = L.reduce((s, b) => s + num(b.betrag), 0);
  return `<div class="tw"><table class="stack" id="btab"><thead><tr><th>Datum</th><th>Beleg</th><th>Kategorie</th><th class="num">Betrag</th><th>Status</th></tr></thead><tbody>
  ${L.map(b => { const st = STAT[b.status] || STAT.ok; return `<tr class="click" data-open="${esc(b.id)}" tabindex="0"><td>${esc(dDE(b.datum)) || '–'}</td><td><b>${esc(b.firma || 'Unbekannt')}</b><div class="mut small">${esc(b.beschr || '')}</div>${b.zu && get(b.zu) ? `<div class="small acc-t">Gehört wohl zu „${esc(get(b.zu).firma || 'Beleg')}“ – antippen zum Zusammenfügen</div>` : ''}${b.doppelt && get(b.doppelt) ? `<div class="small acc-t">Wohl doppelt – gleiche Rechnung wie „${esc(get(b.doppelt).firma || 'Beleg')}“</div>` : ''}${b.seiten > 1 ? `<div class="mut small">${b.seiten} Seiten</div>` : ''}</td><td>${esc(katName(b.kat))}${S.f.all ? ` <span class="mut small">${esc(b.jahr)}</span>` : ''}</td><td class="num"><b>${eur(num(b.betrag))}</b></td><td><span class="chip ${st[1]}">${st[0]}</span></td></tr>`; }).join('')}
  </tbody><tfoot><tr><td></td><td>${L.length} Beleg${L.length > 1 ? 'e' : ''}</td><td></td><td class="num">${eur(sum)}</td><td></td></tr></tfoot></table></div>`;
}
function vB() {
  return band(`<div class="row" style="justify-content:space-between;align-items:flex-end;margin-bottom:14px">
    <div><h1>Belege ${S.f.all ? '(alle Jahre)' : S.y}</h1><p class="mut">Rechnungen, Bescheide, Abrechnungen – alles für Nebenkosten und Steuer an einem Ort.</p></div>
    <label class="btn acc">Beleg hochladen<input type="file" multiple accept="image/*,application/pdf" hidden data-upl></label></div>
    <div class="fields" style="margin-bottom:16px">
      <label class="f">Suchen<input id="bq" type="search" value="${esc(S.f.q)}" placeholder="Firma, Beschreibung …"></label>
      <label class="f">Kategorie<select id="bk"><option value="">Alle Kategorien</option>${KAT.map(([k, l]) => `<option value="${k}"${S.f.k === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label class="f row" style="align-self:end;min-height:44px"><input id="ball" type="checkbox"${S.f.all ? ' checked' : ''}> Alle Jahre zeigen</label>
    </div>
    <div id="blist">${belegTable()}</div>`);
}
const oB = () => [{ id: 'blist', html: belegTable() }];

function vN() {
  const y = S.y, ms = mieter().filter(m => periodFor(m, y));
  if (!ms.length) return band(`<h1>Nebenkostenabrechnung ${y}</h1><div class="empty"><p>Für ${y} ist noch kein Mieter erfasst.</p><a class="btn acc" href="#wohnung">Mieter anlegen</a></div>`);
  if (!ms.find(m => m.id === S.nm)) S.nm = ms[0].id;
  const c = abrCalc(y, S.nm), A = ABR(y), m = c.m, mid = m.id;
  const nB = belege().filter(b => +b.jahr === y && BKK.has(b.bk)).length;
  const erst = (A.erstellt || {})[mid];
  return `${band(`<p class="kick">Betriebskostenabrechnung nach § 556 BGB</p><h1>Nebenkostenabrechnung ${y}</h1>
    <div class="fields" style="margin:12px 0">
      ${ms.length > 1 ? `<label class="f">Mieter<select id="nm">${ms.map(x => `<option value="${esc(x.id)}"${x.id === mid ? ' selected' : ''}>${esc(x.name || 'Mieter')}</option>`).join('')}</select></label>` : `<div><div class="mut small">Mieter</div><b>${esc(m.name || 'Mieter')}</b></div>`}
      <div><div class="mut small">Abrechnungszeitraum</div><b>${dDE(c.P.a)} – ${dDE(c.P.b)}</b> <span class="mut">(${c.td} von ${c.yd} Tagen)</span></div>
      <div><div class="mut small">Frist</div><b class="${erst ? '' : 'acc-t'}">${erst ? 'erstellt am ' + dDE(erst) : 'bis 31.12.' + (y + 1) + ' beim Mieter'}</b></div>
    </div>
    <div class="panel"><p>${nB ? `<b>${nB} Rechnung${nB > 1 ? 'en' : ''}</b> mit Nebenkosten für ${y} sind automatisch eingerechnet.` : `Noch keine Nebenkosten-Rechnungen für ${y}.`} Lade Grundsteuerbescheid, Wasser-/Abwasser-, Müll-, Heizungs-, Schornsteinfeger- und Versicherungsrechnungen hoch – Alina ordnet sie der richtigen Kostenart zu.
      <label class="btn" style="margin-left:6px">Rechnung hochladen<input type="file" multiple accept="image/*,application/pdf" hidden data-upl></label></p></div>`)}
  ${vNtop(c, A, m, mid)}
  <section class="band"><div class="wrap">
    <div class="panel"><h2>Kosten des Hauses ${y}</h2>
      <p class="mut small">„Aus Rechnungen“ ist die Summe der hochgeladenen Belege. Willst du einen anderen Betrag ansetzen (z. B. weil die Wasserrechnung einen anderen Zeitraum abdeckt), trag ihn als eigenen Betrag ein. Haken weg, wenn eine Kostenart laut Mietvertrag nicht umgelegt wird oder der Mieter sie direkt zahlt.</p>
      <div class="tw"><table class="stack wide"><thead><tr><th>Kostenart</th><th>Umlegen</th><th class="num">Aus Rechnungen</th><th>Eigener Betrag</th><th>davon Lohnkosten</th><th class="num">Anteil Mieter</th></tr></thead><tbody>
      ${c.rows.map(r => `<tr><td><b>${esc(r.l)}</b><div class="mut small">§ 2 Nr. ${r.nr} BetrKV${r.k === 'kabel' ? ' · Kabel-TV seit 1.7.2024 nicht mehr umlagefähig' : ''}${r.k === 'heizung' ? ' · zahlt der Mieter Gas/Öl selbst: Haken weg' : ''}</div></td>
        <td><input type="checkbox" id="p-${r.k}-on" data-p="${r.k}" data-f="on"${r.p.aus ? '' : ' checked'} aria-label="${esc(r.l)} umlegen"></td>
        <td class="num">${r.auto.n ? `${eur(r.auto.sum)} <span class="mut small">(${r.auto.n})</span>` : '<span class="mut">–</span>'}</td>
        <td><input id="p-${r.k}-betrag" data-p="${r.k}" data-f="betrag" class="num" inputmode="decimal" value="${esc(r.p.betrag ?? '')}" placeholder="${r.auto.n ? fin(r.auto.sum) : '0,00'}" aria-label="Eigener Betrag ${esc(r.l)}"></td>
        <td><input id="p-${r.k}-lohn" data-p="${r.k}" data-f="lohn" class="num" inputmode="decimal" value="${esc(r.p.lohn ?? '')}" placeholder="${r.auto.lohn ? fin(r.auto.lohn) : '0,00'}" aria-label="Lohnkosten ${esc(r.l)}"></td>
        <td class="num"><b id="o-${r.k}-mt"></b></td></tr>`).join('')}
      </tbody></table></div>
    </div>
  </div></section>`;
}
function vNtop(c, A, m, mid) {
  return `<section class="band"><div class="wrap g2">
      <div class="panel"><div class="kick" id="o-saldo-l"></div><div class="big" id="o-saldo"></div>
        <div class="sum" style="margin-top:16px">
          <div><span>Kosten des Mieters</span><b id="o-sum"></b></div>
          <div><span>abzüglich Vorauszahlungen</span><b id="o-vz"></b></div>
          <div class="mut small"><span>davon haushaltsnahe Lohnkosten (§ 35a EStG)</span><span id="o-lohn"></span></div>
        </div>
      </div>
      <div class="panel">
        <label class="f">Tatsächlich gezahlte Vorauszahlungen <span class="mut">(leer = ${c.mon} × ${eur(num(m.nk))})</span><input id="a-vz" data-a="vz" class="num" inputmode="decimal" value="${esc((A.vz || {})[mid] ?? '')}" placeholder="${fin(c.mon * num(m.nk))}"></label>
        <div class="fields" style="margin-top:12px">
          <label class="f">Neue Vorauszahlung pro Monat <span class="mut">(Vorschlag <span id="o-vorschlag"></span>)</span><input id="a-nvz" data-a="nvz" class="num" inputmode="decimal" value="${esc((A.nvz || {})[mid] ?? '')}" placeholder="unverändert"></label>
          <label class="f">gültig ab<input id="a-nvzab" data-a="nvzab" type="date" value="${esc((A.nvzab || {})[mid] ?? '')}"></label>
        </div>
        <div class="row" style="margin-top:16px"><button class="acc" data-act="nkpdf">Abrechnung als PDF</button></div>
        <p class="mut small" style="margin-top:12px">Nicht umlagefähig sind u. a. Reparaturen, Instandhaltung, Verwaltung, Kreditzinsen und Bankgebühren – diese setzt du stattdessen von der Steuer ab.</p>
      </div>
  </div></section>`;
}
function oN() {
  const c = abrCalc(S.y, S.nm); if (!c) return [];
  const o = c.rows.map(r => ({ id: `o-${r.k}-mt`, text: r.an ? eur(r.mt) : '–' }));
  o.push({ id: 'o-sum', text: eur(c.sum) }, { id: 'o-vz', text: '− ' + eur(c.vz) }, { id: 'o-lohn', text: eur(c.lohn) },
    { id: 'o-saldo', text: eur(Math.abs(c.saldo)) }, { id: 'o-saldo-l', text: c.saldo > 0 ? 'Nachzahlung des Mieters' : c.saldo < 0 ? 'Guthaben des Mieters' : 'Ergebnis' },
    { id: 'o-vorschlag', text: eur(c.vorschlag) });
  return o;
}

/* Was der Steuerberater braucht – Alina hakt ab, was schon da ist */
function stbList(y) {
  const w = W(), st = ST(y), B = belege(), ms = mieter().filter(m => periodFor(m, y)), msV = mieter().filter(m => periodFor(m, y - 1));
  const txt = b => `${b.firma || ''} ${b.beschr || ''} ${b.notiz || ''} ${b.datei || ''}`.toLowerCase();
  const isKV = b => /kaufvertrag/.test(txt(b));
  const any = (re, f = () => true) => B.some(b => f(b) && re.test(txt(b)));
  const other = (re, f = () => true) => any(re, b => f(b) && !isKV(b));
  const inY = b => +b.jahr === y;
  return [
    { g: 'Angaben in Alina', t: 'Eigentümerin: Name und Anschrift', ok: !!(w.vName && w.vAdr), h: '#wohnung' },
    { g: 'Angaben in Alina', t: 'Haus: Adresse, Wohnfläche, Baujahr', ok: !!(w.adr && num(w.wf) && num(w.baujahr)), h: '#wohnung' },
    { g: 'Angaben in Alina', t: 'Datum Übergang Nutzen/Lasten (steht im Kaufvertrag)', ok: !!w.kaufdatum, h: '#wohnung' },
    { g: 'Angaben in Alina', t: `Mieter ${y}: Name, Mietbeginn, Kaltmiete, Vorauszahlung`, ok: ms.length > 0 && ms.every(m => m.name && m.von && num(m.kalt)), h: '#wohnung' },
    { g: 'Angaben in Alina', t: `Gefahrene Kilometer zum Haus ${y}`, opt: 'falls hingefahren', ok: !!(num(st.km) || B.some(b => inY(b) && b.kat === 'fahrt')), h: '#steuer' },
    { g: 'Kaufunterlagen (einmalig)', t: 'Notarieller Kaufvertrag', ok: B.some(isKV), h: '#belege' },
    { g: 'Kaufunterlagen (einmalig)', t: 'Notarrechnung(en)', ok: other(/notar/), h: '#belege' },
    { g: 'Kaufunterlagen (einmalig)', t: 'Grunderwerbsteuerbescheid', ok: other(/grunderwerb/), h: '#belege' },
    { g: 'Kaufunterlagen (einmalig)', t: 'Rechnungen vom Grundbuchamt / Amtsgericht', ok: other(/grundbuch|amtsgericht|justizkasse|gerichtskasse/), h: '#belege' },
    { g: 'Kaufunterlagen (einmalig)', t: 'Maklerrechnung', opt: 'falls Makler', ok: other(/makler|courtage|provision/), h: '#belege' },
    { g: 'Kaufunterlagen (einmalig)', t: 'Darlehensvertrag der Bank', opt: 'falls finanziert', ok: other(/darlehensvertrag|kreditvertrag|darlehen.{0,40}vertrag/), h: '#belege' },
    { g: 'Kaufunterlagen (einmalig)', t: 'Mietvertrag', ok: B.some(b => b.kat === 'miete') || any(/mietvertrag/), h: '#belege' },
    { g: `Unterlagen ${y}`, t: `Zinsbescheinigung der Bank ${y}`, opt: 'falls finanziert', ok: B.some(b => inY(b) && b.kat === 'zinsen'), h: '#belege' },
    { g: `Unterlagen ${y}`, t: 'Grundsteuerbescheid', ok: B.some(b => b.kat === 'grundsteuer' && +b.jahr <= y), h: '#belege' },
    { g: `Unterlagen ${y}`, t: `Gebäudeversicherung ${y}`, ok: B.some(b => inY(b) && (b.kat === 'versicherung' || b.bk === 'versicherung')), h: '#belege' },
    { g: `Unterlagen ${y}`, t: `Nebenkosten-Rechnungen ${y} (Wasser, Müll, Schornsteinfeger …)`, ok: B.some(b => inY(b) && b.kat === 'bk'), h: '#belege' },
    { g: `Unterlagen ${y}`, t: `Nebenkostenabrechnung ${y - 1} an den Mieter`, opt: msV.length ? '' : `kein Mieter ${y - 1}`, ok: msV.length > 0 && msV.every(m => (ABR(y - 1).erstellt || {})[m.id]), h: '#nebenkosten' },
    { g: `Unterlagen ${y}`, t: `Handwerker- und Reparaturrechnungen ${y}`, opt: 'falls angefallen', ok: B.some(b => inY(b) && b.kat === 'reparatur'), h: '#belege' }
  ].filter(i => !(i.opt && i.opt.startsWith('kein ')));
}
function stbPanel(y) {
  const L = stbList(y), G = [...new Set(L.map(i => i.g))];
  const pflicht = L.filter(i => !i.opt), da = pflicht.filter(i => i.ok).length;
  return `<div class="panel"><h2>Das braucht der Steuerberater <span class="mut">(${da}/${pflicht.length})</span></h2>
    <p class="mut small">Alina hakt automatisch ab, was schon da ist. Kaufunterlagen erkennt sie am Text – wird etwas nicht erkannt, schreib das Stichwort (z. B. „Kaufvertrag“, „Notar“, „Grunderwerbsteuer“) in die Beschreibung des Belegs.</p>
    ${G.map(g => `<h3 style="margin:14px 0 6px">${esc(g)}</h3><ul class="stb">${L.filter(i => i.g === g).map(i => `<li class="${i.ok ? 'ok' : ''}"><span class="ck">${i.ok ? '✓' : '○'}</span><a href="${i.h}">${esc(i.t)}</a>${i.opt ? ` <span class="mut small">(${esc(i.opt)})</span>` : ''}</li>`).join('')}</ul>`).join('')}
    <p class="mut small" style="margin-top:10px">Auf Nachfrage oft noch: Kontoauszüge des Mietkontos, Steuer-ID der Eigentümerin, Bescheid vom Vorjahr.</p></div>`;
}
function vS() {
  const y = S.y, s = steuer(y), st = ST(y), a = afa(y), an = anschaffungsnah(), w = W();
  const tr = ([k, l]) => `<tr><td><b>${esc(l)}</b><div class="mut small">${esc(s.src[k] || '')}</div></td><td class="num" id="o-sa-${k}"></td>
    <td><input id="s-${k}" data-s="o_${k}" class="num" inputmode="decimal" value="${esc(st['o_' + k] ?? '')}" placeholder="automatisch" aria-label="Eigener Wert ${esc(l)}"></td></tr>`;
  return `${band(`<p class="kick">Einkünfte aus Vermietung und Verpachtung (Anlage V)</p><h1 id="o-head"></h1>
    <div class="figs"><div class="fig"><div class="l">Einnahmen</div><div class="v" id="o-ein"></div></div><div class="fig"><div class="l">Werbungskosten</div><div class="v" id="o-wk"></div></div><div class="fig"><div class="l" id="o-erg-l"></div><div class="v" id="o-erg"></div></div></div>
    <div class="row" style="margin-top:14px"><button class="acc" data-act="zip">Steuer-Paket für den Steuerberater (ZIP)</button><button data-act="stpdf">Nur Zusammenstellung (PDF)</button><button data-act="csv">Belegliste (CSV)</button></div>
    <p class="mut small" style="margin-top:8px">Das Paket enthält die Zusammenstellung, die Belegliste und alle Belege ${y} mit sprechenden Dateinamen. Ohne Gewähr – keine Steuerberatung.</p>`)}
  <section class="band"><div class="wrap g2">
    <div>
      <div class="panel"><h2>Einnahmen</h2><div class="tw"><table class="stack"><thead><tr><th>Posten</th><th class="num">Berechnet</th><th>Eigener Wert</th></tr></thead><tbody>${ST_E.map(tr).join('')}</tbody></table></div></div>
      <div class="panel"><h2>Werbungskosten</h2><div class="tw"><table class="stack"><thead><tr><th>Posten</th><th class="num">Berechnet</th><th>Eigener Wert</th></tr></thead><tbody>${ST_W.map(tr).join('')}</tbody></table></div>
        <label class="f" style="margin-top:12px">Gefahrene Kilometer zum Haus (Hin- und Rückweg, gesamt)<input id="s-km" data-s="km" class="num" inputmode="decimal" value="${esc(st.km ?? '')}" placeholder="0"></label>
      </div>
    </div>
    <div>
      ${stbPanel(y)}
      <div class="panel"><h2>Abschreibung (AfA)</h2>
        ${w.afaStb ? `<p><b>Die AfA ermittelt der Steuerberater.</b> Sobald er dir den Jahresbetrag nennt, trag ihn unter Werbungskosten bei „Abschreibung (AfA) Gebäude“ als <b>Eigenen Wert</b> ein. Der Betrag ist jedes Jahr gleich (im Kaufjahr anteilig).</p>${a.ak ? '<p class="mut small">Grobe Schätzung aus deinen Hausdaten:</p>' : ''}` : ''}
        ${a.ak ? `<div class="sum"><div><span>Anschaffungskosten</span><b>${eur(a.ak)}</b></div><div><span>davon Gebäude (ohne ${esc(num(w.boden))} % Boden)</span><b>${eur(a.basis)}</b></div><div><span>AfA-Satz</span><b>${(a.satz * 100).toLocaleString('de-DE')} %</b></div><div><span>Anteil ${y}</span><b>${Math.round(a.f * 12)} von 12 Monaten</b></div><div class="tot"><span>AfA ${y}</span><b>${eur(a.v)}</b></div></div>`
      : w.afaStb ? '' : `<p>Trage unter <a href="#wohnung">Haus &amp; Mieter</a> Kaufpreis, Kaufnebenkosten, Kaufdatum und Bodenanteil ein – dann wird die AfA berechnet.</p>`}
      </div>
      ${an && an.aktiv ? `<div class="panel"><h2>15-%-Grenze in den ersten 3 Jahren</h2><p>Reparaturen bis ${dDE(an.end)} (netto) dürfen ${eur(an.grenze)} nicht übersteigen, sonst gelten sie als anschaffungsnahe Herstellungskosten und sind nur über die AfA absetzbar (§ 6 Abs. 1 Nr. 1a EStG).</p>
        <div class="bars"><div class="bar${an.rep > an.grenze * 0.8 ? ' hl' : ''}"><span>Bisher ${eur(an.rep)}</span><span class="tr"><i style="width:${Math.min(100, an.rep / Math.max(1, an.grenze) * 100).toFixed(1)}%"></i></span><b class="num">${Math.round(an.rep / Math.max(1, an.grenze) * 100)} %</b></div></div></div>` : ''}
      <details><summary>Was kann ich absetzen?</summary><ul>
        <li><b>Schuldzinsen</b> des Darlehens (nicht die Tilgung), Bereitstellungszinsen, Notar- und Grundbuchkosten für die Grundschuld.</li>
        <li><b>AfA</b>: 2 % pro Jahr bei Fertigstellung 1925–2022, 3 % ab 2023, 2,5 % vor 1925 – nur auf den Gebäudeanteil. Grunderwerbsteuer, Notar (Kaufvertrag), Grundbuch und Makler erhöhen die Anschaffungskosten.</li>
        <li><b>Laufende Hauskosten</b> wie Wasser, Abwasser, Müll, Heizöl/Gas, Schornsteinfeger, Gebäudeversicherung – auch wenn der Mieter sie über die Nebenkosten bezahlt (die Vorauszahlungen zählen dafür als Einnahme).</li>
        <li><b>Reparaturen und Instandhaltung</b> sofort; größere Beträge auf 2–5 Jahre verteilbar (§ 82b EStDV). Achtung 15-%-Grenze in den ersten 3 Jahren.</li>
        <li>Grundsteuer, Vermieter-Haftpflicht und -Rechtsschutz, Kontoführung des Mietkontos, Porto, Inserate, Steuerberatung (anteilig), Fahrten zum Haus (0,30 €/km).</li>
        <li><b>Einbauküche</b>: über 10 Jahre abschreiben; einzelne Geräte bis 800 € netto sofort.</li>
        <li>Verlangt die Miete weniger als 66 % der ortsüblichen Miete, können Werbungskosten gekürzt werden (§ 21 Abs. 2 EStG).</li>
      </ul></details>
    </div>
  </div></section>`;
}
function oS() {
  const s = steuer(S.y), o = [];
  for (const [k] of [...ST_E, ...ST_W]) o.push({ id: 'o-sa-' + k, text: eur(s.auto[k]) });
  o.push({ id: 'o-ein', text: eur(s.ein) }, { id: 'o-wk', text: eur(s.wk) }, { id: 'o-erg', text: eur(s.erg), cls: s.erg < 0 ? 'v neg' : 'v' },
    { id: 'o-erg-l', text: s.erg >= 0 ? 'Überschuss' : 'Verlust (mindert die Steuer)' },
    { id: 'o-head', text: `Steuer ${S.y}: ${s.erg >= 0 ? 'Überschuss' : 'Verlust'} von ${eur(Math.abs(s.erg))}` });
  return o;
}

const WF = [
  ['Eigentümerin (für den Briefkopf)', [['vName', 'Name'], ['vAdr', 'Anschrift (Straße, PLZ Ort)'], ['vOrt', 'Ort für das Briefdatum']]],
  ['Haus', [['adr', 'Adresse des Hauses (Straße, PLZ Ort)'], ['wf', 'Wohnfläche (m²)', 'n'], ['grund', 'Grundstücksgröße (m²)', 'n'], ['heizung', 'Heizung, z. B. Gas, Öl, Wärmepumpe']]],
  ['Kauf und Abschreibung', [['kaufdatum', 'Übergang Nutzen/Lasten', 'd'], ['kaufpreis', 'Kaufpreis (€)', 'n'], ['kaufnk', 'Kaufnebenkosten (€)', 'n'], ['boden', 'Anteil Grund und Boden (%)', 'n'], ['afa', 'AfA-Satz', 'afa'], ['baujahr', 'Baujahr', 'n']]]
];
const MF = [['name', 'Name'], ['von', 'Mietbeginn', 'd'], ['bis', 'Mietende (leer = läuft)', 'd'], ['personen', 'Personen', 'n'], ['kalt', 'Kaltmiete pro Monat (€)', 'n'], ['nk', 'NK-Vorauszahlung pro Monat (€)', 'n']];
function field(id, attr, label, type, val) {
  if (type === 'afa') return `<label class="f">${label}<select id="${id}" ${attr}>${[['2', '2 % – fertiggestellt 1925–2022'], ['3', '3 % – fertiggestellt ab 2023'], ['2.5', '2,5 % – fertiggestellt vor 1925']].map(([v, l]) => `<option value="${v}"${String(val || '2') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`;
  return `<label class="f">${esc(label)}<input id="${id}" ${attr} ${type === 'd' ? 'type="date"' : type === 'n' ? 'inputmode="decimal"' : ''} value="${esc(val ?? '')}"></label>`;
}
function vW() {
  const w = W(), kauf = belege().filter(b => b.kat === 'kauf').reduce((s, b) => s + num(b.betrag), 0);
  return `${band(`<h1>Haus &amp; Mieter</h1><p class="mut">Alles wird beim Tippen gespeichert.</p>
    ${WF.map(([t, fs]) => `<div class="panel"><h2>${esc(t)}</h2>${t.startsWith('Kauf') ? `<label class="cbline"><input type="checkbox" id="w-afaStb" data-w="afaStb"${w.afaStb ? ' checked' : ''}> <span><b>Die Abschreibung (AfA) ermittelt der Steuerberater</b><br><span class="mut small">Dann sind die Felder hier freiwillig. Lade Kaufvertrag, Notar-, Grundbuch- und Maklerrechnung sowie den Grunderwerbsteuerbescheid als Belege hoch (Kategorie „Kauf und Kaufnebenkosten“) – sie kommen ins Steuer-Paket.</span></span></label>` : ''}<div class="fields">${fs.map(([k, l, ty]) => field('w-' + k, `data-w="${k}"`, l, ty, w[k])).join('')}</div>
      ${t.startsWith('Kauf') ? `<p class="mut small" style="margin-top:10px">Bodenanteil: steht oft im Kaufvertrag; sonst hilft die Arbeitshilfe des Bundesfinanzministeriums zur Kaufpreisaufteilung. ${kauf ? `Belege der Kategorie „Kauf“: ${eur(kauf)}.` : ''}</p>` : ''}</div>`).join('')}`)}
  ${band(`<div class="row" style="justify-content:space-between"><h2 style="margin:0">Mieter</h2><button class="acc" data-act="addm">Mieter hinzufügen</button></div>
    ${mieter().map(m => `<div class="panel" style="margin-top:14px"><div class="fields">${MF.map(([k, l, ty]) => field(`m-${m.id}-${k}`, `data-m="${esc(m.id)}" data-f="${k}"`, l, ty, m[k])).join('')}</div>
      <div class="row end" style="margin-top:12px"><button class="danger" data-act="delm" data-id="${esc(m.id)}">Mieter löschen</button></div></div>`).join('') || '<p class="mut" style="margin-top:12px">Noch kein Mieter erfasst.</p>'}`)}`;
}

const SQL = `-- Alina: Tabelle und Ablage einrichten (einmalig im Supabase SQL Editor ausführen)
create table if not exists public.items (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  id text not null,
  kind text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.items enable row level security;
grant select, insert, update, delete on public.items to authenticated;
create policy "items_select" on public.items for select using (auth.uid() = user_id);
create policy "items_insert" on public.items for insert with check (auth.uid() = user_id);
create policy "items_update" on public.items for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "items_delete" on public.items for delete using (auth.uid() = user_id);

insert into storage.buckets (id, name, public) values ('belege', 'belege', false) on conflict (id) do nothing;
create policy "belege_select" on storage.objects for select using (bucket_id = 'belege' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "belege_insert" on storage.objects for insert with check (bucket_id = 'belege' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "belege_update" on storage.objects for update using (bucket_id = 'belege' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "belege_delete" on storage.objects for delete using (bucket_id = 'belege' and (storage.foldername(name))[1] = auth.uid()::text);`;

let installEvt = null;
function vE() {
  const c = LS.get('cloud', null) || DEFAULT_CLOUD, cl = mode() === 'cloud';
  const ios = /iPhone|iPad/i.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  return `${band(`<h1>Einstellungen</h1>`)}
  <section class="band"><div class="wrap g2">
    <div>
      <div class="panel"><h2>Abgleich iPhone ↔ PC</h2>
        <p>Status: <b>${cl ? (user ? 'Cloud aktiv – angemeldet als ' + esc(user.email) : 'Cloud eingerichtet, aber nicht angemeldet') : 'Nur auf diesem Gerät'}</b></p>
        ${user ? `<div class="row"><button data-act="logout">Abmelden</button><button data-act="refresh">Jetzt abgleichen</button><button data-act="migrate">Daten dieses Geräts in die Cloud übertragen</button></div>` : `
        <p class="small mut">Die Cloud ist schon eingerichtet. Einmal „Konto anlegen“ (E-Mail + eigenes Passwort), Bestätigungs-Mail öffnen, dann auf jedem Gerät mit denselben Daten „Anmelden“.</p>
        <div class="fields">
          <label class="f">E-Mail<input id="c-mail" type="email" autocomplete="username"></label>
          <label class="f">Passwort<input id="c-pw" type="password" autocomplete="current-password"></label>
        </div>
        <details><summary>Eigene Supabase-Verbindung (nur für Fachleute)</summary><div class="fields">
          <label class="f">Supabase Project URL<input id="c-url" value="${esc(c.url || '')}" placeholder="https://xxxx.supabase.co" autocomplete="off"></label>
          <label class="f">Supabase Publishable/anon Key<input id="c-key" value="${esc(c.key || '')}" placeholder="sb_publishable_… oder eyJ…" autocomplete="off"></label>
        </div></details>
        <div class="row" style="margin-top:12px"><button class="acc" data-act="login">Anmelden</button><button data-act="signup">Konto anlegen</button>${cl ? '<button data-act="local">Nur auf diesem Gerät arbeiten</button>' : ''}</div>`}
        <details><summary>Supabase einrichten (einmalig, ca. 10 Minuten)</summary><ol>
          <li>Auf supabase.com kostenlos registrieren und ein neues Projekt anlegen (Region Frankfurt).</li>
          <li>Links „SQL Editor“ öffnen, den Text unten einfügen und „Run“ drücken.</li>
          <li>Unter „Project Settings → API“ die Project URL und den Publishable (anon) Key kopieren und hier eintragen.</li>
          <li>„Konto anlegen“ drücken, die Bestätigungs-Mail öffnen, dann „Anmelden“. Auf dem zweiten Gerät dieselben Daten eintragen und anmelden.</li>
        </ol><button data-act="copysql">SQL kopieren</button><pre class="answer" style="font-size:12px;overflow-x:auto">${esc(SQL)}</pre>
        <p class="mut small">Die Cloud wird automatisch wach gehalten: GitHub tippt sie alle 2 Tage kurz an, damit das kostenlose Projekt nicht pausiert. Mach trotzdem ab und zu eine Sicherung.</p></details>
      </div>
    </div>
    <div>
      <div class="panel"><h2>Als App installieren</h2>
        ${standalone ? '<p><b>Alina läuft bereits als App.</b></p>' : ios ? '<p>iPhone: In Safari unten auf <b>Teilen</b> tippen, dann <b>Zum Home-Bildschirm</b>.</p>' : `<p>Windows: In Edge oder Chrome rechts in der Adressleiste auf das Symbol <b>App installieren</b> klicken.</p>${installEvt ? '<button class="acc" data-act="install">Jetzt installieren</button>' : ''}`}
      </div>
      <div class="panel"><h2>Datensicherung</h2>
        <p class="small mut">Eine ZIP-Datei mit allen Daten und Belegen – am besten im Ordner Alina\\Exporte ablegen.</p>
        <div class="row"><button data-act="backup">Sicherung herunterladen</button><label class="btn">Sicherung einspielen<input type="file" accept=".zip,application/zip" hidden data-restore></label></div>
      </div>
      <div class="panel"><h2>Über Alina</h2><p class="small mut">Alles ohne Gewähr – keine Rechts- oder Steuerberatung. Stand der Regeln: 2026.</p></div>
    </div>
  </div></section>`;
}

const V = { uebersicht: { h: vU }, belege: { h: vB, o: oB }, nebenkosten: { h: vN, o: oN }, steuer: { h: vS, o: oS }, wohnung: { h: vW }, einstellungen: { h: vE } };
const main = $('#main');
function applyOut() {
  const f = V[S.view].o; if (!f) return;
  for (const o of f()) { const e = document.getElementById(o.id); if (!e) continue; if (o.html != null) e.innerHTML = o.html; else e.textContent = o.text; if (o.cls) e.className = o.cls; }
  labelStacks();
}
function labelStacks() { // Spaltennamen für die Handy-Ansicht der Tabellen
  for (const t of main.querySelectorAll('table.stack')) {
    const hs = [...(t.tHead?.rows[0]?.cells || [])].map(c => c.textContent);
    for (const r of t.querySelectorAll('tbody tr')) [...r.cells].forEach((c, i) => { if (!c.dataset.l) c.dataset.l = hs[i] || ''; });
  }
}
function render() {
  const a = document.activeElement, fid = a && main.contains(a) ? a.id : null;
  main.innerHTML = V[S.view].h(); applyOut(); labelStacks();
  document.querySelectorAll('#nav a').forEach(x => x.classList.toggle('on', x.getAttribute('href') === '#' + S.view));
  if (fid) document.getElementById(fid)?.focus({ preventScroll: true });
}
let pend = false;
const editing = () => { const a = document.activeElement; return a && main.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'file'; };
function rerender() { if (editing() || !$('#dlg').hidden) { pend = true; applyOut(); return; } pend = false; render(); }
main.addEventListener('focusout', () => setTimeout(() => { if (pend && !editing() && $('#dlg').hidden) { pend = false; render(); } }, 50));
function fillYears() { const sel = $('#year'), ys = years(); if (!ys.includes(S.y)) ys.push(S.y); sel.innerHTML = ys.sort((a, b) => b - a).map(y => `<option${y === S.y ? ' selected' : ''}>${y}</option>`).join(''); }
function route() { const h = location.hash.slice(1); S.view = V[h] ? h : 'uebersicht'; render(); window.scrollTo(0, 0); }

/* ---------- Eingaben ---------- */
main.addEventListener('input', e => {
  const t = e.target, v = t.type === 'checkbox' ? t.checked : t.value, d = t.dataset;
  if (d.w) { const w = editData('wohnung'); w[d.w] = v; setItem('wohnung', 'wohnung', w); }
  else if (d.m) { const id = d.m, m = editData(id); m[d.f] = v; setItem(id, 'mieter', m); }
  else if (d.p) { const id = 'abr-' + S.y, A = editData(id); A.pos = A.pos || {}; const p = { ...(A.pos[d.p] || {}) }; if (d.f === 'on') p.aus = !v; else p[d.f] = v; A.pos[d.p] = p; setItem(id, 'abr', A); }
  else if (d.a) { const id = 'abr-' + S.y, A = editData(id); A[d.a] = { ...(A[d.a] || {}), [S.nm]: v }; setItem(id, 'abr', A); }
  else if (d.s) { const id = 'st-' + S.y, st = editData(id); st[d.s] = v; setItem(id, 'steuer', st); }
  else if (t.id === 'bq') S.f.q = v;
  else if (t.id === 'bk') S.f.k = v;
  else if (t.id === 'ball') S.f.all = v;
  else return;
  applyOut();
});
main.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'nm') { S.nm = t.value; render(); }
  else if (t.id === 'ball' || t.id === 'bk') { $('#blist').innerHTML = belegTable(); }
  else if (t.matches('[data-upl]')) { addFiles(t.files); t.value = ''; }
  else if (t.matches('[data-restore]')) { restore(t.files[0]); t.value = ''; }
});
main.addEventListener('click', e => {
  const yl = e.target.closest('[data-year]'); if (yl) { S.y = +yl.dataset.year; LS.set('y', S.y); fillYears(); if (location.hash === yl.getAttribute('href')) { e.preventDefault(); route(); } }
  const tr = e.target.closest('[data-open]'); if (tr) return openBeleg(tr.dataset.open);
  const b = e.target.closest('[data-act]'); if (!b) return;
  const act = ACT[b.dataset.act]; if (act) act(b, e);
});
main.addEventListener('keydown', e => { if (e.key === 'Enter') { const tr = e.target.closest('[data-open]'); if (tr) openBeleg(tr.dataset.open); } });
$('#year').addEventListener('change', e => { S.y = +e.target.value; LS.set('y', S.y); render(); });
$('#file').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
$('#scanbtn').addEventListener('click', openScan);
document.addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); document.body.classList.add('drop'); } });
document.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drop'); });
document.addEventListener('drop', e => { if (!e.dataTransfer?.files?.length) return; e.preventDefault(); document.body.classList.remove('drop'); addFiles(e.dataTransfer.files); });

const armed = new WeakMap();
function confirmClick(b, label) { if (armed.get(b)) return true; armed.set(b, 1); const old = b.textContent; b.textContent = label; setTimeout(() => { armed.delete(b); if (b.isConnected) b.textContent = old; }, 4000); return false; }

const ACT = {
  addm() { const id = 'm-' + uid(); setItem(id, 'mieter', { name: '', von: `${S.y}-01-01`, bis: '', personen: '1', kalt: '', nk: '', created: Date.now() }, 0); render(); setTimeout(() => document.getElementById(`m-${id}-name`)?.focus(), 30); },
  async delm(b) { if (!confirmClick(b, 'Wirklich löschen?')) return; await delItem(b.dataset.id); render(); },
  async reread(b) { b.disabled = true; await rereadBeleg(b.dataset.id); },
  nkpdf() { nkPDF(S.y, S.nm); },
  stpdf() { if (!libs()) return; saveFile(`Vermietung_${S.y}_Zusammenstellung.pdf`, stPDF(S.y).output('blob')); },
  csv() { saveFile(`Vermietung_${S.y}_Belegliste.csv`, new Blob([csv(S.y)], { type: 'text/csv' })); },
  zip: zipExport,
  copysql() { navigator.clipboard?.writeText(SQL).then(() => toast('SQL kopiert.'), () => toast('Bitte den Text markieren und kopieren.')); },
  async login() { await doAuth(false); },
  async signup() { await doAuth(true); },
  async logout() { await sb?.auth.signOut(); user = null; await reload(); },
  async refresh() { await flush(); await reload(); toast('Abgeglichen.'); },
  async local() { await sb?.auth.signOut().catch(() => { }); user = null; LS.set('mode', 'local'); reload(); },
  migrate: migrateLocal,
  async install() { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice.catch(() => { }); installEvt = null; render(); },
  backup,
};

/* ---------- Belege: hochladen, auslesen, bearbeiten ---------- */
function shrink(file, max, q) {
  return new Promise(res => {
    const u = URL.createObjectURL(file), im = new Image();
    im.onload = () => {
      const s = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * s); c.height = Math.round(im.naturalHeight * s);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
      URL.revokeObjectURL(u); c.toBlob(b => res(b || file), 'image/jpeg', q);
    };
    im.onerror = () => { URL.revokeObjectURL(u); res(file); };
    im.src = u;
  });
}
const toB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
let readQ = Promise.resolve();
async function saveBeleg(blob, type, name, ocr, extra = {}) {
  const isPdf = /pdf/.test(type), id = 'b-' + uid(), ext = isPdf ? 'pdf' : type === 'image/jpeg' ? 'jpg' : (type.split('/')[1] || 'bin');
  const path = `${id}.${ext}`;
  await Store.fput(path, blob);
  const readable = isPdf || /^image\/(jpeg|png|webp|gif)$/.test(type);
  setItem(id, 'beleg', { datum: '', firma: '', beschr: name, betrag: '', lohn: '', jahr: S.y, kat: 'sonstiges', bk: '', datei: path, typ: type, status: readable ? 'liest' : 'pruefen', created: Date.now(), ...extra }, 0);
  if (readable) readQ = readQ.then(() => readBeleg(id, blob, type, ocr));
  return id;
}
async function addFiles(files) {
  files = [...(files || [])]; if (!files.length) return;
  if (mode() === 'cloud' && !isCloud()) return toast('Bitte zuerst in den Einstellungen anmelden.');
  let n = 0;
  for (const f of files) {
    try {
      const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      if (!isPdf && !/^image\//.test(f.type) && !/\.(jpe?g|png|heic|webp)$/i.test(f.name)) { toast(f.name + ': nur Fotos und PDFs.'); continue; }
      if (isPdf && f.size > 25e6) { toast(f.name + ' ist größer als 25 MB.'); continue; }
      const name = f.name.replace(/\.[^.]+$/, '');
      if (isPdf) await saveBeleg(f, 'application/pdf', name);
      else {
        // Fotos werden automatisch wie ein Scan aufbereitet (zuschneiden, gerade ziehen, aufhellen)
        let sc = null; try { if (LS.get('scanAuto', true)) sc = await scanBlob(f); } catch (e) { console.warn('Scan', e); }
        if (sc) await saveBeleg(sc.blob, 'image/jpeg', name, null, { scan: true });
        else { const b = await shrink(f, 2000, 0.85); await saveBeleg(b, b.type || 'image/jpeg', name); }
      }
      n++;
    } catch (e) { toast('Hochladen fehlgeschlagen: ' + (e.message || e), 7000); }
  }
  if (n) { if (location.hash !== '#belege' && location.hash !== '#nebenkosten') location.hash = '#belege'; else rerender(); toast(`${n} Dokument${n > 1 ? 'e' : ''} gespeichert – wird gerade ausgelesen.`); }
}
/* ---------- Scannen: Blatt finden, gerade ziehen, wie gescannt aufhellen (alles auf dem Gerät) ---------- */
const loadImg = blob => new Promise((res, rej) => { const u = URL.createObjectURL(blob), im = new Image(); im.onload = () => { URL.revokeObjectURL(u); res(im); }; im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('Bild konnte nicht geöffnet werden')); }; im.src = u; });
const canvasOf = (src, w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0, w, h); return c; };
const toJpeg = (c, q = 0.82) => new Promise(res => c.toBlob(b => res(b), 'image/jpeg', q));
// Graustufen
function grayOf(c) { const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data, g = new Uint8ClampedArray(c.width * c.height); for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000; return g; }
// Blatt = größte helle Fläche; Ecken = äußerste Punkte in den Diagonalen
function findPaper(c) {
  const s = Math.min(1, 360 / Math.max(c.width, c.height)), w = Math.round(c.width * s), h = Math.round(c.height * s), N = w * h;
  const g = grayOf(canvasOf(c, w, h));
  const hist = new Array(256).fill(0); for (const v of g) hist[v]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = N - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; thr = t; } }
  const lab = new Int32Array(N), stack = new Int32Array(N); let bestL = 0, bestN = 0, L = 0;
  for (let p = 0; p < N; p++) {
    if (lab[p] || g[p] <= thr) continue;
    L++; let n = 0, sp = 0; stack[sp++] = p; lab[p] = L;
    while (sp) { const q = stack[--sp]; n++; const x = q % w, y = (q / w) | 0;
      if (x > 0 && !lab[q - 1] && g[q - 1] > thr) { lab[q - 1] = L; stack[sp++] = q - 1; }
      if (x < w - 1 && !lab[q + 1] && g[q + 1] > thr) { lab[q + 1] = L; stack[sp++] = q + 1; }
      if (y > 0 && !lab[q - w] && g[q - w] > thr) { lab[q - w] = L; stack[sp++] = q - w; }
      if (y < h - 1 && !lab[q + w] && g[q + w] > thr) { lab[q + w] = L; stack[sp++] = q + w; } }
    if (n > bestN) { bestN = n; bestL = L; }
  }
  if (bestN < N * 0.15 || bestN > N * 0.97) return null;
  let tl, tr, br, bl, a = Infinity, b = -Infinity, cc = -Infinity, d = Infinity;
  for (let p = 0; p < N; p++) if (lab[p] === bestL) { const x = p % w, y = (p / w) | 0;
    if (x + y < a) { a = x + y; tl = [x, y]; } if (x + y > b) { b = x + y; br = [x, y]; }
    if (x - y > cc) { cc = x - y; tr = [x, y]; } if (x - y < d) { d = x - y; bl = [x, y]; } }
  const Q = [tl, tr, br, bl].map(([x, y]) => [(x + 0.5) / s, (y + 0.5) / s]);
  const area = Math.abs(Q.reduce((acc, p, i) => { const q = Q[(i + 1) % 4]; return acc + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  if (area < c.width * c.height * 0.15) return null;
  // Rand nicht mitnehmen: wenn das Blatt fast das ganze Bild füllt, lohnt das Zuschneiden nicht
  if (area > c.width * c.height * 0.92) return null;
  return Q;
}
// Projektive Abbildung Ziel-Rechteck → Viereck im Foto
function homography(dst, src) {
  const A = [], B = [];
  for (let i = 0; i < 4; i++) { const [x, y] = dst[i], [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v); }
  for (let i = 0; i < 8; i++) { let m = i; for (let r = i + 1; r < 8; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    [A[i], A[m]] = [A[m], A[i]]; [B[i], B[m]] = [B[m], B[i]];
    for (let r = 0; r < 8; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let k = i; k < 8; k++) A[r][k] -= f * A[i][k]; B[r] -= f * B[i]; } }
  return B.map((v, i) => v / A[i][i]).concat(1);
}
function warpGray(c, Q) {
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  let W = Math.max(dist(Q[0], Q[1]), dist(Q[3], Q[2])), H = Math.max(dist(Q[0], Q[3]), dist(Q[1], Q[2]));
  const k = Math.min(1, 2000 / Math.max(W, H)); W = Math.round(W * k); H = Math.round(H * k);
  const h = homography([[0, 0], [W - 1, 0], [W - 1, H - 1], [0, H - 1]], Q), sw = c.width, sh = c.height, g = grayOf(c), out = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const z = h[6] * x + h[7] * y + 1, u = (h[0] * x + h[1] * y + h[2]) / z, v = (h[3] * x + h[4] * y + h[5]) / z;
    const x0 = Math.max(0, Math.min(sw - 2, u | 0)), y0 = Math.max(0, Math.min(sh - 2, v | 0)), fx = Math.min(1, Math.max(0, u - x0)), fy = Math.min(1, Math.max(0, v - y0)), i = y0 * sw + x0;
    out[y * W + x] = (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + sw] * (1 - fx) + g[i + sw + 1] * fx) * fy;
  }
  return { g: out, w: W, h: H };
}
// Schatten und Grauschleier entfernen: jedes Pixel durch die Papierhelligkeit in seiner Umgebung teilen
function scanLook(g, w, h) {
  const B = Math.max(16, Math.round(Math.max(w, h) / 45)), bw = Math.ceil(w / B), bh = Math.ceil(h / B), mx = new Uint8ClampedArray(bw * bh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = g[y * w + x], k = ((y / B) | 0) * bw + ((x / B) | 0); if (v > mx[k]) mx[k] = v; }
  const sm = document.createElement('canvas'); sm.width = bw; sm.height = bh; const sx = sm.getContext('2d'), si = sx.createImageData(bw, bh);
  for (let k = 0; k < mx.length; k++) { si.data[k * 4] = si.data[k * 4 + 1] = si.data[k * 4 + 2] = mx[k]; si.data[k * 4 + 3] = 255; }
  sx.putImageData(si, 0, 0);
  const bgC = document.createElement('canvas'); bgC.width = w; bgC.height = h; const bx = bgC.getContext('2d', { willReadFrequently: true });
  bx.imageSmoothingEnabled = true; bx.imageSmoothingQuality = 'high'; bx.filter = `blur(${Math.round(B * 0.8)}px)`; bx.drawImage(sm, 0, 0, w, h);
  const bg = bx.getImageData(0, 0, w, h).data;
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'), img = x.createImageData(w, h), o = img.data;
  for (let i = 0, j = 0; j < g.length; i += 4, j++) { const v = g[j] / Math.max(60, bg[i]), t = v >= 0.86 ? 255 : 255 * Math.pow(Math.max(0, v - 0.1) / 0.76, 1.6); o[i] = o[i + 1] = o[i + 2] = t; o[i + 3] = 255; }
  x.putImageData(img, 0, 0);
  return c;
}
// Foto → Scan (JPEG). found = Blatt erkannt und gerade gezogen
async function scanBlob(file) {
  const im = await loadImg(file), k = Math.min(1, 2400 / Math.max(im.naturalWidth, im.naturalHeight));
  const c = canvasOf(im, Math.round(im.naturalWidth * k), Math.round(im.naturalHeight * k));
  const Q = findPaper(c);
  const r = Q ? warpGray(c, Q) : { g: grayOf(c), w: c.width, h: c.height };
  return { blob: await toJpeg(scanLook(r.g, r.w, r.h)), found: !!Q };
}
// Seiten eines gespeicherten Belegs als Bilder (für Vorschau und Zusammenfügen)
async function pdfDoc(blob) {
  if (!pdfLib) { pdfLib = await import(PDFJS + 'pdf.min.mjs'); pdfLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs'; }
  return pdfLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
}
async function pagesOf(blob, type, max = 12) {
  if (!/pdf/.test(type || blob.type)) return [blob];
  const pdf = await pdfDoc(blob), out = [];
  for (let i = 1; i <= Math.min(pdf.numPages, max); i++) {
    const pg = await pdf.getPage(i), vp = pg.getViewport({ scale: 2 }), c = document.createElement('canvas');
    c.width = vp.width; c.height = vp.height; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: x, viewport: vp }).promise; out.push(await toJpeg(c, 0.85));
  }
  return out;
}
// Bilder → ein PDF (jede Seite im Seitenverhältnis des Bildes, 210 mm breit)
async function makePdf(blobs) {
  if (!window.jspdf?.jsPDF) throw new Error('PDF-Funktion lädt noch – bitte gleich nochmal.');
  let doc = null;
  for (const b of blobs) {
    const im = await loadImg(b), wmm = 210, hmm = Math.round(210 * im.naturalHeight / im.naturalWidth);
    const fmt = [wmm, hmm], ori = hmm >= wmm ? 'p' : 'l';
    if (!doc) doc = new window.jspdf.jsPDF({ unit: 'mm', format: fmt, orientation: ori }); else doc.addPage(fmt, ori);
    doc.addImage(new Uint8Array(await b.arrayBuffer()), 'JPEG', 0, 0, wmm, hmm);
  }
  return doc.output('blob');
}
// Scan-Fenster: Kamera öffnet sich am Handy, beliebig viele Seiten, am Ende ein Dokument
function openScan() {
  if (mode() === 'cloud' && !isCloud()) return toast('Bitte zuerst in den Einstellungen anmelden.');
  const D = $('#dlg'), pages = [];
  D.innerHTML = `<div class="box" role="dialog" aria-modal="true" aria-label="Scannen"><h2>Scannen</h2>
    <p class="mut">Blatt auf einen dunklen Untergrund legen und von oben fotografieren. Alina schneidet es zu, zieht es gerade und macht es wie gescannt. Für mehrseitige Dokumente einfach weitere Seiten fotografieren.</p>
    <div class="scanpages" id="sc-pages"></div>
    <div class="row" style="margin-top:14px"><label class="btn acc" id="sc-add">Seite fotografieren<input type="file" accept="image/*" capture="environment" hidden id="sc-cam"></label>
    <button id="sc-done" disabled>Fertig – als ein Dokument speichern</button><button id="sc-x">Abbrechen</button></div></div>`;
  D.hidden = false;
  const draw = () => {
    $('#sc-pages').innerHTML = pages.map((p, i) => `<figure><img src="${p.url}" alt="Seite ${i + 1}"><figcaption>Seite ${i + 1}${p.found ? '' : ' · <span class="acc-t">Blatt nicht erkannt – nur aufgehellt</span>'}<br><button data-rm="${i}" class="small">Entfernen</button></figcaption></figure>`).join('') || '<p class="mut small">Noch keine Seite.</p>';
    $('#sc-done').disabled = !pages.length;
    $('#sc-add').firstChild.textContent = pages.length ? 'Weitere Seite fotografieren' : 'Seite fotografieren';
  };
  const close = () => { pages.forEach(p => URL.revokeObjectURL(p.url)); D.hidden = true; D.innerHTML = ''; };
  draw();
  $('#sc-x').onclick = close;
  $('#sc-pages').onclick = e => { const i = e.target.dataset.rm; if (i == null) return; URL.revokeObjectURL(pages[i].url); pages.splice(+i, 1); draw(); };
  $('#sc-cam').onchange = async e => {
    const files = [...e.target.files]; e.target.value = '';
    for (const f of files) { toast('Seite wird aufbereitet …'); try { const r = await scanBlob(f); pages.push({ ...r, url: URL.createObjectURL(r.blob) }); draw(); } catch (er) { toast('Foto konnte nicht verarbeitet werden: ' + (er.message || er)); } }
  };
  $('#sc-done').onclick = async e => {
    e.currentTarget.disabled = true; e.currentTarget.textContent = 'Wird gespeichert …';
    try {
      const imgs = pages.map(p => p.blob), blob = pages.length > 1 ? await makePdf(imgs) : imgs[0];
      await saveBeleg(blob, pages.length > 1 ? 'application/pdf' : 'image/jpeg', 'Scan', imgs, { scan: true, seiten: pages.length });
      close(); if (location.hash !== '#belege') location.hash = '#belege'; else rerender();
      toast(`Scan mit ${pages.length} Seite${pages.length > 1 ? 'n' : ''} gespeichert – wird gerade ausgelesen.`);
    } catch (er) { toast('Speichern fehlgeschlagen: ' + (er.message || er), 7000); e.currentTarget.disabled = false; }
  };
}
// Seite an einen Beleg anhängen (z. B. Rückseite) – ergibt ein PDF
async function appendPages(id, addBlobs, addType) {
  const b = get(id); if (!b) return;
  const old = await Store.fget(b.datei), a = await pagesOf(old, b.typ), more = [];
  for (const x of addBlobs) more.push(...await pagesOf(x, addType));
  const pdf = await makePdf([...a, ...more]), path = `${id}.pdf`;
  await Store.fput(path, pdf);
  if (b.datei !== path) await Store.fdel(b.datei).catch(() => { });
  const d = editData(id); d.datei = path; d.typ = 'application/pdf'; d.seiten = a.length + more.length; setItem(id, 'beleg', d, 0);
}
async function mergeInto(targetId, fromId) {
  const f = get(fromId), t = get(targetId); if (!f || !t) return;
  const blob = await Store.fget(f.datei);
  await appendPages(targetId, [blob], f.typ);
  const d = editData(targetId);
  for (const k of ['betrag', 'datum', 'lohn']) if (!d[k] && f[k]) d[k] = f[k];
  if (f.keys) d.keys = [...new Set([...(d.keys || []), ...f.keys])];
  setItem(targetId, 'beleg', d, 0);
  await Store.fdel(f.datei).catch(() => { }); await delItem(fromId);
  for (const o of belege()) if (o.zu === fromId) { const x = editData(o.id); x.zu = targetId; setItem(o.id, 'beleg', x, 0); }
}
// Erkennungsmerkmale eines Dokuments: Absender und lange Nummern (Kassenzeichen, Aktenzeichen, Rechnungsnummer)
function docKeys(text, firma) {
  const low = text.toLowerCase(), k = new Set();
  for (const m of low.matchAll(/(?<![\d.,])\d[\d ./-]{5,}\d(?![\d,])/g)) { const n = m[0].replace(/[^\d]/g, ''); if (n.length >= 6 && n.length <= 20 && !/^(19|20)\d{6}$/.test(n)) k.add('n' + n); }
  const f = (firma || '').toLowerCase().match(/[a-zäöüß]{5,}/g) || [];
  for (const w of f.slice(0, 3)) if (!/gmbh|straße|strasse|postfach/.test(w)) k.add('w' + w);
  for (const w of ['landesjustizkasse', 'justizkasse', 'amtsgericht', 'finanzamt', 'notar', 'stadtwerke', 'sparkasse', 'volksbank', 'versicherung']) if (low.includes(w)) k.add('w' + w);
  return [...k].slice(0, 40);
}
// Gehört ein neues Dokument zu einem kurz vorher hochgeladenen? (gleiche Nummer, oder gleicher Absender und ohne eigenen Betrag)
function findPartner(id, keys, hasAmount) {
  const me = get(id), t0 = me?.created || Date.now();
  let best = null, bestS = 0;
  for (const o of belege()) {
    if (o.id === id || !o.keys || Math.abs((o.created || 0) - t0) > 30 * 60e3) continue;
    const ok = new Set(o.keys), nums = keys.filter(k => k[0] === 'n' && ok.has(k)).length, words = keys.filter(k => k[0] === 'w' && ok.has(k)).length;
    const s = nums * 3 + words + (hasAmount ? 0 : 1);
    if ((nums >= 1 || (words >= 1 && !hasAmount)) && s > bestS) { best = o; bestS = s; }
  }
  return best;
}

/* ---------- Kostenlose Texterkennung (läuft auf dem Gerät) ---------- */
const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const loadScript = src => new Promise((res, rej) => { if ([...document.scripts].some(s => s.src === src)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Texterkennung konnte nicht geladen werden (Internet?).')); document.head.appendChild(s); });
let ocrWorker = null, pdfLib = null;
async function ocrImage(src) {
  if (!ocrWorker) { await loadScript(TESS); ocrWorker = await window.Tesseract.createWorker('deu'); }
  const { data } = await ocrWorker.recognize(src);
  return data.text || '';
}
async function pdfText(blob) {
  if (!pdfLib) { pdfLib = await import(PDFJS + 'pdf.min.mjs'); pdfLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs'; }
  const pdf = await pdfLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  let t = '';
  for (let i = 1; i <= Math.min(pdf.numPages, 4); i++) {
    const tc = await (await pdf.getPage(i)).getTextContent();
    let last = null;
    for (const it of tc.items) { const y = Math.round(it.transform[5]); t += (last !== null && Math.abs(y - last) > 2 ? '\n' : ' ') + it.str; last = y; }
    t += '\n';
  }
  if (t.replace(/\s/g, '').length > 40) return t;
  // eingescanntes PDF: erste Seite als Bild erkennen
  const pg = await pdf.getPage(1), vp = pg.getViewport({ scale: 2 }), c = document.createElement('canvas');
  c.width = vp.width; c.height = vp.height;
  await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  return ocrImage(c);
}

// Regeln: Text → Kategorie, Betriebskostenart, Beschreibung, Hinweis (Reihenfolge = Vorrang)
const REGELN = [
  [/grundsteuer/, 'grundsteuer', 'grundsteuer', 'Grundsteuerbescheid', 'Grundsteuer ist absetzbar und darf auf den Mieter umgelegt werden.'],
  // Kauf und Finanzierung – Reihenfolge ist wichtig (die Texte erwähnen sich oft gegenseitig)
  [/grunderwerbsteuer|grunderwerbssteuer/, 'kauf', '', 'Grunderwerbsteuerbescheid', 'Kaufnebenkosten: erhöhen die Anschaffungskosten und laufen über die AfA (macht der Steuerberater).'],
  [/^(?![\s\S]*(kostenberechnung|kostenrechnung|rechnungsbetrag|zu zahlen|zahlbetrag|gesamtbetrag))(?=[\s\S]*kaufvertrag)[\s\S]*(urkundenrolle|ur\.?-?\s?nr|verhandelt|beurkundet|vor mir)/, 'kauf', '', 'Kaufvertrag', 'Wichtigste Unterlage für den Steuerberater (Kaufpreis, Übergang Nutzen/Lasten).'],
  [/^(?=[\s\S]*(grundschuld|hypothek))(?=[\s\S]*(eigentumsumschreibung|eintragung de[sr] eigentümer|auflassung|eigentumswechsel|eigentumsübergang))/, 'kauf', '', 'Notar-/Grundbuchkosten (Kauf + Grundschuld)', 'Enthält Kauf- UND Grundschuld-Positionen: Die Grundschuld-Kosten sind sofort absetzbar (wie Zinsen), der Rest läuft über die AfA. Betrag aufteilen oder dem Steuerberater überlassen.'],
  [/grundschuld|hypothek/, 'zinsen', '', 'Grundschuld (Finanzierungskosten)', 'Kosten für die Grundschuld sind Geldbeschaffungskosten: sofort absetzbar, in der Anlage V zusammen mit den Schuldzinsen.'],
  [/justizkasse|amtsgericht|gerichtskasse|grundbuchamt/, 'kauf', '', 'Grundbuchkosten', 'Eintragung als Eigentümer: Kaufnebenkosten, laufen über die AfA (macht der Steuerberater).'],
  [/notar/, 'kauf', '', 'Notarrechnung', 'Notarkosten für den Kauf erhöhen die Anschaffungskosten und laufen über die AfA (macht der Steuerberater).'],
  [/grundbuch|auflassung|vormerkung/, 'kauf', '', 'Grundbuchkosten', 'Kaufnebenkosten: laufen über die AfA (macht der Steuerberater).'],
  [/makler|courtage|maklerprovision/, 'kauf', '', 'Maklerrechnung', 'Kaufnebenkosten: laufen über die AfA (macht der Steuerberater).'],
  [/darlehensvertrag|kreditvertrag/, 'zinsen', '', 'Darlehensvertrag', 'Für den Steuerberater. Absetzbar sind nur die Zinsen, nicht die Tilgung.'],
  [/zinsbescheinigung|darlehen|sollzins|zinsen|tilgung|baufinanzierung/, 'zinsen', '', 'Darlehen / Zinsen', 'Nur die Zinsen sind absetzbar, nicht die Tilgung.'],
  [/rauchmelder|rauchwarnmelder/, 'bk', 'sonstige', 'Rauchmelder-Wartung', 'Wartung der Rauchmelder ist umlagefähig (Miete der Geräte meist nicht).'],
  [/schornsteinfeger|kaminkehrer|feuerstätten|feuerstättenschau|emissionsmessung/, 'bk', 'schornstein', 'Schornsteinfeger', 'Umlagefähig; der Arbeitsanteil zählt für § 35a.'],
  [/abwasser|schmutzwasser|niederschlagswasser|entwässerung|kanalgebühr/, 'bk', 'abwasser', 'Abwasser', 'Umlagefähig, wenn du die Rechnung zahlst und nicht der Mieter direkt.'],
  [/trinkwasser|wasserversorgung|wasserverbrauch|frischwasser|wasserzähler|wassergeld/, 'bk', 'wasser', 'Wasser', 'Umlagefähig, wenn du die Rechnung zahlst und nicht der Mieter direkt.'],
  [/abfall|müll|restmüll|biotonne|tonne/, 'bk', 'muell', 'Müllabfuhr', 'Umlagefähig, wenn du die Gebühr zahlst.'],
  [/straßenreinigung|winterdienst|schneeräum/, 'bk', 'strasse', 'Straßenreinigung / Winterdienst', 'Umlagefähig.'],
  [/heizöl|erdgas|gaslieferung|gasabrechnung|fernwärme|pellets|flüssiggas|heizungswartung|brennerwartung|wartung (der )?heizung/, 'bk', 'heizung', 'Heizung', 'Umlagefähig, wenn du Brennstoff bzw. Wartung bezahlst.'],
  [/wohngebäude|gebäudeversicherung|elementar|haus- und grund|grundbesitzerhaftpflicht/, 'versicherung', 'versicherung', 'Gebäudeversicherung', 'Absetzbar und auf den Mieter umlegbar.'],
  [/versicherung|versicherungsschein|beitragsrechnung/, 'versicherung', '', 'Versicherung', 'Vermieter-Haftpflicht und Rechtsschutz sind absetzbar.'],
  [/garten|rasen|baumschnitt|hecke/, 'bk', 'garten', 'Gartenpflege', 'Umlagefähig, wenn der Mietvertrag es vorsieht.'],
  [/ungeziefer|schädling/, 'bk', 'reinigung', 'Ungezieferbekämpfung', 'Laufende Bekämpfung ist umlagefähig.'],
  [/allgemeinstrom|außenbeleuchtung/, 'bk', 'strom', 'Allgemeinstrom', 'Umlagefähig.'],
  [/einbauküche|küche|möbel|spülmaschine|geschirrspüler|kühlschrank|herd|backofen/, 'einrichtung', '', 'Einrichtung', 'Einbauküche über 10 Jahre abschreiben; Einzelgeräte bis 800 € netto sofort.'],
  [/reparatur|instandsetzung|sanitär|heizungsbau|elektro|maler|dachdecker|fliesen|installation|austausch|handwerk|montage|ersatzteil/, 'reparatur', '', 'Reparatur', 'Sofort absetzbar. In den ersten 3 Jahren nach Kauf 15-%-Grenze beachten.'],
  [/kontoführung|steuerberat|rechtsanwalt|porto|inserat|immobilienscout|immowelt|haus & grund|haus und grund/, 'verwaltung', '', 'Verwaltung', 'Absetzbar als Werbungskosten.'],
  [/mietvertrag|kaution/, 'miete', '', 'Mietvertrag', ''],
];
const MONEY = /(?<![\d,.])(\d{1,3}(?:[.\s]\d{3})+|\d+),(\d{2})(?!\d)/g;
const moneyIn = s => [...s.matchAll(MONEY)].map(m => +(m[1].replace(/[.\s]/g, '') + '.' + m[2])).filter(v => v > 0 && v < 1e7);
function parseBeleg(text) {
  const t = text.replace(/\r/g, ''), low = t.toLowerCase();
  const lines = t.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const r = {};
  // Betrag: Zeile mit Schlüsselwort, sonst größter Betrag
  const KEYS = [/gesamtbetrag|rechnungsbetrag|endbetrag|zahlbetrag|zu zahlen|zahlungsbetrag|festgesetzt|jahressteuer|jahresbetrag|jahresbeitrag|jahresgebühr/, /brutto|gesamtsumme|summe|gesamt|betrag/];
  for (const k of KEYS) {
    for (const l of lines) if (k.test(l.toLowerCase()) && !/netto|mwst|\bust\b|umsatzsteuer|messbetrag|abschlag|vorauszahlung/.test(l.toLowerCase())) { const v = moneyIn(l); if (v.length) { r.betrag = Math.max(...v); break; } }
    if (r.betrag) break;
  }
  if (!r.betrag) { const all = moneyIn(t); if (all.length) r.betrag = Math.max(...all); }
  // Lohnkosten für § 35a
  for (const l of lines) if (/arbeitskosten|lohnkosten|lohnanteil|arbeitslohn|arbeitsleistung|§ ?35a/.test(l.toLowerCase())) { const v = moneyIn(l); if (v.length) { r.lohn = Math.max(...v); break; } }
  // Datum
  const DATE = /(?<!\d)(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?!\d)/g;
  const iso = m => { let y = +m[3]; if (y < 100) y += 2000; const d = +m[1], mo = +m[2]; return d >= 1 && d <= 31 && mo >= 1 && mo <= 12 && y > 1990 && y < 2100 ? `${y}-${p2(mo)}-${p2(d)}` : null; };
  for (const l of lines) if (/rechnungsdatum|datum|bescheid vom|ausgestellt/.test(l.toLowerCase())) { for (const m of l.matchAll(DATE)) { const d = iso(m); if (d) { r.datum = d; break; } } if (r.datum) break; }
  if (!r.datum) for (const m of t.matchAll(DATE)) { const d = iso(m); if (d) { r.datum = d; break; } }
  // Jahr: Abrechnungszeitraum oder "für das Jahr"
  const fj = low.match(/(?:für das (?:kalender)?jahr|jahr|abrechnungsjahr|veranlagungsjahr|zeitraum|bescheinigung)\D{0,25}(20\d{2})/);
  const zr = [...t.matchAll(/(\d{1,2}\.\d{1,2}\.(\d{4}))\s*(?:-|–|bis)\s*(\d{1,2}\.\d{1,2}\.(\d{4}))/g)];
  r.jahr = zr.length ? +zr[0][4] : fj ? +fj[1] : r.datum ? +r.datum.slice(0, 4) : null;
  // Firma: Zeile mit Rechtsform/Behörde, sonst erste sinnvolle Zeile
  const FIRMA = /\b(gmbh|ag|kg|e\.\s?k\.|ohg|gbr|mbh|stadtwerke|gemeinde|stadt |markt |landratsamt|zweckverband|versicherung|bank|sparkasse|volksbank|landesjustizkasse|justizkasse|amtsgericht|finanzamt|notar|notariat)\b/i;
  r.firma = ((lines.slice(0, 25).find(l => FIRMA.test(l) && l.length < 70) || lines.slice(0, 8).find(l => /[a-zäöü]{3}/i.test(l) && !/\d{5}|rechnung|seite|datum|kunde|tel|fax|www|@/i.test(l) && l.length < 60) || '').replace(/[|_*•=®©]/g, '').trim()).split(/\s*,\s*/)[0].trim();
  // Kategorie
  const hit = REGELN.find(([re]) => re.test(low));
  if (hit) { r.kat = hit[1]; r.bk = hit[2]; r.beschr = hit[3]; r.hinweis = hit[4]; }
  if (r.beschr === 'Kaufvertrag') delete r.betrag; // der Kaufpreis ist keine Ausgabe – die AfA ermittelt der Steuerberater
  return r;
}
async function readBeleg(id, blob, type, ocr) {
  try {
    let text = '';
    if (ocr && ocr.length) { for (const o of ocr.slice(0, 4)) text += (await ocrImage(o)) + '\n'; }
    else text = type === 'application/pdf' ? await pdfText(blob) : await ocrImage(blob);
    if (!get(id)) return;
    const r = parseBeleg(text), d = editData(id);
    if (r.datum) d.datum = r.datum;
    if (r.firma) d.firma = r.firma.slice(0, 120);
    if (r.beschr) d.beschr = (r.beschr + (r.firma ? ' – ' + r.firma : '')).slice(0, 140);
    if (r.betrag) d.betrag = fin(r.betrag);
    if (r.lohn && r.lohn < (r.betrag || Infinity)) d.lohn = fin(r.lohn);
    if (r.jahr > 1990 && r.jahr < 2100) d.jahr = r.jahr;
    if (r.kat && KATK.has(r.kat)) d.kat = r.kat;
    d.bk = BKK.has(r.bk) ? r.bk : '';
    if (r.hinweis) d.hinweis = r.hinweis;
    d.status = 'pruefen'; delete d.fehler;
    d.keys = docKeys(text, r.firma);
    let partner = findPartner(id, d.keys, !!r.betrag);
    delete d.zu; delete d.doppelt;
    // gleicher Betrag und gleiche Nummer → wohl dieselbe Rechnung nochmal, keine weitere Seite
    if (partner && r.betrag && Math.abs(num(partner.betrag) - r.betrag) < 0.01) { d.doppelt = partner.id; await setItem(id, 'beleg', d, 0); toast(`Achtung: Das ist wohl dieselbe Rechnung wie „${partner.firma || 'Beleg'}“ (gleicher Betrag). Unter Belege prüfen und ggf. löschen.`, 9000); rerender(); return; }
    if (partner) d.zu = partner.id;
    await setItem(id, 'beleg', d, 0);
    if (partner) { toast(`Das sieht aus wie eine weitere Seite von „${partner.firma || partner.beschr || 'Beleg'}“. Unter Belege mit einem Klick zusammenfügen.`, 9000); rerender(); return; }
    const wo = d.bk ? 'Nebenkostenabrechnung und Steuer' : d.kat === 'kauf' ? 'Kaufunterlagen für den Steuerberater' : d.kat === 'miete' ? 'Mietunterlagen' : d.kat === 'sonstiges' ? 'Sonstiges – bitte Kategorie prüfen' : 'Steuer (Werbungskosten)';
    toast(`„${(d.beschr || 'Dokument').split(' – ')[0]}“ eingeordnet: ${katName(d.kat)} → ${wo}${r.betrag ? ', ' + eur(r.betrag) : ''}. Unter Belege kurz prüfen.`, 8000);
  } catch (e) {
    if (!get(id)) return;
    const d = editData(id); d.status = 'fehler'; d.fehler = e?.message || String(e); await setItem(id, 'beleg', d, 0);
  }
  rerender();
}
async function rereadBeleg(id) {
  const b = belege().find(x => x.id === id); if (!b) return;
  const blob = await Store.fget(b.datei).catch(() => null); if (!blob) return toast('Datei nicht gefunden.');
  const d = editData(id); d.status = 'liest'; setItem(id, 'beleg', d, 0); rerender();
  readQ = readQ.then(() => readBeleg(id, blob, b.typ || blob.type));
}
let dlgUrl = null;
async function openBeleg(id) {
  const b = belege().find(x => x.id === id); if (!b) return;
  const D = $('#dlg');
  D.innerHTML = `<div class="box" role="dialog" aria-modal="true" aria-label="Beleg bearbeiten"><div class="g2">
    <div><h2>Beleg</h2>
      ${b.status === 'fehler' ? `<p class="alert">Auslesen fehlgeschlagen: ${esc(b.fehler || '')}</p>` : ''}
      ${b.zu && get(b.zu) ? `<div class="alert">Das sieht aus wie eine <b>weitere Seite</b> von „${esc(get(b.zu).firma || get(b.zu).beschr || 'Beleg')}“${get(b.zu).datum ? ' vom ' + esc(dDE(get(b.zu).datum)) : ''}. <div class="row" style="margin-top:8px"><button class="acc" id="d-merge">Zu einem Dokument zusammenfügen</button><button id="d-nomerge">Gehört nicht dazu</button></div></div>` : ''}
      ${b.doppelt && get(b.doppelt) ? `<div class="alert">Das ist wohl <b>dieselbe Rechnung</b> wie „${esc(get(b.doppelt).firma || 'Beleg')}“ (gleiche Nummer und gleicher Betrag). Falls doppelt hochgeladen: unten löschen. <div class="row" style="margin-top:8px"><button id="d-nodup">Ist keine Doppelung</button></div></div>` : ''}
      ${b.hinweis ? `<p class="small"><b>Hinweis:</b> ${esc(b.hinweis)}</p>` : ''}
      <div class="fields">
        <label class="f">Datum<input id="d-datum" type="date" value="${esc(b.datum)}"></label>
        <label class="f">Zuordnung zum Jahr<input id="d-jahr" inputmode="numeric" value="${esc(b.jahr)}"></label>
        <label class="f">Firma / Aussteller<input id="d-firma" value="${esc(b.firma)}"></label>
        <label class="f">Betrag brutto (€)<input id="d-betrag" class="num" inputmode="decimal" value="${esc(b.betrag)}"></label>
        <label class="f">Kategorie<select id="d-kat">${KAT.map(([k, l]) => `<option value="${k}"${b.kat === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label class="f">Betriebskostenart (umlagefähig)<select id="d-bk"><option value="">– nicht umlagefähig –</option>${BK.map(([k, l]) => `<option value="${k}"${b.bk === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        <label class="f">davon Lohnkosten (€)<input id="d-lohn" class="num" inputmode="decimal" value="${esc(b.lohn)}"></label>
      </div>
      <label class="f" style="margin-top:12px">Beschreibung<input id="d-beschr" value="${esc(b.beschr)}"></label>
      <label class="f" style="margin-top:12px">Notiz<textarea id="d-notiz">${esc(b.notiz || '')}</textarea></label>
      ${belege().length > 1 ? `<details class="small" style="margin-top:12px"><summary>Gehört dieser Beleg als weitere Seite zu einem anderen?</summary><div class="row" style="margin-top:8px;align-items:flex-end"><label class="f" style="flex:1">Anhängen an<select id="d-to"><option value="">– Beleg auswählen –</option>${belege().filter(o => o.id !== id).sort((x, y) => (y.created || 0) - (x.created || 0)).map(o => `<option value="${o.id}">${esc((o.datum ? dDE(o.datum) + ' · ' : '') + (o.firma || o.beschr || 'Beleg').slice(0, 50) + (num(o.betrag) ? ' · ' + eur(num(o.betrag)) : ''))}</option>`).join('')}</select></label><button id="d-tomerge">Anhängen</button></div><p class="mut">Die Seiten dieses Belegs kommen hinten an den gewählten Beleg. Dieser Eintrag verschwindet dann.</p></details>` : ''}
      <div class="row" style="margin-top:16px"><button class="acc" id="d-save">Speichern</button><button id="d-close">Schließen</button>${hasKey() ? '<button id="d-read">Neu auslesen</button>' : ''}<label class="btn">Seite hinzufügen<input type="file" accept="image/*,application/pdf" multiple hidden id="d-addp"></label>${!/pdf/.test(b.typ || '') && !b.scan ? '<button id="d-scan">Als Scan aufbereiten</button>' : ''}<button class="danger" id="d-del">Löschen</button></div>
    </div>
    <div class="prev" id="d-prev">Vorschau wird geladen …</div>
  </div></div>`;
  D.hidden = false;
  const close = () => { D.hidden = true; D.innerHTML = ''; if (dlgUrl) URL.revokeObjectURL(dlgUrl); dlgUrl = null; if (pend) rerender(); };
  $('#d-close').onclick = close;
  D.onclick = e => { if (e.target === D) close(); };
  D.onkeydown = e => { if (e.key === 'Escape') close(); };
  $('#d-save').onclick = () => {
    const d = editData(id);
    for (const k of ['datum', 'firma', 'betrag', 'kat', 'bk', 'lohn', 'beschr', 'notiz']) d[k] = $('#d-' + k).value;
    d.jahr = +$('#d-jahr').value || S.y; d.status = 'ok';
    setItem(id, 'beleg', d, 0); close(); render(); toast('Beleg gespeichert.');
  };
  $('#d-del').onclick = async e => { if (!confirmClick(e.currentTarget, 'Wirklich löschen?')) return; await Store.fdel(b.datei); await delItem(id); close(); render(); toast('Beleg gelöscht.'); };
  const rd = $('#d-read'); if (rd) rd.onclick = () => { close(); rereadBeleg(id); };
  const busy = (btn, t) => { if (btn) { btn.disabled = true; btn.textContent = t; } };
  const mg = $('#d-merge'); if (mg) mg.onclick = async e => { busy(e.currentTarget, 'Wird zusammengefügt …'); try { const t = b.zu; await mergeInto(t, id); close(); render(); toast('Zusammengefügt – jetzt ein Dokument mit allen Seiten.'); openBeleg(t); } catch (er) { toast('Zusammenfügen fehlgeschlagen: ' + (er.message || er), 7000); close(); } };
  const tm = $('#d-tomerge'); if (tm) tm.onclick = async e => { const t = $('#d-to').value; if (!t) { toast('Bitte zuerst den Beleg auswählen.'); return; } busy(e.currentTarget, 'Wird angehängt …'); try { await mergeInto(t, id); close(); render(); toast('Angehängt – jetzt ein Dokument mit allen Seiten.'); openBeleg(t); } catch (er) { toast('Anhängen fehlgeschlagen: ' + (er.message || er), 7000); close(); } };
  const nd = $('#d-nodup'); if (nd) nd.onclick = () => { const d = editData(id); delete d.doppelt; setItem(id, 'beleg', d, 0); close(); render(); };
  const nm = $('#d-nomerge'); if (nm) nm.onclick = () => { const d = editData(id); delete d.zu; setItem(id, 'beleg', d, 0); close(); render(); };
  $('#d-addp').onchange = async e => {
    const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return;
    toast('Seite wird hinzugefügt …');
    try {
      const add = [];
      for (const f of fs) { if (/pdf/.test(f.type) || /\.pdf$/i.test(f.name)) add.push(...await pagesOf(f, 'application/pdf')); else { let x = null; try { x = (await scanBlob(f)).blob; } catch { x = await shrink(f, 2000, 0.85); } add.push(x); } }
      await appendPages(id, add, 'image/jpeg'); close(); render(); toast('Seite hinzugefügt.'); openBeleg(id);
    } catch (er) { toast('Hinzufügen fehlgeschlagen: ' + (er.message || er), 7000); }
  };
  const sc = $('#d-scan'); if (sc) sc.onclick = async e => {
    busy(e.currentTarget, 'Wird aufbereitet …');
    try { const r = await scanBlob(await Store.fget(b.datei)), path = `${id}.jpg`; await Store.fput(path, r.blob); if (b.datei !== path) await Store.fdel(b.datei).catch(() => { }); const d = editData(id); d.datei = path; d.typ = 'image/jpeg'; d.scan = true; setItem(id, 'beleg', d, 0); close(); render(); toast(r.found ? 'Als Scan aufbereitet.' : 'Blatt nicht sicher erkannt – nur aufgehellt.'); openBeleg(id); }
    catch (er) { toast('Aufbereiten fehlgeschlagen: ' + (er.message || er), 7000); close(); }
  };
  $('#d-firma').focus();
  try {
    const blob = await Store.fget(b.datei); if (!blob || D.hidden) return;
    dlgUrl = URL.createObjectURL(blob);
    if (/pdf/.test(b.typ || blob.type)) {
      $('#d-prev').innerHTML = `<div id="d-pages" class="pages">Seiten werden geladen …</div><div class="row" style="justify-content:center;margin-top:10px"><a class="btn" href="${dlgUrl}" target="_blank" rel="noopener">PDF öffnen</a> <button id="d-dl">Herunterladen</button></div>`;
      $('#d-dl').onclick = () => saveFile(belegName(b, 0), blob);
      const imgs = await pagesOf(blob, 'application/pdf', 8), el = $('#d-pages'); if (!el) return;
      el.innerHTML = imgs.map((x, i) => `<img src="${URL.createObjectURL(x)}" alt="Seite ${i + 1}">`).join('');
      return;
    }
    $('#d-prev').innerHTML = false ? '' : `<img src="${dlgUrl}" alt="Beleg"><div class="row" style="justify-content:center;margin-top:8px"><button id="d-dl">Herunterladen</button></div>`;
    $('#d-dl').onclick = () => saveFile(belegName(b, 0), blob);
  } catch (e) { const p = $('#d-prev'); if (p) p.textContent = 'Vorschau nicht verfügbar (offline?).'; }
}
const belegName = (b, i) => `${i ? p2(i).padStart(3, '0') + '_' : ''}${b.datum || 'ohne-Datum'}_${safeName(katName(b.kat))}_${safeName(b.firma || 'Beleg')}.${(b.datei || '').split('.').pop() || 'pdf'}`;

/* ---------- Exporte: PDF, CSV, ZIP ---------- */
function libs() { if (!window.jspdf?.jsPDF) { toast('PDF-Funktion lädt noch – bitte gleich nochmal (Internet nötig).'); return false; } return true; }
async function saveFile(name, blob) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (/iPhone|iPad|Android/i.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const u = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = u; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 60000); toast('Heruntergeladen: ' + name);
}
function pdfBase(title) {
  const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
  doc.setFont('helvetica', 'normal'); doc.setProperties({ title });
  return doc;
}
const tblStyle = { theme: 'plain', styles: { font: 'helvetica', fontSize: 9, cellPadding: 1.6, lineColor: [200, 196, 190], lineWidth: { bottom: 0.2 } }, headStyles: { fontStyle: 'bold', lineWidth: { bottom: 0.5 }, lineColor: [20, 18, 16] }, footStyles: { fontStyle: 'bold', lineWidth: { top: 0.5 }, lineColor: [20, 18, 16] }, margin: { left: 20, right: 18 } };
function nkPDF(y, mid) {
  if (!libs()) return;
  const c = abrCalc(y, mid), w = W(), A = ABR(y), m = c?.m;
  if (!c || !c.used.length) return toast('Bitte zuerst Kosten eintragen.');
  const doc = pdfBase('Betriebskostenabrechnung ' + y);
  doc.setFontSize(8); doc.setTextColor(90); doc.text([w.vName, w.vAdr].filter(Boolean).join(' · ') || 'Vermieterin', 20, 45);
  doc.setTextColor(0); doc.setFontSize(11);
  doc.text([m.name || 'Mieter', ...(m.anschrift || w.adr || '').split(/,\s*|\n/)].filter(Boolean), 20, 52);
  doc.text(`${w.vOrt ? w.vOrt + ', ' : ''}${dDE(today())}`, 190, 45, { align: 'right' });
  doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
  doc.text(`Betriebskostenabrechnung ${dDE(c.P.a)} bis ${dDE(c.P.b)}`, 20, 85);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  let yy = 92;
  const para = t => { const L = doc.splitTextToSize(t, 170); if (yy + L.length * 5 > 280) { doc.addPage(); yy = 20; } doc.text(L, 20, yy); yy += L.length * 5 + 3; };
  para(`Mietobjekt: Einfamilienhaus ${w.adr || ''}`.trim());
  para(`Guten Tag ${m.name || ''},`.replace(' ,', ','));
  para(`hiermit erhalten Sie die Abrechnung der Betriebskosten nach § 556 BGB in Verbindung mit der Betriebskostenverordnung für den Zeitraum ${dDE(c.P.a)} bis ${dDE(c.P.b)} (${c.td} von ${c.yd} Tagen). Da Sie das Haus allein bewohnen, werden die Kosten vollständig umgelegt${c.td < c.yd ? ', anteilig nach der Mietdauer' : ''}.`);
  doc.autoTable({
    ...tblStyle, startY: yy,
    head: [['Kostenart', `Kosten ${y}`, 'Zeitanteil', 'Ihr Anteil']],
    body: c.used.map(r => [r.l, fe(r.an), `${c.td} / ${c.yd} Tage`, fe(r.mt)]),
    foot: [['Summe Ihrer Kosten', fe(c.sum)], [`abzüglich Vorauszahlungen (${c.mon} Monate)`, '- ' + fe(c.vz)], [c.saldo >= 0 ? 'Nachzahlung' : 'Guthaben', fe(Math.abs(c.saldo))]].map(([l, v]) => [{ content: l, colSpan: 3 }, { content: v, styles: { halign: 'right' } }]),
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right', cellWidth: 32 } }
  });
  yy = doc.lastAutoTable.finalY + 8;
  if (c.saldo > 0.005) para(`Bitte überweisen Sie den Nachzahlungsbetrag von ${fe(c.saldo)} innerhalb von 30 Tagen nach Erhalt dieser Abrechnung auf das bekannte Konto.`);
  else if (c.saldo < -0.005) para(`Ihr Guthaben von ${fe(-c.saldo)} wird Ihnen in den nächsten Wochen erstattet.`);
  const nvz = num((A.nvz || {})[mid]), ab = (A.nvzab || {})[mid];
  if (nvz) para(`Auf Grundlage dieser Abrechnung beträgt die monatliche Betriebskostenvorauszahlung ${ab ? 'ab dem ' + dDE(ab) : 'ab der nächsten Mietzahlung'} ${fe(nvz)} (bisher ${fe(num(m.nk))}).`);
  const l35 = c.used.filter(r => r.lohn > 0);
  if (l35.length) {
    para('Für Ihre Einkommensteuererklärung (§ 35a EStG) sind in Ihrem Anteil folgende Arbeitskosten für haushaltsnahe Dienstleistungen und Handwerkerleistungen enthalten:');
    doc.autoTable({ ...tblStyle, startY: yy, head: [['Kostenart', 'Arbeitskosten Ihr Anteil']], body: l35.map(r => [r.l, fe(r.lohn)]), foot: [['Summe', fe(c.lohn)]], columnStyles: { 1: { halign: 'right' } } });
    yy = doc.lastAutoTable.finalY + 8;
  }
  para('Die Belege können Sie nach vorheriger Absprache einsehen. Bei Fragen melden Sie sich gerne.');
  para('Mit freundlichen Grüßen');
  yy += 8; para(w.vName || '');
  const id = 'abr-' + y, AA = editData(id); AA.erstellt = { ...(AA.erstellt || {}), [mid]: today() }; setItem(id, 'abr', AA, 0);
  saveFile(`Nebenkostenabrechnung_${y}_${safeName(m.name || 'Mieter')}.pdf`, doc.output('blob'));
  render();
}
function stPDF(y) {
  const s = steuer(y), w = W(), a = afa(y), doc = pdfBase('Vermietung ' + y);
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.text(`Einkünfte aus Vermietung ${y} – Zusammenstellung`, 20, 22);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  doc.text([`Eigentümerin: ${w.vName || '-'}`, `Objekt: Einfamilienhaus ${w.adr || '-'}  ·  Wohnfläche ${num(w.wf) || '-'} m²`, `Erstellt am ${dDE(today())} mit Alina – ohne Gewähr, bitte vom Steuerberater prüfen lassen.`], 20, 30);
  doc.autoTable({ ...tblStyle, startY: 46, head: [['Einnahmen', 'Betrag']], body: ST_E.map(([k, l]) => [l, fe(s.val(k))]), foot: [['Summe Einnahmen', fe(s.ein)]], columnStyles: { 1: { halign: 'right' } } });
  doc.autoTable({ ...tblStyle, startY: doc.lastAutoTable.finalY + 6, head: [['Werbungskosten', 'Betrag']], body: ST_W.map(([k, l]) => [l, fe(s.val(k))]), foot: [['Summe Werbungskosten', fe(s.wk)], [s.erg >= 0 ? 'Überschuss' : 'Verlust', fe(s.erg)]], columnStyles: { 1: { halign: 'right' } } });
  doc.autoTable({ ...tblStyle, startY: doc.lastAutoTable.finalY + 6, head: [['AfA-Berechnung', '']], body: w.afaStb ? [['AfA-Ermittlung', 'durch den Steuerberater (Kaufunterlagen: siehe Belegliste, Kategorie „Kauf und Kaufnebenkosten“)'], [`AfA ${y} (angesetzt)`, s.val('afa') ? fe(s.val('afa')) : 'noch offen']] : [['Kaufdatum (Nutzen/Lasten)', dDE(w.kaufdatum) || '-'], ['Kaufpreis', fe(num(w.kaufpreis))], ['Kaufnebenkosten', fe(num(w.kaufnk))], ['Anteil Grund und Boden', `${num(w.boden)} %`], ['Bemessungsgrundlage Gebäude', fe(a.basis)], ['AfA-Satz', `${(a.satz * 100).toLocaleString('de-DE')} %`], [`Monate ${y}`, String(Math.round(a.f * 12))], [`AfA ${y}`, fe(a.v)]], columnStyles: { 1: { halign: 'right' } } });
  doc.addPage(); doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(`Unterlagen und Angaben ${y}`, 20, 20);
  doc.autoTable({ ...tblStyle, startY: 26, head: [['Bereich', 'Unterlage / Angabe', 'Status']], body: stbList(y).map(i => [i.g, i.t, i.ok ? 'vorhanden' : i.opt ? `nicht vorhanden (${i.opt})` : 'fehlt noch']), styles: { ...tblStyle.styles, fontSize: 9 } });
  const B = belege().filter(b => +b.jahr === y).sort((x, z) => (x.datum || '').localeCompare(z.datum || ''));
  doc.addPage(); doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text(`Belegliste ${y}`, 20, 20);
  doc.autoTable({ ...tblStyle, startY: 26, head: [['Nr.', 'Datum', 'Aussteller', 'Beschreibung', 'Kategorie', 'Betrag']], body: B.map((b, i) => [String(i + 1).padStart(3, '0'), dDE(b.datum), b.firma || '', b.beschr || '', katName(b.kat), fe(num(b.betrag))]), columnStyles: { 5: { halign: 'right' } }, styles: { ...tblStyle.styles, fontSize: 8 } });
  return doc;
}
function csv(y) {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const B = belege().filter(b => +b.jahr === y).sort((x, z) => (x.datum || '').localeCompare(z.datum || ''));
  return '﻿' + [['Nr', 'Datum', 'Aussteller', 'Beschreibung', 'Kategorie', 'Betriebskostenart', 'Betrag', 'davon Lohn', 'Datei', 'Notiz'].map(q).join(';'),
  ...B.map((b, i) => [String(i + 1).padStart(3, '0'), dDE(b.datum), b.firma, b.beschr, katName(b.kat), bkName(b.bk), fin(num(b.betrag)), fin(num(b.lohn)), belegName(b, i + 1), b.notiz].map(q).join(';'))].join('\r\n');
}
async function zipExport(btn) {
  if (!libs() || !window.JSZip) return toast('Export lädt noch – bitte gleich nochmal (Internet nötig).');
  const y = S.y, z = new window.JSZip(), root = `Vermietung_${y}`;
  btn.disabled = true; const old = btn.textContent;
  try {
    z.file(`${root}/Zusammenstellung_${y}.pdf`, stPDF(y).output('blob'));
    z.file(`${root}/Belegliste_${y}.csv`, csv(y));
    const B = belege().filter(b => +b.jahr === y).sort((x, w) => (x.datum || '').localeCompare(w.datum || ''));
    let miss = 0;
    for (let i = 0; i < B.length; i++) {
      btn.textContent = `Belege ${i + 1}/${B.length} …`;
      const blob = await Store.fget(B[i].datei).catch(() => null);
      if (blob) z.file(`${root}/Belege/${belegName(B[i], i + 1)}`, blob); else miss++;
    }
    btn.textContent = 'Packe ZIP …';
    const out = await z.generateAsync({ type: 'blob' });
    await saveFile(`${root}_Steuerberater.zip`, out);
    if (miss) toast(`${miss} Beleg(e) konnten nicht geladen werden (offline?).`, 7000);
  } catch (e) { toast('Export fehlgeschlagen: ' + (e.message || e), 7000); }
  btn.disabled = false; btn.textContent = old;
}
async function backup(btn) {
  if (!window.JSZip) return toast('Sicherung lädt noch – bitte gleich nochmal.');
  btn.disabled = true;
  try {
    const z = new window.JSZip();
    z.file('alina-daten.json', JSON.stringify({ app: 'alina', version: 1, exportiert: new Date().toISOString(), items: [...S.items.values()] }, null, 1));
    for (const b of belege()) { const f = await Store.fget(b.datei).catch(() => null); if (f) z.file('dateien/' + b.datei, f); }
    await saveFile(`Alina_Sicherung_${today()}.zip`, await z.generateAsync({ type: 'blob' }));
  } catch (e) { toast('Sicherung fehlgeschlagen: ' + (e.message || e), 7000); }
  btn.disabled = false;
}
async function restore(file) {
  if (!file || !window.JSZip) return;
  try {
    const z = await window.JSZip.loadAsync(file), j = JSON.parse(await z.file('alina-daten.json').async('string'));
    if (j.app !== 'alina') throw new Error('Keine Alina-Sicherung.');
    let n = 0;
    for (const it of j.items) { if (!it?.id || !it.kind) continue; S.items.set(it.id, it); await Store.put(it); n++; }
    for (const name of Object.keys(z.files)) if (name.startsWith('dateien/') && !z.files[name].dir) await Store.fput(name.slice(8), await z.file(name).async('blob'));
    render(); toast(`${n} Einträge wiederhergestellt.`);
  } catch (e) { toast('Einspielen fehlgeschlagen: ' + (e.message || e), 7000); }
}

/* ---------- Cloud-Anmeldung ---------- */
async function doAuth(signup) {
  const url = $('#c-url').value.trim().replace(/\/+$/, ''), key = $('#c-key').value.trim(), mail = $('#c-mail').value.trim(), pw = $('#c-pw').value;
  if (!/^https:\/\/.+/.test(url) || !key) return toast('Bitte Project URL und Key eintragen.');
  if (!mail || pw.length < 8) return toast('Bitte E-Mail und ein Passwort mit mindestens 8 Zeichen eingeben.');
  if (!window.supabase) return toast('Cloud-Funktion lädt noch – bitte gleich nochmal (Internet nötig).');
  LS.set('cloud', { url, key });
  await cloudInit();
  if (!sb) return toast('Verbindung nicht möglich – URL und Key prüfen.');
  const r = signup ? await sb.auth.signUp({ email: mail, password: pw, options: { emailRedirectTo: location.origin + location.pathname } }) : await sb.auth.signInWithPassword({ email: mail, password: pw });
  if (r.error) return toast(r.error.message === 'Invalid login credentials' ? 'E-Mail oder Passwort falsch (oder E-Mail noch nicht bestätigt).' : r.error.message, 8000);
  if (signup && !r.data.session) return toast('Konto angelegt. Bitte den Link in der Bestätigungs-Mail öffnen und dann „Anmelden“ drücken.', 10000);
  user = r.data.user; LS.set('mode', 'cloud');
  await reload();
  const local = await LOCAL.all();
  toast(local.length ? 'Angemeldet. Tipp: „Daten dieses Geräts in die Cloud übertragen“, um bisherige Einträge mitzunehmen.' : 'Angemeldet – Abgleich aktiv.', 8000);
}
async function migrateLocal(btn) {
  if (!isCloud()) return;
  btn.disabled = true;
  try {
    const items = await LOCAL.all(), keys = await LOCAL.fkeys();
    for (const k of keys) { btn.textContent = 'Dateien …'; const b = await LOCAL.fget(k); if (b) await Store.fput(k, b); }
    for (const it of items) { if (S.items.has(it.id) && (S.items.get(it.id).updated_at || '') > (it.updated_at || '')) continue; S.items.set(it.id, it); await Store.put(it); }
    await flush(); toast(`${items.length} Einträge und ${keys.length} Dateien übertragen.`); render();
  } catch (e) { toast('Übertragen fehlgeschlagen: ' + (e.message || e), 7000); btn.disabled = false; }
}

/* ---------- Start ---------- */
async function reload() {
  await flushDeb().catch(() => { });
  const items = await Store.load().catch(() => []);
  S.items = new Map(items.map(i => [i.id, i]));
  if (mode() === 'cloud' && !user) setConn('Cloud-Abgleich ist eingerichtet, aber du bist nicht angemeldet – bitte unter Einstellungen anmelden.');
  fillYears(); rerender();
  // Belege, die beim Schließen der App noch „liest“ waren, wieder freigeben
  for (const b of belege()) if (b.status === 'liest' && Date.now() - (b.created || 0) > 10 * 60e3) { const d = editData(b.id); d.status = 'pruefen'; setItem(b.id, 'beleg', d, 0); }
}
window.addEventListener('hashchange', route);
window.addEventListener('online', () => { flush(); reload(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushDeb();
  else if (isCloud()) { flush(); reload(); }
});
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (S.view === 'einstellungen') rerender(); });
window.addEventListener('pagehide', () => { flushDeb(); });

(async function boot() {
  S.view = V[location.hash.slice(1)] ? location.hash.slice(1) : 'uebersicht';
  // Bibliotheken (defer) sind nach DOMContentLoaded geladen
  if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r));
  await cloudInit(); // prüft immer, ob eine Anmeldung besteht
  await reload();
  if (switchedToCloud && (await LOCAL.all().catch(() => [])).length) toast('Cloud-Abgleich ist jetzt aktiv. Tipp: Unter Einstellungen „Daten dieses Geräts in die Cloud übertragen“, um bisherige Einträge mitzunehmen.', 10000);
  route();
  flush();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => { });
})();
