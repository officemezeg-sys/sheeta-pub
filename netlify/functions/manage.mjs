// Sheeta management: customers, suppliers, products and ready stock, customer orders, and the money (from Morning).
// One Netlify function serves every /manage/api/* route. Its data lives in its own Blobs store, apart from the pub app.
// Users: the owner (Ben) and partners (Ido), each signs in with a phone number and a password.
import { getStore } from '@netlify/blobs'
import crypto from 'node:crypto'
import { payByRole, pubSales, notify, useStore as usePubStore } from './api.mjs'
import { detect, count as depositCount, cfgOf, dueItems, quarterlyXlsx, annualXlsx, qRange, MATS } from '../lib/deposit.mjs'
import { matchMail, ACCT_DOC, paidWithoutInvoice } from '../lib/books.mjs'
import { matchCharges, normTx, matchIncome, receiptsDue, receiptBody, debtsOf, isAuto } from '../lib/bank.mjs'
import { scanMail, mailFiles, sendMails, testMail, mailError, sentReport, msgKey } from '../lib/mail.mjs'

const TZ = 'Asia/Jerusalem'
const MORNING = 'https://api.greeninvoice.co.il/api/v1'
const TOKEN_URL = 'https://api.morning.co/idp/v1/oauth/token'
// Morning's own services (open banking among them) live behind this gateway, not in the public API.
const APIGW = 'https://apigw.greeninvoice.co.il'
const START = '2026-10-18' // the first day of the Morning account; nothing before it counts
let _store = null
export function useStore(s) { _store = s } // for local tests
let _req = null
const store = () => _store || _req || (_req = getStore({ name: 'sheeta-manage', consistency: 'strong' }))
let _fetch = (...a) => fetch(...a)
export function useFetch(fn) { _fetch = fn } // for local tests
// The pub app's store (staff pay and till closings), read for the money and the accountant report.
let _pub = null
export function usePub(s) { _pub = s } // for local tests
const pubStore = () => _pub || getStore({ name: 'sheeta-pub', consistency: 'strong' })

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status } }
const bad = (msg, status = 400) => { throw new HttpError(status, msg) }
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
const clean = (s, n) => String(s ?? '').trim().slice(0, n)
const rid = () => crypto.randomBytes(5).toString('hex')
const num = (v, lo = -1e9, hi = 1e9) => { v = parseFloat(v); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0 }
const r2 = v => Math.round(v * 100) / 100
const dOK = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))
const ymOK = s => /^\d{4}-\d{2}$/.test(String(s || ''))
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const todayIL = () => fmt.format(new Date())

/* ---------- storage ---------- */
async function retry(fn) {
  for (let i = 0; ; i++) {
    try { return await fn() } catch (e) {
      if (e instanceof HttpError || i >= 2 || (e && e.status === 401)) throw e
      await new Promise(r => setTimeout(r, 150 * (i + 1) + Math.random() * 150))
    }
  }
}
async function read(key) { const r = await retry(() => store().getWithMetadata(key, { type: 'json' })); return r ? r.data : null }
async function mutate(key, fn) {
  for (let i = 0; i < 8; i++) {
    const cur = await retry(() => store().getWithMetadata(key, { type: 'json' }))
    const base = cur && cur.data ? cur.data : {}
    const next = await fn(structuredClone(base))
    if (next === undefined) return base
    const res = await retry(() => store().setJSON(key, next, cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true }))
    if (res.modified) return next
    await new Promise(r => setTimeout(r, 40 + Math.random() * 160))
  }
  bad('המערכת עמוסה כרגע, נסו שוב', 503)
}

/* ---------- sign-in ---------- */
const hash = (pw, salt) => crypto.pbkdf2Sync(String(pw), salt, 120000, 32, 'sha256').toString('hex')
const normPhone = p => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('972')) d = '0' + d.slice(3); return d }
const b64 = b => Buffer.from(b).toString('base64url')
async function secret() {
  const s = await read('sys/secret'); if (s && s.k) return s.k
  const k = crypto.randomBytes(32).toString('hex')
  const res = await store().setJSON('sys/secret', { k }, { onlyIfNew: true })
  return res.modified ? k : (await read('sys/secret')).k
}
async function sign(p) { const body = b64(JSON.stringify(p)); return body + '.' + b64(crypto.createHmac('sha256', await secret()).update(body).digest()) }
async function verify(tok) {
  const [body, sig] = String(tok || '').split('.'); if (!body || !sig) return null
  const want = b64(crypto.createHmac('sha256', await secret()).update(body).digest())
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.x > Date.now() ? p : null } catch { return null }
}
async function session(req) {
  const p = await verify((req.headers.get('authorization') || '').replace(/^Bearer /, ''))
  if (!p) return null
  const users = (await read('users')) || {}, u = users[p.u]
  if (!u || u.active === false || (u.v || 1) !== p.v) return null
  return { uid: p.u, name: u.name, role: u.role, finance: finOf(u) }
}
// A brewer (Ben, 21.12.2026) signs in only to enter how many bottles were filled; he never sees money or prices.
const finOf = u => u.role === 'owner' || (u.role !== 'brewer' && u.finance !== false)
const pubUser = (id, u) => ({ id, name: u.name, phone: u.phone, role: u.role, finance: finOf(u), active: u.active !== false })
async function setup(b) {
  const name = clean(b.name, 60), phone = normPhone(b.phone), pw = String(b.password || '')
  if (!name || phone.length < 9) bad('צריך שם ומספר טלפון')
  if (pw.length < 6) bad('הסיסמה צריכה להיות לפחות 6 תווים')
  const s = crypto.randomBytes(12).toString('hex'), uid = 'u' + rid()
  const res = await store().setJSON('users', { [uid]: { name, phone, role: 'owner', s, h: hash(pw, s), v: 1 } }, { onlyIfNew: true })
  if (!res.modified) bad('המערכת כבר הוגדרה. נכנסים עם הטלפון והסיסמה', 409)
  await seed()
  return { token: await sign({ u: uid, v: 1, x: Date.now() + 30 * 864e5 }) }
}
async function login(b) {
  const phone = normPhone(b.phone), users = (await read('users')) || {}
  const hit = Object.entries(users).find(([, u]) => u.phone === phone && u.active !== false)
  await new Promise(r => setTimeout(r, 250))
  if (!hit || hash(b.password, hit[1].s) !== hit[1].h) bad('הטלפון או הסיסמה לא נכונים', 401)
  return { token: await sign({ u: hit[0], v: hit[1].v || 1, x: Date.now() + 30 * 864e5 }) }
}
async function saveUser(sess, b) {
  const id = clean(b.id, 20) || 'u' + rid(), name = clean(b.name, 60), phone = normPhone(b.phone), pw = String(b.password || '')
  if (!name || phone.length < 9) bad('צריך שם ומספר טלפון')
  if (pw && pw.length < 6) bad('הסיסמה צריכה להיות לפחות 6 תווים')
  await mutate('users', d => {
    for (const [k, u] of Object.entries(d)) if (k !== id && u.phone === phone) bad('מספר הטלפון הזה כבר שייך ל' + u.name, 409)
    const old = d[id]
    if (!old && !pw) bad('למשתמש חדש צריך סיסמה ראשונה')
    if (old && old.role === 'owner' && b.active === false) bad('אי אפשר לנתק את הבעלים')
    const u = { ...(old || { role: 'partner', v: 1 }), name, phone, finance: b.finance !== false, active: b.active !== false }
    if (u.role !== 'owner' && ['partner', 'brewer'].includes(b.role) && u.role !== b.role) { u.role = b.role; u.v = (u.v || 1) + 1 } // a new role signs him in again
    if (u.role === 'brewer') u.finance = false
    if (pw) { u.s = crypto.randomBytes(12).toString('hex'); u.h = hash(pw, u.s); u.v = (u.v || 1) + (old ? 1 : 0) }
    if (old && old.active !== false && u.active === false) u.v = (u.v || 1) + 1
    d[id] = u; return d
  })
  return { id }
}
async function myPassword(sess, b) {
  const pw = String(b.password || ''); if (pw.length < 6) bad('הסיסמה צריכה להיות לפחות 6 תווים')
  let v = 1
  await mutate('users', d => {
    const u = d[sess.uid]; if (!u) bad('המשתמש לא נמצא', 404)
    if (hash(b.old, u.s) !== u.h) bad('הסיסמה הנוכחית לא נכונה', 403)
    u.s = crypto.randomBytes(12).toString('hex'); u.h = hash(pw, u.s); u.v = v = (u.v || 1) + 1; return d
  })
  return { token: await sign({ u: sess.uid, v, x: Date.now() + 30 * 864e5 }) }
}

/* ---------- first data: what was already decided in the Claude dashboard ---------- */
async function seed() {
  await mutate('products', d => Object.keys(d).length ? undefined : Object.fromEntries([
    ['Smash Pilsner', 'לאגר צ׳כי בהיר'], ['Weissbier', 'בירת חיטה בווארית'], ['American IPA', 'IPA אמריקאית'], ['Dry Stout Oak Aged', 'סטאוט אירי עם שבבי אלון'],
  ].map(([beer, style]) => ['p' + rid(), { beer, style, pack: 'חבית 20 ל׳', liters: 20, price: 360, floor: 0, line: 'שיטה', active: true }])))
  await mutate('fin/rates', d => (Object.keys(d).length ? undefined : { '2026-10': 2.76 }))
  await mutate('fin/liters', d => (Object.keys(d).length ? undefined : { '1a4031b6-d3e9-4b1f-945e-08afcd650876': { liters: 0, note: 'מקדמה. המס ישולם כשהבירה תסופק' } }))
  await mutate('settings', d => (Object.keys(d).length ? undefined : { listPrice: 18, kegLiters: 20, vatRate: 18 }))
  await mutate('suppliers', d => (Object.keys(d).length ? undefined : { s_naftali: { name: 'נפתלי', kind: 'חומרי גלם לבירה', contact: 'נפתלי', phone: '053-621-4519', terms: 'שוטף+60', method: 'כרטיס אשראי', notes: 'ציוד וחומרי גלם לבישול בירה' } }))
}

/* ---------- Morning (Green Invoice API) ---------- */
async function morningToken(force) {
  const cfg = await read('sys/morning')
  if (!cfg || !cfg.id || !cfg.secret) bad('עוד לא הוזן מפתח API של מורנינג. מזינים אותו בהגדרות.', 412)
  const t = await read('sys/token')
  if (!force && t && t.token && t.kid === cfg.id && t.exp > Date.now() + 60e3) return t.token
  // Since Morning's 2026 update, tokens come from its identity service (OAuth client credentials).
  // The old /account/token is tried only if the new address does not answer at all.
  const tries = [
    [TOKEN_URL, { grant_type: 'client_credentials', client_id: cfg.id, client_secret: cfg.secret }],
    [MORNING + '/account/token', { id: cfg.id, secret: cfg.secret, grant_type: 'client_credentials' }],
  ]
  let r = null, j = {}, token = '', why = []
  for (const [url, body] of tries) {
    try { r = await _fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }) }
    catch (e) { why.push('אין תשובה (' + clean(e && e.message, 60) + ')'); continue }
    j = await r.json().catch(() => ({})) || {}
    token = j.accessToken || j.access_token || j.token || (j.data && (j.data.accessToken || j.data.access_token)) || r.headers.get('x-authorization-bearer') || ''
    if (r.ok && token) break
    why.push(r.status + (j.errorMessage || j.error_description || j.message || j.error ? ' ' + clean(j.errorMessage || j.error_description || j.message || j.error, 100) : ''))
    token = ''
    if (r.status !== 404 && r.status !== 405) break // the new address answered: its answer is the verdict
  }
  if (!token) { console.error('morning token', why.join(' | ')); bad('מורנינג לא אישר את המפתח (' + why.join(' · ') + '). בודקים שהמזהה והסוד הודבקו במקומות הנכונים, בלי רווחים.', 502) }
  let exp = Date.now() + 50 * 60e3
  const ea = j.expiresAt ?? j.expires_at, ei = +(j.expires_in || j.expiresIn || 0), eo = +(j.expires || 0)
  const at = typeof ea === 'string' && isNaN(+ea) ? Date.parse(ea) : +ea
  if (at > 1e12) exp = Math.min(exp, at - 60e3); else if (at > 1e9) exp = Math.min(exp, at * 1000 - 60e3)
  else if (ei > 60) exp = Date.now() + (ei - 60) * 1000
  else if (eo > 1e12) exp = Math.min(exp, eo); else if (eo > 1e9) exp = Math.min(exp, eo * 1000)
  await store().setJSON('sys/token', { token, exp, kid: cfg.id })
  return token
}
async function morning(path, body) {
  let tok = await morningToken(false)
  for (let i = 0; i < 2; i++) {
    const r = await _fetch(MORNING + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: JSON.stringify(body || {}) })
    if (r.status === 401 && i === 0) { tok = await morningToken(true); continue }
    const j = await r.json().catch(() => null)
    if (!r.ok) bad('שגיאה ממורנינג' + (j && (j.errorMessage || j.message) ? ': ' + clean(j.errorMessage || j.message, 120) : ' (' + r.status + ')'), 502)
    return j || {}
  }
}
async function morningAll(path, body) {
  const out = []
  for (let page = 1; page <= 30; page++) {
    const j = await morning(path, { ...body, page, pageSize: 100 })
    const items = Array.isArray(j.items) ? j.items : []
    out.push(...items)
    const total = +j.total
    if (items.length < 100 || (isFinite(total) && out.length >= total)) break
  }
  return out
}

/* income documents: amounts, open balance, client, and the liters of beer on each line */
const DOC_NAMES = { 10: 'הצעת מחיר', 100: 'הזמנה', 200: 'תעודת משלוח', 300: 'חשבון עסקה', 305: 'חשבונית מס', 320: 'חשבונית מס/קבלה', 330: 'חשבונית זיכוי', 400: 'קבלה' }
const NOT = /כוס|גז|שמרים|סיור|סדנ|אירוע|הובל|משלוח|פיקדון|פקדון|ברמן|קוקטייל|שירותי בר/
const PACK = /בקבוק|פחית|פחיות|bottle|\bcans?\b/i
const ML = /(\d{3,4})\s*(?:מ["״']?ל|ml)/i
const LTR = /(\d+(?:[.,]\d+)?)\s*(?:ליטר|ל["׳']|ltr|lt|l)(?![a-z])/i
const BEER = /בירה|חבית|חביות|beer|keg/i, KEG = /חבית|חביות|keg/i
function normDoc(d, kegL) {
  const lines = Array.isArray(d.income) ? d.income : []
  let kegLiters = 0, beerExVat = 0, packLiters = 0, barrelLiters = 0
  const unknown = [], notes = [], packs = []
  for (const [i, l] of lines.entries()) {
    const t = String(l.description || ''), p = Number(l.price), q = Number(l.quantity)
    const dp = q > 0 ? detect(t) : null // cans and bottles, for the deposit report
    if (dp) packs.push({ i, text: t.trim().slice(0, 120), qty: q, ...dp })
    if (NOT.test(t) || !(q > 0)) continue
    let got = false
    if (PACK.test(t)) {
      const ml = t.match(ML), lt = t.match(LTR)
      packLiters += q * (ml ? Number(ml[1]) / 1000 : lt ? Number(lt[1].replace(',', '.')) : 0.33); got = true
    } else if (p >= 10 && p <= 35 && q > 1) {
      kegLiters += q; beerExVat += Number(l.amount) || p * q; got = true
    } else {
      const lt = t.match(LTR)
      if (lt && Number(lt[1].replace(',', '.')) > 0) { barrelLiters += q * Number(lt[1].replace(',', '.')); got = true }
      else if (KEG.test(t)) { barrelLiters += q * kegL; got = true }
    }
    if (got && /מקדמה/.test(t)) notes.push('מקדמה')
    if (!got && BEER.test(t)) unknown.push(t.trim())
  }
  const date = String(d.documentDate || '')
  const { adv, advUsed } = advLines(d)
  return {
    adv, advUsed,
    id: String(d.id), date, month: date.slice(0, 7), type: Number(d.type), typeName: DOC_NAMES[d.type] || String(d.type),
    number: String(d.number ?? ''), status: Number(d.status), client: (d.client && d.client.name) || '', clientId: (d.client && d.client.id) || '',
    exVat: Number(d.amountExcludeVat ?? d.amountDueVat ?? 0), vat: Number(d.vat || 0), total: Number(d.amount || 0),
    opened: Number(d.amountOpened || 0), remarks: String(d.remarks || ''), description: String(d.description || ''),
    liters: r2(kegLiters + packLiters + barrelLiters), kegLiters: r2(kegLiters), packLiters: r2(packLiters), barrelLiters: r2(barrelLiters),
    beerExVat: r2(beerExVat), beerUnknown: unknown.join(' · '), beerNote: [...new Set(notes)].join(', '), packs,
    created: Number(d.creationDate || 0) * 1000, pdf: (d.url && (d.url.origin || d.url.he)) || '',
  }
}
// Advances (מקדמות), before VAT: what a tax invoice charged in advance, and what later documents took off from advances
// (a negative line that says מקדמה, or a credit note for one). Ben, 21.12.2026: an advance comes off the next invoice by itself.
const ADV = /מקדמה|מקדמות/, ADV_OFF = /קיזוז|ניכוי|החזר|בניכוי/
export function advLines(d) {
  const tp = Number(d.type), out = { adv: 0, advUsed: 0 }
  if (![305, 320, 330].includes(tp) || [3, 4].includes(Number(d.status))) return out
  for (const l of Array.isArray(d.income) ? d.income : []) {
    const t = String(l.description || ''); if (!ADV.test(t)) continue
    const a = Number.isFinite(Number(l.amount)) ? Number(l.amount) : Number(l.price) * Number(l.quantity)
    if (!Number.isFinite(a) || !a) continue
    if (tp === 330 || a < 0) out.advUsed += Math.abs(a)
    else if (!ADV_OFF.test(t)) out.adv += a
  }
  // an advance invoice whose lines do not say so, only its description
  if (tp !== 330 && !out.adv && !out.advUsed && ADV.test(String(d.description || '')) && !ADV_OFF.test(String(d.description || ''))) out.adv = Math.abs(Number(d.amountExcludeVat ?? d.amountDueVat ?? 0))
  out.adv = r2(out.adv); out.advUsed = r2(out.advUsed)
  return out
}
// A client's advances that were not taken off yet, oldest first. What was taken off counts against the oldest advance.
export function advOf(income, clientId) {
  if (!clientId) return []
  const docs = (income || []).filter(d => d.clientId === clientId && ![3, 4].includes(+d.status))
  let used = docs.reduce((s, d) => s + (+d.advUsed || 0), 0)
  const out = []
  for (const d of docs.filter(x => +x.adv > 0).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const take = Math.min(used, +d.adv); used -= take
    const left = r2(+d.adv - take); if (left > 0.004) out.push({ id: d.id, number: d.number, date: d.date, adv: +d.adv, left })
  }
  return out
}
function normExpense(e) {
  const credit = Number(e.documentType) === 330 && Number(e.amountLocal ?? e.amount) > 0 ? -1 : 1
  const date = String(e.date || '')
  const sup = (e.supplier && e.supplier.name) || (e.data && e.data.supplier && e.data.supplier.name) || ''
  return {
    id: String(e.id), date, month: date.slice(0, 7), reportMonth: String(e.reportingDate || '').slice(0, 7),
    supplier: sup.replace(/\s+/g, ' ').trim(), supplierId: (e.supplier && e.supplier.id) || '',
    category: (e.accountingClassification && e.accountingClassification.title) || 'ללא סיווג', docType: Number(e.documentType), number: String(e.number ?? ''),
    exVat: credit * Number(e.businessAmountExcludeVat ?? e.amountExcludeVat ?? 0), vat: credit * Number(e.businessVat ?? e.vat ?? 0),
    deductibleVat: credit * Number(e.deductibleVat ?? e.vat ?? 0), total: credit * Number(e.businessAmount ?? e.amountLocal ?? e.amount ?? 0),
    created: Number(e.creationDate || 0) * 1000, file: String(e.url || ''), paid: Number(e.paymentType) > 0, payType: Number(e.paymentType) || 0,
  }
}
// An expense waiting in Morning's drafts (came by mail and was not approved yet).
function normDraft(x) {
  const e = x.expense || {}, date = String(e.date || '').slice(0, 10)
  return {
    id: String(x.id), created: Number(x.creationDate || 0) * 1000, date, reportMonth: String(e.reportingDate || '').slice(0, 7),
    supplier: String((e.supplier && e.supplier.name) || '').replace(/\s+/g, ' ').trim(), number: String(e.number ?? ''), docType: Number(e.documentType || 0),
    category: (e.accountingClassification && e.accountingClassification.title) || '', total: Number(e.amount || 0), vat: Number(e.vat || 0),
    empty: !(Number(e.amount) > 0), defaults: !!x.hasDefaultValues, file: String(x.url || ''),
  }
}
const CACHE_V = 6 // 6: how each expense was paid (payType). 5: advances on each income document (adv, advUsed). 4: business id, and whether each expense was paid. 2: income documents keep their can and bottle lines (packs). 3: creation time and file links, for the accountant report
async function morningCache(force) {
  const cache = await read('cache/morning')
  let m = cache
  if (force || !cache || cache.v !== CACHE_V || Date.now() - cache.at > 5 * 60e3) {
    const st = (await read('settings')) || {}, kegL = +st.kegLiters || 20
    const today = todayIL(), endY = String(+today.slice(0, 4) + 1)
    await morningToken(false) // one token for both searches
    const [docs, exps] = await Promise.all([
      morningAll('/documents/search', { fromDate: START, toDate: endY + '-12-31', sort: 'documentDate' }),
      morningAll('/expenses/search', { fromDate: '2026-10-01', toDate: endY + '-12-01' }),
    ])
    m = {
      at: Date.now(), v: CACHE_V, biz: String((exps[0] && exps[0].businessId) || (docs[0] && docs[0].businessId) || ''),
      income: docs.map(d => normDoc(d, kegL)),
      expenses: exps.filter(e => e.active !== false && Number(e.status) !== 100).map(normExpense),
    }
    await store().setJSON('cache/morning', m)
  }
  return m
}
/* ---------- Morning open banking: every charge and every deposit on the card and the bank account ---------- */
// Morning reads the bank account (Hapoalim) and the business card (Amex) and keeps their transactions. They are not in
// Morning's public API but in its gateway, which takes the same token and names the business in two headers (as Morning's
// own connector does). Kept 30 minutes.
const OB_FROM = '2026-09-01' // the bank account's history in Morning starts in September 2026
async function gw(path, biz) {
  let tok = await morningToken(false)
  for (let i = 0; i < 2; i++) {
    const r = await _fetch(APIGW + path, { headers: { accept: 'application/json', authorization: 'Bearer ' + tok, 'x-app-id': 'business', 'x-resource-id': biz } })
    if (r.status === 401 && i === 0) { tok = await morningToken(true); continue }
    const j = await r.json().catch(() => null)
    if (r.status === 403) bad('מפתח ה־API של מורנינג לא מקבל גישה לבנקאות הפתוחה', 403)
    if (!r.ok) bad('הבנקאות הפתוחה של מורנינג לא ענתה' + (j && (j.errorMessage || j.message) ? ': ' + clean(j.errorMessage || j.message, 120) : ' (' + r.status + ')'), 502)
    return j
  }
}
// Until Morning lets the API key into its gateway (it answers 403), the transactions come in through bankFeed below.
const obOf = (tx, accounts, src) => ({ at: Date.now(), src, tx: tx.map(r => ({ ...normTx(r), inTx: Number(r.amount) > 0 ? { id: String(r.id), amount: +r.amount, src: r.source === 'bank' ? 'bank' : 'ccard', date: String(r.transactionDate || r.valueDate || '').slice(0, 10), name: String(r.debtorName || r.name || r.creditorName || '').replace(/\s+/g, ' ').trim(), desc: String(r.description || '').replace(/\s+/g, ' ').trim() } : null })), accounts })
async function obCache(force, biz) {
  const c = await read('cache/bank')
  if (!force && c && c.biz === biz && Date.now() - c.at < 30 * 60e3) return c
  if (!biz) bad('לא ידוע מזהה העסק במורנינג, ולכן אי אפשר לקרוא את הבנק והכרטיס', 502)
  try { return await obLive(biz) } catch (e) {
    if (!(e instanceof HttpError && e.status === 403)) throw e
    const f = await read('bank/feed')
    if (!f || !Array.isArray(f.tx) || !f.tx.length) throw e
    const out = { ...obOf(f.tx, f.accounts || [], 'feed'), at: f.at, biz }
    await store().setJSON('cache/bank', out)
    return out
  }
}
async function obLive(biz) {
  const to = dAdd(todayIL(), 40), tx = []
  for (let from = 0; from < 3000; from += 100) {
    const j = await gw(`/open-banking/v2/transactions?valueDateFrom=${OB_FROM}&valueDateTo=${to}&size=100&from=${from}`, biz)
    const rows = Array.isArray(j) ? j : (j && (j.results || j.items)) || []
    tx.push(...rows)
    if (rows.length < 100 || (j && +j.total && tx.length >= +j.total)) break
  }
  let accounts = []
  try {
    const cs = await gw('/open-banking/v2/consents', biz)
    for (const c of Array.isArray(cs) ? cs : []) for (const r of c.resources || []) {
      const d = r.data || {}, bal = t => { const b = (d.balances || []).find(x => x.type === t); return b ? +b.amount : null }
      accounts.push({ id: String(d.id || ''), kind: r.type === 'bank' ? 'bank' : 'card', name: r.type === 'bank' ? 'חשבון ' + clean(d.name, 40) : clean(d.product, 40) + ' ' + String(d.maskedPan || '').slice(-4),
        balance: r.type === 'bank' ? bal('closingBooked') ?? bal('expected') : bal('interimBooked'), chargeDay: +d.debitDate || 0, valid: c.status === 'valid', until: +c.validUntil || 0 })
    }
  } catch (e) { console.error('ob consents', e) }
  const out = { ...obOf(tx, accounts, 'live'), biz }
  await store().setJSON('cache/bank', out)
  return out
}
// Money out matched to expenses and drafts, money in matched to receipts. bankSkip: what Ben marked as needing no document.
export function bankOf(ob, m, drafts, skip = {}) {
  const outs = ob.tx.filter(t => t.id && t.amount > 0 && !t.inTx), ins = ob.tx.map(t => t.inTx).filter(t => t && t.src === 'bank') // a card credit is a refund, not income
  const exp = [...m.expenses.map(e => ({ key: 'e:' + e.id, date: e.date, supplier: e.supplier, total: e.total, number: e.number })), ...drafts.map(d => ({ key: 'r:' + d.id, date: d.date, supplier: d.supplier, total: d.total, number: d.number }))]
  const rec = m.income.filter(d => [320, 400].includes(+d.type) && +d.status !== 2).map(d => ({ key: 'd:' + d.id, date: d.date, supplier: d.client, total: Math.abs(+d.total), number: d.number }))
  const O = matchCharges(outs, exp), I = matchCharges(ins.map(t => ({ ...t, desc: '' })), rec)
  const row = dir => r => ({ id: r.t.id, dir, src: r.t.src, date: r.t.date, charged: r.t.charged || r.t.date, name: r.t.name, desc: r.t.desc, amount: r.t.amount,
    st: skip[r.t.id] ? 'skip' : r.st, why: skip[r.t.id] ? skip[r.t.id].why : r.why || '', note: skip[r.t.id] ? skip[r.t.id].note || '' : '', docs: r.docs.map(d => ({ key: d.key, supplier: d.supplier, number: d.number, total: d.total })) })
  return { at: ob.at, accounts: ob.accounts, rows: [...O.rows.map(row('out')), ...I.rows.filter(r => r.st !== 'nodoc').map(row('in'))].sort((a, b) => (a.date < b.date ? 1 : -1)) }
}
// Income is the money that reached the bank (Ben, 16.12.2026). Each deposit is matched to our invoices in Morning;
// what is not matched waits for Ben's answer (fin/incdec).
export function incomeOf(ob, m, dec = {}, vatRate = 18) {
  const ins = ob.tx.map(t => t.inTx).filter(t => t && t.src === 'bank') // a credit on the card is a refund, not income
  const docs = m.income.filter(d => [300, 305, 320].includes(+d.type) && ![3, 4].includes(+d.status)).map(d => ({ key: 'd:' + d.id, id: d.id, type: +d.type, number: d.number, date: d.date, client: d.client, total: Math.abs(+d.total), exVat: Math.abs(+d.exVat) }))
  const R = matchIncome(ins, docs, dec, (+vatRate || 18) / 100)
  return { at: ob.at, src: ob.src || 'live', rows: R.rows.map(r => ({ id: r.t.id, date: r.t.date, name: r.t.name, desc: r.t.desc, amount: r.t.amount, st: r.st, auto: r.auto || '', why: r.why, note: r.note || '',
    exVat: r.exVat, withheld: r.withheld, counted: r.counted, docs: r.docs.map(d => ({ id: d.id, type: d.type, number: d.number, client: d.client, total: d.total })) })) }
}
// Bank transfers for buying the brewery, an investment and not a running cost (shown apart in the app's money tab).
const ACQ_TXT = /רכישת\s*(?:ה)?מבשל/
// Money sent to repay the loan ("עבור הלוואה"). Not "הלוואת בעלים", which is money between the owners and the business.
const LOAN_TXT = /הלוואה|הלואה/
// The loan of 250,000 ₪ taken in September 2026, repaid at 7,950 ₪ a month from December 2026 (Ben, 21.12.2026), until it is changed in the app.
// Stopping it keeps the record with off: true, so the default does not come back.
const LOAN_DEFAULT = { amount: 7950, principal: 250000, from: '2026-12', n: 0 }
async function finance(sess, url) {
  if (!sess.finance) bad('אין לך הרשאה לכספים', 403)
  const m = await morningCache(url.searchParams.get('force') === '1')
  let payroll = [], payrollError = ''
  try {
    usePubStore(pubStore())
    const out = await payByRole('מבשלה', '2026-10', null)
    payroll = out.rows
  } catch (e) { payrollError = 'השכר מאפליקציית הפאב לא נטען' ; console.error('payroll', e) }
  const [manual, liters, rates, settings, acct, loanRaw] = await Promise.all(['fin/manual', 'fin/liters', 'fin/rates', 'settings', ACCT, 'fin/loan'].map(read))
  const lr = loanRaw && Object.keys(loanRaw).length ? loanRaw : LOAN_DEFAULT, loan = !lr.off && +lr.amount > 0 ? lr : null
  let accounts = null, bankInc = null, bankIncError = '', bankOut = null, bankAcq = null, bankLoan = null, debts = null
  const [debtDec, autopay] = (await Promise.all(['fin/debts', 'fin/autopay'].map(read))).map(x => x || {})
  try {
    const ob = await obCache(false, m.biz); accounts = ob.src === 'live' ? ob.accounts : null
    bankInc = incomeOf(ob, m, (await read('fin/incdec')) || {}, (settings || {}).vatRate)
    // money that left with no approved expense in Morning (none at all, or only a draft): a cost all the same (Ben, 17.12.2026)
    const drafts = await morningAll('/expenses/drafts/search', {}).then(x => x.filter(d => d && d.active !== false && Number(d.status) !== 100).map(normDraft)).catch(() => [])
    bankOut = bankOf(ob, m, drafts, (acct || {}).bankSkip || {}).rows
      .filter(r => r.dir === 'out' && (r.st === 'open' || (r.st === 'match' && r.docs.length && r.docs.every(d => d.key[0] === 'r'))))
      .map(r => ({ id: r.id, date: r.date, name: r.name, desc: r.desc, src: r.src, amount: r.amount, draft: r.st === 'match' }))
    debts = debtsOf(m.expenses, bankOf(ob, m, [], {}).rows, debtDec, dayIL(ob.at), autopay) // without the drafts: a second copy in the drafts must not take the payment of an approved invoice
    // payments for buying the brewery with no approved invoice in Morning, even if marked "no document needed" (Ben, 21.12.2026)
    bankAcq = bankOf(ob, m, drafts, {}).rows
      .filter(r => r.dir === 'out' && ACQ_TXT.test(r.desc + ' ' + r.name) && !(r.st === 'match' && r.docs.some(d => d.key[0] === 'e')))
      .map(r => ({ id: r.id, date: r.date, name: r.name, desc: r.desc, src: r.src, amount: r.amount, draft: r.st === 'match' }))
    // transfers that repay the loan: shown beside the fixed monthly sum, never counted on top of it (Ben, 21.12.2026)
    bankLoan = bankOf(ob, m, drafts, {}).rows.filter(r => r.dir === 'out' && LOAN_TXT.test(r.desc + ' ' + r.name))
      .map(r => ({ id: r.id, date: r.date, name: r.name, desc: r.desc, src: r.src, amount: r.amount }))
  } catch (e) { console.error('finance bank', e); bankIncError = (e && e.message) || 'הבנק לא נטען' }
  if (!debts) debts = debtsOf(m.expenses, null, debtDec, '', autopay) // no bank data: only what Morning and Ben say
  return { at: m.at, income: m.income, expenses: m.expenses, payroll, payrollError, manual: manual || {}, liters: liters || {}, rates: rates || {}, settings: settings || {}, accounts, bankInc, bankIncError, bankOut, bankAcq, loan, bankLoan, debts, autopay }
}
async function syncMorning() {
  await morningToken(false)
  const [clients, sups] = await Promise.all([morningAll('/clients/search', { active: true }), morningAll('/suppliers/search', { active: true })])
  let nc = 0, ns = 0
  const pick = (o, ...k) => { for (const x of k) { const v = o && o[x]; if (Array.isArray(v) && v.length) return String(v[0]); if (v) return String(v) } return '' }
  await mutate('customers', d => {
    for (const c of clients) {
      if (!c || !c.id || !c.name) continue
      const hit = Object.entries(d).find(([, x]) => x.morningId === c.id) || Object.entries(d).find(([, x]) => !x.morningId && x.name === c.name)
      const id = hit ? hit[0] : 'c' + rid(), old = hit ? hit[1] : { type: 'שיטה', active: true }
      if (!hit) nc++
      d[id] = { ...old, morningId: c.id, name: clean(c.name, 120), phone: old.phone || pick(c, 'phone', 'mobile'), email: old.email || pick(c, 'emails'), address: old.address || [c.address, c.city].filter(Boolean).join(', '), taxId: c.taxId || old.taxId || '' }
    }
    return d
  })
  await mutate('suppliers', d => {
    for (const s of sups) {
      if (!s || !s.id || !s.name) continue
      const nm = String(s.name).trim()
      const hit = Object.entries(d).find(([, x]) => x.morningId === s.id) || Object.entries(d).find(([, x]) => !x.morningId && (x.name === nm || nm.includes(x.name)))
      const id = hit ? hit[0] : 's' + rid(), old = hit ? hit[1] : {}
      if (!hit) ns++
      d[id] = { ...old, morningId: s.id, name: hit && old.name && old.name.length < nm.length && nm.includes(old.name) ? old.name : clean(nm, 120), morningName: clean(nm, 120), phone: old.phone || pick(s, 'phone', 'mobile'), email: old.email || pick(s, 'emails'), taxId: s.taxId || old.taxId || '' }
    }
    return d
  })
  return { customers: clients.length, suppliers: sups.length, newCustomers: nc, newSuppliers: ns }
}


/* ---------- the shared Google calendar (MEZEG+Shitta), read through its secret iCal address ---------- */
// The address is a secret: anyone holding it can read the calendar. It stays on the server and is never sent back.
const CAL_TTL = 10 * 60 * 1000
const icsUnesc = s => String(s || '').replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1')
const pad2 = n => String(n).padStart(2, '0')
const ilParts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function icsTime(v, params) {
  // returns { date: 'YYYY-MM-DD', time: 'HH:MM' or '' } in Israel time
  const m = String(v || '').match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/)
  if (!m) return null
  if (!m[4] || /VALUE=DATE(?!-)/.test(params || '')) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: '' }
  if (m[7]) {
    const p = Object.fromEntries(ilParts.formatToParts(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)))).map(x => [x.type, x.value]))
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
  }
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` } // a wall time in the event's zone (Israel for this calendar)
}
const dAdd = (ds, n) => { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const dDiff = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 864e5)
const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }
// Dates of a repeating event between from and to (inclusive), for the common rules: daily, weekly (with days), monthly, yearly.
function expand(start, rule, from, to) {
  const r = Object.fromEntries(String(rule).split(';').map(x => x.split('=')))
  const iv = Math.max(1, +r.INTERVAL || 1), count = +r.COUNT || 0, until = r.UNTIL ? icsTime(r.UNTIL.replace(/Z$/, ''), '').date : '9999-12-31'
  const out = []; let n = 0
  const take = d => { n++; if (count && n > count) return false; if (d > until) return false; if (d >= from && d <= to) out.push(d); return true }
  if (r.FREQ === 'DAILY') { for (let d = start; d <= to; d = dAdd(d, iv)) if (!take(d)) break }
  else if (r.FREQ === 'WEEKLY') {
    const days = r.BYDAY ? r.BYDAY.split(',').map(x => WD[x.slice(-2)]).filter(x => x != null).sort() : [new Date(start + 'T12:00:00Z').getUTCDay()]
    const wk0 = dAdd(start, -new Date(start + 'T12:00:00Z').getUTCDay())
    outer: for (let w = wk0; w <= to; w = dAdd(w, 7 * iv)) for (const k of days) { const d = dAdd(w, k); if (d < start) continue; if (d > to) break outer; if (!take(d)) break outer }
  }
  else if (r.FREQ === 'MONTHLY' || r.FREQ === 'YEARLY') {
    const [y, m, dd] = start.split('-').map(Number), step = r.FREQ === 'MONTHLY' ? iv : 12 * iv
    for (let i = 0; i < 600; i++) {
      const t = new Date(Date.UTC(y, m - 1 + i * step, dd, 12)); if (t.getUTCDate() !== dd) continue
      const d = t.toISOString().slice(0, 10); if (d > to) break; if (!take(d)) break
    }
  }
  else take(start)
  return out
}
function parseIcs(text, from, to) {
  const lines = String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')
  let name = '', cur = null; const evs = []
  for (const ln of lines) {
    if (ln === 'BEGIN:VEVENT') { cur = { ex: [] }; continue }
    if (ln === 'END:VEVENT') { if (cur) evs.push(cur); cur = null; continue }
    const i = ln.indexOf(':'); if (i < 0) continue
    const head = ln.slice(0, i), val = ln.slice(i + 1), key = head.split(';')[0], params = head.slice(key.length)
    if (!cur) { if (key === 'X-WR-CALNAME') name = icsUnesc(val); continue }
    if (key === 'SUMMARY') cur.title = icsUnesc(val)
    else if (key === 'DESCRIPTION') cur.desc = icsUnesc(val).replace(/<[^>]+>/g, ' ').slice(0, 400)
    else if (key === 'LOCATION') cur.loc = icsUnesc(val).slice(0, 160)
    else if (key === 'UID') cur.uid = val
    else if (key === 'STATUS') cur.status = val
    else if (key === 'RRULE') cur.rrule = val
    else if (key === 'DTSTART') cur.s = icsTime(val, params)
    else if (key === 'DTEND') cur.e = icsTime(val, params)
    else if (key === 'RECURRENCE-ID') cur.rid = icsTime(val, params)
    else if (key === 'EXDATE') for (const v of val.split(',')) { const t = icsTime(v, params); if (t) cur.ex.push(t.date) }
  }
  // instances changed on one date replace that date of their series
  const moved = new Set(evs.filter(e => e.rid && e.uid).map(e => e.uid + '|' + e.rid.date))
  const out = []
  for (const e of evs) {
    if (!e.s || e.status === 'CANCELLED' && !e.rid) continue
    const allDay = !e.s.time, span = e.e ? Math.max(0, dDiff(e.s.date, e.e.date) - (allDay ? 1 : 0)) : 0
    const dates = e.rrule && !e.rid ? expand(e.s.date, e.rrule, dAdd(from, -span), to).filter(d => !e.ex.includes(d) && !moved.has(e.uid + '|' + d)) : [e.s.date]
    if (e.status === 'CANCELLED') continue
    for (const d of dates) {
      const end = dAdd(d, span)
      if (end < from || d > to) continue
      out.push({ id: (e.uid || '') + '|' + d, title: e.title || '(בלי כותרת)', date: d, end, time: e.s.time, endTime: e.e ? e.e.time : '', allDay, loc: e.loc || '', desc: e.desc || '' })
    }
  }
  out.sort((a, b) => (a.date + (a.time || '00:00') < b.date + (b.time || '00:00') ? -1 : 1))
  return { name, events: out }
}
async function fetchIcs(url) {
  let r
  try { r = await _fetch(url, { headers: { accept: 'text/calendar' } }) } catch (e) { bad('אין גישה לכתובת היומן. בודקים שהועתקה כולה') }
  if (!r.ok) bad(r.status === 404 ? 'גוגל לא מכיר את הכתובת הזו. אולי היא אופסה, מעתיקים שוב מההגדרות של היומן' : 'היומן לא נפתח (שגיאה ' + r.status + ')')
  const t = await r.text()
  if (!/BEGIN:VCALENDAR/.test(t)) bad('הכתובת לא מחזירה יומן. צריך את "הכתובת הסודית בפורמט iCal"')
  return t
}
async function saveCalendar(sess, b) {
  if (b.clear) { await store().delete('sys/calendar').catch(() => {}); await store().delete('cache/calendar').catch(() => {}); return { ok: true } }
  const url = clean(b.url, 600).replace(/^webcal:/i, 'https:')
  if (!/^https:\/\/[^\s]+$/i.test(url)) bad('צריך כתובת שמתחילה ב־https')
  const t = await fetchIcs(url), p = parseIcs(t, todayIL(), dAdd(todayIL(), 60))
  await store().setJSON('sys/calendar', { url, name: p.name, at: Date.now() })
  await store().delete('cache/calendar').catch(() => {})
  return { name: p.name, upcoming: p.events.length }
}
async function calendar(sess, url) {
  const cfg = await read('sys/calendar'); if (!cfg || !cfg.url) return { configured: false, events: [] }
  const force = url.searchParams.get('force') === '1'
  let c = await read('cache/calendar')
  if (!c || force || Date.now() - c.at > CAL_TTL) {
    const t = await fetchIcs(cfg.url), today = todayIL()
    const p = parseIcs(t, dAdd(today, -45), dAdd(today, 120))
    c = { at: Date.now(), name: p.name || cfg.name || '', events: p.events }
    await store().setJSON('cache/calendar', c)
  }
  // a brewer sees only the days around today, to pick the customer of today's bottling
  if (sess.role === 'brewer') { const t = todayIL(), lo = dAdd(t, -2), hi = dAdd(t, 3); return { configured: true, at: c.at, name: c.name, events: c.events.filter(e => (e.end || e.date) >= lo && e.date <= hi).map(e => ({ id: e.id, title: e.title, date: e.date, end: e.end, time: e.time, endTime: e.endTime, allDay: e.allDay })) } }
  return { configured: true, at: c.at, name: c.name, events: c.events }
}

/* ---------- visits to the shop site (sheeta-beer.co.il), read from its own stats API ---------- */
// Whoever holds the stats link can see the numbers, so its key stays on the server, like the calendar address.
const SITE_STATS = 'https://sheeta-beer.co.il/api/stats'
async function fetchSite(key, days) {
  let r
  try { r = await _fetch(`${SITE_STATS}?days=${days}`, { headers: { 'x-stats-key': key }, signal: AbortSignal.timeout(20000) }) } catch (e) { bad('האתר לא עונה כרגע. נסו שוב בעוד רגע', 502) }
  if (r.status === 401) bad('האתר לא מקבל את הקישור הזה. מעתיקים אותו שוב, כולל כל מה שאחרי הסימן #')
  const j = await r.json().catch(() => null)
  if (!r.ok || !j || !Array.isArray(j.days)) bad('נתוני האתר לא נטענו (שגיאה ' + r.status + ')', 502)
  return j
}
async function saveSite(sess, b) {
  if (b.clear) { await store().delete('sys/site'); return { ok: true } }
  const key = (/(?:^|#)([a-f0-9]{32})$/.exec(clean(b.url, 300)) || [])[1]
  if (!key) bad('צריך את הקישור המלא לדשבורד, כולל כל מה שאחרי הסימן #')
  await fetchSite(key, 1)
  await store().setJSON('sys/site', { key, at: Date.now() })
}
async function siteStats(sess, url) {
  if (!sess.finance) bad('אין לך הרשאה לנתוני האתר', 403)
  const cfg = await read('sys/site'); if (!cfg || !cfg.key) return { configured: false }
  const n = +url.searchParams.get('days')
  return { configured: true, ...await fetchSite(cfg.key, [1, 7, 30, 90].includes(n) ? n : 7) }
}

/* ---------- business data ---------- */
async function state(sess) {
  await addBeers()
  if (sess.role === 'brewer') return brewerState(sess)
  const keys = ['users', 'customers', 'suppliers', 'products', 'orders', 'stock', 'settings', 'sys/morning', 'delivery', 'runs', 'kegs', 'sys/calendar', 'deposit', 'sys/gmail', 'acct', 'bottling']
  const [users, customers, suppliers, products, orders, stock, settings, mcfg, delivery, runs, kegs, calc, dep, gm, acct, bottling] = (await Promise.all(keys.map(read))).map(x => x || {})
  return {
    bottling: sess.finance ? recentBottling(bottling, 120) : Object.fromEntries(Object.entries(recentBottling(bottling, 120)).map(([id, r]) => [id, { ...r, inv: r.inv ? { number: r.inv.number } : undefined }])),
    me: sess, now: Date.now(), today: todayIL(),
    users: sess.role === 'owner' ? Object.entries(users).map(([id, u]) => pubUser(id, u)) : [],
    customers, suppliers, products, orders, stock: stock.moves || [], settings,
    delivery: { areas: delivery.areas || {}, truckKegs: delivery.truckKegs || 40, holdDays: delivery.holdDays || 30, driver: delivery.driver || '' },
    runs, kegs: kegs.moves || [],
    morning: { configured: !!(mcfg.id && mcfg.secret), id: mcfg.id ? String(mcfg.id).slice(0, 6) + '…' : '' },
    calendar: { configured: !!(calc.url), name: calc.name || '' },
    deposit: sess.finance ? { due: dueItems(dep, todayIL()), cfg: cfgOf(dep) } : null,
    gmail: { configured: !!(gm.user && gm.pass), user: gm.user || '' },
    acct: sess.finance ? acctCfgOf(acct) : null,
  }
}
const ORDER_ST = ['received', 'reserved', 'ready', 'scheduled', 'delivered', 'cancelled']
async function areaIdOk(v) {
  const a = clean(v, 20); if (!a) return ''
  const dl = (await read('delivery')) || {}
  if (!(dl.areas || {})[a]) bad('האזור לא נמצא. מגדירים אזורים במשלוחים')
  return a
}
async function saveCustomer(sess, b) {
  const id = clean(b.id, 20) || 'c' + rid(), name = clean(b.name, 120); if (!name) bad('חסר שם לקוח')
  const areaId = await areaIdOk(b.areaId)
  await mutate('customers', d => {
    const old = d[id] || {}
    d[id] = { ...old, name, type: clean(b.type, 30) || 'שיטה', contact: clean(b.contact, 60), phone: clean(b.phone, 30), email: clean(b.email, 120), address: clean(b.address, 160), areaId, calNames: clean(b.calNames, 100), days: clean(b.days, 60), terms: clean(b.terms, 40), notes: clean(b.notes, 1000), active: b.active !== false,
      // how bottles are charged: per unit (the price in the order or the product) or per liter at this price (Ben, 21.12.2026)
      bill: b.bill === undefined ? (old.bill || 'unit') : (b.bill === 'liter' ? 'liter' : 'unit'), ppl: b.ppl === undefined ? (old.ppl || 0) : num(b.ppl, 0, 1e4) }
    delete d[id].area
    return d
  })
  return { id }
}
// Quick assignment from the areas screen: a customer's area and address only.
async function custArea(sess, b) {
  const id = clean(b.id, 20), areaId = await areaIdOk(b.areaId)
  await mutate('customers', d => {
    if (!d[id]) bad('הלקוח לא נמצא', 404)
    d[id].areaId = areaId; delete d[id].area
    if (b.address !== undefined) d[id].address = clean(b.address, 160)
    return d
  })
}

/* ---------- deliveries: areas with fixed days, runs per day and area, kegs out and back ---------- */
// An order joins the run of its delivery date ("due") and its customer's area. A run is not stored as a list of
// orders; only what people choose about it is kept: the driver, the order of the stops, pickup-only stops, a note.
const runKeyOk = k => /^\d{4}-\d{2}-\d{2}\|[A-Za-z0-9]{0,20}$/.test(String(k || ''))
async function saveDelivery(sess, b) {
  const list = (Array.isArray(b.areas) ? b.areas : []).slice(0, 30)
  const areas = {}
  list.forEach((a, i) => {
    const name = clean(a && a.name, 40); if (!name) return
    const id = /^[A-Za-z0-9]{1,20}$/.test(String(a.id || '')) ? a.id : 'a' + rid()
    const days = [...new Set((Array.isArray(a.days) ? a.days : []).map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort()
    areas[id] = { name, days, note: clean(a.note, 120), ord: i }
  })
  const names = Object.values(areas).map(a => a.name)
  if (new Set(names).size !== names.length) bad('יש שני אזורים עם אותו שם')
  await mutate('delivery', d => ({ ...d, areas, truckKegs: Math.round(num(b.truckKegs, 1, 1000)) || 40, holdDays: Math.round(num(b.holdDays, 1, 365)) || 30, driver: clean(b.driver, 40) }))
  // customers of an area that was removed are left without an area
  await mutate('customers', d => { let ch = false; for (const c of Object.values(d)) if (c.areaId && !areas[c.areaId]) { c.areaId = ''; ch = true } return ch ? d : undefined })
}
async function saveRun(sess, b) {
  const key = String(b.key || ''); if (!runKeyOk(key)) bad('סבב לא תקין')
  const ids = v => [...new Set((Array.isArray(v) ? v : []).map(x => clean(x, 20)).filter(Boolean))].slice(0, 60)
  await mutate('runs', d => {
    const old = d[key] || {}
    d[key] = { ...old, driver: b.driver !== undefined ? clean(b.driver, 40) : (old.driver || ''), stops: b.stops !== undefined ? ids(b.stops) : (old.stops || []), pickups: b.pickups !== undefined ? ids(b.pickups) : (old.pickups || []), note: b.note !== undefined ? clean(b.note, 300) : (old.note || ''), updatedAt: Date.now() }
    return d
  })
}
// One stop handed over: its orders become "delivered", with the kegs that left and the empties that came back.
async function deliver(sess, b) {
  const ids = [...new Set((Array.isArray(b.orderIds) ? b.orderIds : []).map(x => clean(x, 20)).filter(Boolean))].slice(0, 30)
  if (!ids.length) bad('אין הזמנות לסמן')
  const at = dOK(b.date) ? b.date : todayIL()
  if (at > todayIL()) bad('אי אפשר לסמן מסירה בתאריך עתידי')
  const back = Math.round(num(b.kegsBack, 0, 1e4)), out = b.kegsOut && typeof b.kegsOut === 'object' ? b.kegsOut : {}
  const saved = {}
  await mutate('orders', d => {
    ids.forEach((id, i) => {
      const o = d[id]; if (!o) bad('הזמנה לא נמצאה', 404)
      if (o.status === 'cancelled') bad('הזמנה ' + o.no + ' בוטלה')
      o.status = 'delivered'; o.deliveredAt = at; o.deliveredBy = sess.name; o.updatedAt = Date.now()
      if (out[id] !== undefined) o.kegsOut = Math.round(num(out[id], 0, 1e4))
      o.kegsBack = i === 0 ? back : 0
      saved[id] = o
    })
    return d
  })
  await mutate('stock', d => {
    const moves = (d.moves || []).filter(m => !ids.includes(m.orderId))
    d.moves = moves.concat(...ids.map(id => stockMovesFor(saved[id], id)))
    return d
  })
  return { delivered: ids.length }
}
// Empty kegs picked up without an order (a pickup-only stop), or a correction of kegs held by a customer.
async function kegMove(sess, b) {
  const customerId = clean(b.customerId, 20); if (!customerId) bad('צריך לקוח')
  const back = Math.round(num(b.back, -1e4, 1e4)); if (!back) bad('צריך כמות חביות')
  const at = dOK(b.at) ? b.at : todayIL()
  await mutate('kegs', d => { (d.moves = d.moves || []).push({ id: 'k' + rid(), at, customerId, back, note: clean(b.note, 120), runKey: runKeyOk(b.runKey) ? b.runKey : '', by: sess.name }); return d })
}
async function delKegMove(sess, b) {
  const id = clean(b.id, 30)
  await mutate('kegs', d => { const n = (d.moves || []).filter(m => m.id !== id); if (n.length === (d.moves || []).length) return undefined; d.moves = n; return d })
}
async function saveSupplier(sess, b) {
  const id = clean(b.id, 20) || 's' + rid(), name = clean(b.name, 120); if (!name) bad('חסר שם ספק')
  await mutate('suppliers', d => {
    const old = d[id] || {}
    d[id] = { ...old, name, kind: clean(b.kind, 60), contact: clean(b.contact, 60), phone: clean(b.phone, 30), email: clean(b.email, 120), terms: clean(b.terms, 40), method: clean(b.method, 40), notes: clean(b.notes, 1000) }
    return d
  })
  return { id }
}
async function saveProduct(sess, b) {
  const id = clean(b.id, 20) || 'p' + rid(), beer = clean(b.beer, 80); if (!beer) bad('חסר שם בירה')
  await mutate('products', d => {
    d[id] = { ...(d[id] || {}), beer, style: clean(b.style, 80), pack: clean(b.pack, 40) || 'חבית 20 ל׳', liters: num(b.liters, 0, 1000), price: num(b.price, 0, 1e6), floor: num(b.floor, 0, 1e5), line: clean(b.line, 30) || 'שיטה', active: b.active !== false }
    return d
  })
  return { id }
}
// Liters in one unit, read from the package name ('בקבוק 330 מ״ל', 'חבית 20 ל׳'); 0 when it does not say.
const packLiters = pack => { const m = /(\d+)\s*(מ״ל|ל׳)/.exec(pack); return m ? (m[2] === 'ל׳' ? +m[1] : +m[1] / 1000) : /ארגז 24/.test(pack) ? 7.92 : 0 }
const beerKey = v => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase()
// A beer typed by hand: the product with that name and package, or a new one,
// with the price of the order line it was typed in, or none (from the bottling screen) until Ben sets it.
async function typedProduct(name, pack, line, price = 0) {
  let id = '', added = false
  await mutate('products', d => {
    added = false
    const hit = Object.entries(d).filter(([, p]) => beerKey(p.beer) === beerKey(name) && beerKey(p.pack) === beerKey(pack)).sort((a, z) => (z[1].active !== false) - (a[1].active !== false))[0]
    if (hit) { id = hit[0]; if (hit[1].active !== false) return undefined; d[id].active = true; return d }
    id = 'p' + rid(); added = true
    d[id] = { beer: name, style: '', pack, liters: packLiters(pack), price, floor: 0, line, active: true }
    return d
  })
  return { id, added }
}
// Beers added to the list from here, once each, so one that Ben renames or turns off does not come back.
// בני דובים (Ben, 22.12.2026): brewed for a customer, and in kegs like all of that customer's beer so far.
const BEER_ADDS = [{ beer: 'בני דובים', style: '', pack: 'חבית 20 ל׳', liters: 20, price: 0, floor: 0, line: 'פרייבט לייבל', active: true }]
async function addBeers() {
  try {
    const n = ((await read('sys/beers')) || {}).n || 0; if (n >= BEER_ADDS.length) return
    await mutate('products', d => {
      const add = BEER_ADDS.slice(n).filter(b => !Object.values(d).some(p => beerKey(p.beer) === beerKey(b.beer)))
      if (!add.length) return undefined
      for (const b of add) d['p' + rid()] = { ...b }
      return d
    })
    await mutate('sys/beers', () => ({ n: BEER_ADDS.length }))
  } catch (e) { console.error('add beers', e) }
}
function stockMovesFor(order, id) {
  if (order.status !== 'delivered') return []
  return (order.lines || []).filter(l => l.productId && l.qty > 0).map(l => ({ id: 'o' + id + '.' + l.productId, at: order.deliveredAt || todayIL(), productId: l.productId, qty: -l.qty, kind: 'delivery', orderId: id }))
}
async function saveOrder(sess, b) {
  const id = clean(b.id, 20) || 'o' + rid()
  const customerId = clean(b.customerId, 20); if (!customerId) bad('צריך לבחור לקוח')
  const rows = (Array.isArray(b.lines) ? b.lines : []).map(l => {
    const typed = l.productId === '_new' // a beer that is not on the list, typed in this line
    return { productId: typed ? '' : clean(l.productId, 20), desc: typed ? '' : clean(l.desc, 120), qty: num(l.qty, 0, 1e5), price: num(l.price, 0, 1e6), ...(typed ? { beer: clean(l.beer, 80).replace(/\s+/g, ' '), pack: clean(l.pack, 40) } : {}) }
  }).filter(l => (l.productId || l.desc || l.beer) && l.qty > 0).slice(0, 40)
  if (!rows.length) bad('צריך לפחות שורה אחת עם כמות')
  if (rows.some(l => l.beer && !l.pack)) bad('צריך לבחור במה הבירה: חבית, בקבוק או פחית')
  const pl = rows.some(l => l.beer) && (((await read('customers')) || {})[customerId] || {}).type === 'פרייבט לייבל' ? 'פרייבט לייבל' : 'שיטה'
  const lines = []
  for (const { beer, pack, ...l } of rows) lines.push(beer ? { ...l, productId: (await typedProduct(beer, pack, pl, l.price)).id } : l)
  const status = ORDER_ST.includes(b.status) ? b.status : 'received'
  let saved
  await mutate('orders', d => {
    const old = d[id] || {}
    const no = old.no || Math.max(1000, ...Object.values(d).map(o => +o.no || 0)) + 1
    saved = {
      ...old, no, customerId, lines, status,
      date: dOK(b.date) ? b.date : (old.date || todayIL()), due: dOK(b.due) ? b.due : '', source: clean(b.source, 30),
      kegsOut: num(b.kegsOut, 0, 1e4), kegsBack: num(b.kegsBack, 0, 1e4), invoiceNo: clean(b.invoiceNo, 30), notes: clean(b.notes, 1000),
      deliveredAt: status === 'delivered' ? (dOK(b.deliveredAt) ? b.deliveredAt : (old.deliveredAt || todayIL())) : '',
      createdAt: old.createdAt || Date.now(), by: old.by || sess.name, updatedAt: Date.now(),
    }
    d[id] = saved; return d
  })
  await mutate('stock', d => { const moves = (d.moves || []).filter(m => m.orderId !== id); d.moves = moves.concat(stockMovesFor(saved, id)); return d })
  return { id, no: saved.no }
}
async function delOrder(sess, b) {
  const id = clean(b.id, 20)
  await mutate('orders', d => { if (!d[id]) return undefined; delete d[id]; return d })
  await mutate('stock', d => { const n = (d.moves || []).filter(m => m.orderId !== id); if (n.length === (d.moves || []).length) return undefined; d.moves = n; return d })
}
async function stockMove(sess, b) {
  const productId = clean(b.productId, 20), qty = num(b.qty, -1e5, 1e5)
  if (!productId || !qty) bad('צריך מוצר וכמות')
  await mutate('stock', d => { (d.moves = d.moves || []).push({ id: 'm' + rid(), at: dOK(b.at) ? b.at : todayIL(), productId, qty, kind: b.kind === 'packaging' ? 'packaging' : 'adjust', note: clean(b.note, 120), by: sess.name }); return d })
}
async function delMove(sess, b) {
  const id = clean(b.id, 30)
  // a delivery leaves with its order, and a bottling with its record on the bottling screen
  await mutate('stock', d => { const n = (d.moves || []).filter(m => m.id !== id || m.kind === 'delivery' || m.bottleId); if (n.length === (d.moves || []).length) return undefined; d.moves = n; return d })
}
const delFrom = key => async (sess, b) => { const id = clean(b.id, 40); await mutate(key, d => { if (!d[id]) return undefined; delete d[id]; return d }) }

/* ---------- bottling: the brewer enters how many bottles were filled, and an invoice waits for Ben (Ben, 21.12.2026) ---------- */
// A record: { at, customerId ('' = Sheeta's own beer, for stock), productId, qty, note, orderId, by, uid, createdAt,
// st: new (waiting for an invoice) | pending (being issued) | invoiced | skip (no invoice needed) | stock, inv, skip }.
const BOT = 'bottling'
const OPEN_ST = ['received', 'reserved', 'ready', 'scheduled']
const nfIL = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 2 })
const unitWord = p => { const k = String((p && p.pack) || ''); return /פחית/.test(k) ? 'פחיות' : /ארגז/.test(k) ? 'ארגזים' : /בקבוק/.test(k) ? 'בקבוקים' : /חבית/.test(k) ? 'חביות' : 'יחידות' }
const idList = v => [...new Set((Array.isArray(v) ? v : []).map(x => clean(x, 30)).filter(Boolean))].slice(0, 60)
// Everything still waiting, and the rest from the last `days` days.
function recentBottling(d, days) {
  const from = dAdd(todayIL(), -days)
  return Object.fromEntries(Object.entries(d || {}).filter(([, r]) => r.st === 'new' || r.st === 'pending' || r.at >= from))
}
// What a brewer's phone gets: names of customers and beers, open orders without prices, and his own last two weeks.
async function brewerState(sess) {
  const [customers, products, orders, bottling, calc] = (await Promise.all(['customers', 'products', 'orders', BOT, 'sys/calendar'].map(read))).map(x => x || {})
  const from = dAdd(todayIL(), -14)
  return {
    me: sess, now: Date.now(), today: todayIL(),
    customers: Object.fromEntries(Object.entries(customers).filter(([, c]) => c.active !== false).map(([id, c]) => [id, { name: c.name, calNames: c.calNames || '', type: c.type || '' }])),
    products: Object.fromEntries(Object.entries(products).filter(([, p]) => p.active !== false).map(([id, p]) => [id, { beer: p.beer, style: p.style || '', pack: p.pack || '', liters: p.liters || 0, line: p.line || '', active: true }])),
    orders: Object.fromEntries(Object.entries(orders).filter(([, o]) => OPEN_ST.includes(o.status)).map(([id, o]) => [id, { no: o.no, customerId: o.customerId, due: o.due || '', status: o.status, lines: (o.lines || []).map(l => ({ productId: l.productId, desc: l.desc, qty: l.qty })) }])),
    bottling: Object.fromEntries(Object.entries(bottling).filter(([, r]) => r.uid === sess.uid && r.at >= from).map(([id, r]) => [id, { at: r.at, customerId: r.customerId, productId: r.productId, qty: r.qty, note: r.note, st: r.st === 'pending' ? 'new' : r.st, createdAt: r.createdAt, by: r.by }])),
    calendar: { configured: !!calc.url },
    settings: {}, stock: [], suppliers: {}, users: [], delivery: { areas: {}, truckKegs: 40, holdDays: 30, driver: '' }, runs: {}, kegs: [],
    morning: { configured: false, id: '' }, gmail: { configured: false, user: '' }, deposit: null, acct: null,
  }
}
async function saveBottle(sess, b) {
  const today = todayIL(), at = dOK(b.at) ? b.at : today
  if (at > today) bad('אי אפשר להזין ביקבוק בתאריך עתידי')
  if (at < dAdd(today, -30)) bad('אפשר להזין ביקבוק עד 30 יום אחורה')
  const cid = clean(b.customerId, 20), typed = clean(b.beer, 80).replace(/\s+/g, ' '), pack = clean(b.pack, 40), qty = Math.round(num(b.qty, 0, 1e6))
  if (!(qty > 0)) bad('כמה בקבוקים בוקבקו?')
  const customers = (await read('customers')) || {}, c = cid ? customers[cid] : null
  if (cid && !c) bad('הלקוח לא נמצא', 404)
  let pid = clean(b.productId, 20), added = false
  if (!pid && typed) {
    if (!pack) bad('צריך לבחור במה הבירה: חבית, בקבוק או פחית')
    ;({ id: pid, added } = await typedProduct(typed, pack, cid ? 'פרייבט לייבל' : 'שיטה'))
  }
  const [products, orders] = (await Promise.all(['products', 'orders'].map(read))).map(x => x || {}), p = products[pid]
  if (!p) bad('צריך לבחור איזו בירה בוקבקה')
  // the customer's open order with this beer (the earliest delivery date), for its price and its invoice number later
  const o = cid ? Object.entries(orders).filter(([, x]) => x.customerId === cid && OPEN_ST.includes(x.status) && (x.lines || []).some(l => l.productId === pid)).sort((a, z) => String(a[1].due || '9999').localeCompare(String(z[1].due || '9999')))[0] : null
  const id = 'b' + rid(), note = clean(b.note, 120)
  const rec = { at, customerId: cid, productId: pid, qty, note, orderId: o ? o[0] : '', by: sess.name, uid: sess.uid, createdAt: Date.now(), st: cid ? 'new' : 'stock' }
  await mutate(BOT, d => { d[id] = rec; return d })
  await mutate('stock', d => { (d.moves = d.moves || []).push({ id: 'm' + id, at, productId: pid, qty, kind: 'packaging', note: ('ביקבוק' + (c ? ' · ' + c.name : '') + (note ? ' · ' + note : '')).slice(0, 120), by: sess.name, bottleId: id }); return d })
  try {
    usePubStore(pubStore())
    await notify({ title: 'ביקבוק · ' + (c ? c.name : 'מלאי שיטה'), body: `${sess.name} הזין/ה ${nfIL.format(qty)} ${unitWord(p)} ${p.beer}${p.pack ? ' (' + p.pack + ')' : ''}${c ? '. החשבונית מוכנה לבדיקה ולהפקה' : ', למלאי'}${added ? '. בירה חדשה ברשימה, עוד בלי מחיר' : ''}`, tag: 'bottle-' + id, url: '/manage/#bottling' })
  } catch (e) { console.error('notify bottling', e) }
  return { id, orderNo: o ? o[1].no : null }
}
// A wrong entry. The brewer may take back only his own, from today or yesterday; an invoiced one is fixed in Morning.
async function delBottle(sess, b) {
  const id = clean(b.id, 30); let gone = null
  await mutate(BOT, d => {
    const r = d[id]; if (!r) return undefined
    if (r.st === 'invoiced' || r.st === 'pending') bad('על הביקבוק הזה כבר הופקה חשבונית. מתקנים בחשבונית זיכוי במורנינג', 409)
    if (sess.role === 'brewer' && (r.uid !== sess.uid || r.at < dAdd(todayIL(), -1))) bad('אפשר למחוק רק ביקבוק שהזנת היום או אתמול. לתיקון אחר פונים לבן', 403)
    gone = r; delete d[id]; return d
  })
  if (gone) await mutate('stock', d => { const n = (d.moves || []).filter(m => m.bottleId !== id); if (n.length === (d.moves || []).length) return undefined; d.moves = n; return d })
}
// No invoice for these (Ben's call, for example beer that was already paid for), and back.
async function skipBottle(sess, b) {
  finGuard(sess)
  const ids = idList(b.ids); if (!ids.length) bad('לא נבחר ביקבוק')
  await mutate(BOT, d => {
    let ch = false
    for (const id of ids) {
      const r = d[id]; if (!r || !r.customerId) continue
      if (b.undo && r.st === 'skip') { r.st = 'new'; delete r.skip; ch = true }
      else if (!b.undo && r.st === 'new') { r.st = 'skip'; r.skip = { why: clean(b.why, 80), by: sess.name, at: Date.now() }; ch = true }
    }
    return ch ? d : undefined
  })
}
// One bottled line on the invoice. Per liter, the bottles stay the quantity, at the liter price times the bottle size,
// so that the deposit report counts the bottles and the purchase tax reads the liters from "330 מ״ל" in the line.
function bottleLine(r, c, p, orders, settings) {
  const beer = p ? p.beer : 'בירה', pack = p ? p.pack || '' : '', warn = [], name = beer + (pack ? ' · ' + pack : '')
  if (c && c.bill === 'liter') {
    const ppl = +c.ppl || +settings.listPrice || 0, lpu = p ? +p.liters || 0 : 0
    if (!(lpu > 0)) warn.push(`ב${name} לא רשום כמה ליטרים ביחידה. מתקנים במוצר, או את המחיר כאן`)
    if (!(+c.ppl > 0)) warn.push(`ללקוח לא רשום מחיר לליטר, ולכן נלקח המחיר הסיטונאי מההגדרות (${nfIL.format(ppl)} ₪)`)
    return { rec: r.id, desc: `${name} · ${nfIL.format(ppl)} ₪ לליטר, ${nfIL.format(r2(r.qty * lpu))} ליטר`, qty: r.qty, price: Math.round(ppl * lpu * 1e4) / 1e4, basis: 'liter', liters: r2(r.qty * lpu), warn }
  }
  const o = r.orderId && orders[r.orderId], ol = o && (o.lines || []).find(l => l.productId === r.productId)
  const price = ol && +ol.price > 0 ? +ol.price : (p ? +p.price || 0 : 0)
  if (!(price > 0)) warn.push(`אין מחיר ל${name}. מוסיפים מחיר במוצר או בהזמנה, או כותבים אותו כאן`)
  return { rec: r.id, desc: name, qty: r.qty, price, basis: ol && +ol.price > 0 ? 'order' : 'product', orderNo: o ? o.no : null, warn }
}
// The invoices waiting for Ben: one per customer, with every bottling of his that has no invoice yet, and his advances.
export function bottleDrafts({ recs, customers, products, orders, income, settings }) {
  const by = {}
  for (const [id, r] of Object.entries(recs || {})) if (r.st === 'new' && r.customerId) (by[r.customerId] = by[r.customerId] || []).push({ ...r, id })
  return Object.entries(by).map(([cid, rs]) => {
    rs.sort((a, z) => (a.at < z.at ? -1 : a.at > z.at ? 1 : (a.createdAt || 0) - (z.createdAt || 0)))
    const c = (customers || {})[cid] || null, lines = rs.map(r => bottleLine(r, c, (products || {})[r.productId], orders || {}, settings || {}))
    const sub = r2(lines.reduce((s, l) => s + l.qty * l.price, 0)), advs = income && c ? advOf(income, c.morningId) : []
    const warn = [...new Set(lines.flatMap(l => l.warn))]
    if (!c) warn.push('הלקוח נמחק מהאפליקציה')
    else if (!c.morningId) warn.push('הלקוח לא מחובר ללקוח במורנינג, ולכן אין בדיקת מקדמות ומורנינג יפתח לקוח חדש בשם הזה. עושים "סנכרון ממורנינג" בלקוחות')
    return {
      customerId: cid, name: c ? c.name : 'לקוח שנמחק', morningId: c ? c.morningId || '' : '', email: c && emailOk(c.email) ? c.email : '', bill: c ? c.bill || 'unit' : 'unit',
      recs: rs.map(r => r.id), lines: lines.map(({ warn: w, ...l }) => l), sub, adv: { avail: r2(advs.reduce((s, a) => s + a.left, 0)), docs: advs }, warn,
    }
  }).sort((a, z) => String(a.name).localeCompare(String(z.name), 'he'))
}
async function bottlingData(sess) {
  finGuard(sess)
  const [recs, customers, products, orders, settings, mcfg] = (await Promise.all([BOT, 'customers', 'products', 'orders', 'settings', 'sys/morning'].map(read))).map(x => x || {})
  let income = null, morningError = ''
  if (mcfg.id && mcfg.secret) { try { income = (await morningCache(false)).income } catch (e) { morningError = (e && e.message) || 'מורנינג לא נטען' } }
  else morningError = 'מורנינג לא מחובר, ולכן אי אפשר לבדוק מקדמות ולהפיק את החשבונית מכאן'
  return { at: Date.now(), drafts: bottleDrafts({ recs, customers, products, orders, income, settings }), morningError, vatRate: +settings.vatRate || 18 }
}
// Issue the tax invoice in Morning, from the lines Ben checked. The advance is worked out again here from a fresh read of
// Morning, so an advance that was taken off a minute ago (here or in Morning itself) is not taken off twice.
async function issueBottle(sess, b) {
  finGuard(sess)
  const cid = clean(b.customerId, 20), ids = idList(b.recs), today = todayIL()
  if (!cid || !ids.length) bad('אין ביקבוקים לחשבונית')
  const date = dOK(b.date) ? b.date : today; if (date > today) bad('תאריך החשבונית לא יכול להיות עתידי')
  const due = dOK(b.due) ? b.due : ''; if (due && due < date) bad('תאריך התשלום לפני תאריך החשבונית')
  const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 30).map(l => ({ desc: clean(l && l.desc, 200), qty: num(l && l.qty, 0, 1e6), price: Math.round(num(l && l.price, -1e7, 1e7) * 1e4) / 1e4 })).filter(l => l.desc && l.qty > 0)
  if (!lines.length) bad('צריך לפחות שורה אחת עם תיאור וכמות')
  const [customers, mcfg] = await Promise.all(['customers', 'sys/morning'].map(read))
  const c = (customers || {})[cid]; if (!c) bad('הלקוח לא נמצא', 404)
  if (!mcfg || !mcfg.id || !mcfg.secret) bad('מורנינג לא מחובר', 412)
  if (b.send && !emailOk(c.email)) bad('ללקוח אין כתובת מייל באפליקציה. מבטלים את השליחה, או מוסיפים לו מייל')
  // taken first, so two clicks cannot issue two invoices; one stuck for 3 minutes may be tried again
  const stale = r => r.st === 'pending' && Date.now() - (r.pAt || 0) > 3 * 60e3
  await mutate(BOT, d => {
    for (const id of ids) {
      const r = d[id]; if (!r || r.customerId !== cid) bad('ביקבוק לא נמצא. מרעננים את המסך', 409)
      if (r.st === 'invoiced') bad('על הביקבוק הזה כבר הופקה חשבונית ' + ((r.inv && r.inv.number) || ''), 409)
      if (r.st === 'pending' && !stale(r)) bad('החשבונית כבר בהפקה', 409)
      if (!['new', 'pending'].includes(r.st)) bad('הביקבוק סומן "לא צריך חשבונית". מחזירים אותו קודם', 409)
    }
    for (const id of ids) { d[id].st = 'pending'; d[id].pAt = Date.now(); d[id].pBy = sess.name }
    return d
  })
  const back = () => mutate(BOT, d => { let ch = false; for (const id of ids) if (d[id] && d[id].st === 'pending') { d[id].st = 'new'; delete d[id].pAt; delete d[id].pBy; ch = true } return ch ? d : undefined })
  let j, adv = 0, sub = 0
  const advDocs = []
  try {
    sub = r2(lines.reduce((s, l) => s + l.qty * l.price, 0))
    if (b.adv && c.morningId) {
      const advs = advOf((await morningCache(true)).income, c.morningId)
      let want = Math.min(r2(advs.reduce((s, a) => s + a.left, 0)), sub)
      for (const a of advs) { if (want <= 0.004) break; const t = r2(Math.min(a.left, want)); advDocs.push(a); adv = r2(adv + t); want = r2(want - t) }
    }
    if (!(r2(sub - adv) > 0)) bad('הסכום לחשבונית אחרי הקיזוז צריך להיות גדול מאפס')
    const [recs, P] = (await Promise.all([BOT, 'products'].map(read))).map(x => x || {})
    const beers = [...new Set(ids.map(id => recs[id] && P[recs[id].productId] && P[recs[id].productId].beer).filter(Boolean))]
    const income = lines.map(l => ({ description: l.desc, quantity: l.qty, price: l.price, currency: 'ILS', currencyRate: 1, vatType: 0 }))
    if (adv > 0) income.push({ description: 'קיזוז מקדמה לפי ' + (advDocs.length === 1 ? 'חשבונית מס ' : 'חשבוניות מס ') + advDocs.map(a => a.number).join(', '), quantity: 1, price: -adv, currency: 'ILS', currencyRate: 1, vatType: 0 })
    j = await morning('/documents', {
      type: 305, lang: 'he', currency: 'ILS', vatType: 0, date, ...(due ? { dueDate: due } : {}), rounding: false, signed: true,
      description: clean(b.description, 200) || ('ביקבוק ' + beers.join(', ')).slice(0, 200),
      remarks: clean(b.remarks, 300) || (adv > 0 ? 'בניכוי מקדמה ששולמה לפי ' + advDocs.map(a => 'חשבונית מס ' + a.number).join(', ') + '.' : ''),
      client: { ...(c.morningId ? { id: c.morningId } : {}), name: c.name, ...(c.taxId ? { taxId: c.taxId } : {}), emails: b.send ? [c.email] : [] },
      income, payment: [],
      ...(advDocs.length ? { linkedDocumentIds: advDocs.map(a => a.id), linkType: 'link' } : {}),
    })
  } catch (e) { await back().catch(() => {}); throw e }
  const vr = (+(((await read('settings')) || {}).vatRate) || 18) / 100
  const inv = { docId: String(j.id || ''), number: String(j.number ?? ''), pdf: (j.url && (j.url.he || j.url.origin)) || '', at: Date.now(), by: sess.name, exVat: r2(sub - adv), adv, total: Number(j.amount) || r2((sub - adv) * (1 + vr)) }
  const orderIds = new Set()
  await mutate(BOT, d => { for (const id of ids) if (d[id]) { d[id].st = 'invoiced'; d[id].inv = inv; delete d[id].pAt; delete d[id].pBy; if (d[id].orderId) orderIds.add(d[id].orderId) } return d })
  if (orderIds.size && inv.number) await mutate('orders', d => { let ch = false; for (const id of orderIds) if (d[id] && !d[id].invoiceNo) { d[id].invoiceNo = inv.number; d[id].updatedAt = Date.now(); ch = true } return ch ? d : undefined })
  await store().delete('cache/morning').catch(() => {})
  return { number: inv.number, pdf: inv.pdf, total: inv.total }
}

/* ---------- money: what Morning does not hold ---------- */
const finOnly = fn => async (sess, b) => { if (!sess.finance) bad('אין לך הרשאה לכספים', 403); return fn(sess, b) }
async function addManual(sess, b) {
  const month = ymOK(b.month) ? b.month : bad('צריך חודש'), amount = num(b.amount, 0, 1e8); if (!(amount > 0)) bad('צריך סכום')
  await mutate('fin/manual', d => { d['m' + rid()] = { month, item: clean(b.item, 60) || 'אחר', amount, note: clean(b.note, 80), by: sess.name }; return d })
}
// The monthly loan repayment: a fixed running cost from its first month, for n payments (0: until stopped).
async function setLoan(sess, b) {
  if (b.off) { await mutate('fin/loan', d => ({ ...(Object.keys(d).length ? d : LOAN_DEFAULT), off: true, by: sess.name, at: Date.now() })); return }
  const amount = r2(num(b.amount, 0, 1e7)); if (!(amount > 0)) bad('צריך סכום לחודש')
  const from = ymOK(b.from) ? b.from : bad('צריך את החודש של התשלום הראשון')
  await mutate('fin/loan', () => ({ amount, from, n: Math.round(num(b.n, 0, 600)), principal: Math.round(num(b.principal, 0, 1e9)), note: clean(b.note, 80), by: sess.name, at: Date.now() }))
}
async function setLiters(sess, b) {
  const id = clean(b.id, 60); if (!/^[A-Za-z0-9_.:@+-]{1,60}$/.test(id)) bad('חשבונית לא תקינה')
  if (b.clear) { await mutate('fin/liters', d => { if (!d[id]) return undefined; delete d[id]; return d }); return }
  const liters = num(b.liters, 0, 1e6)
  await mutate('fin/liters', d => { d[id] = { liters: r2(liters), note: clean(b.note, 80), by: sess.name }; return d })
}
async function setRate(sess, b) {
  const from = ymOK(b.from) ? b.from : bad('צריך חודש'), rate = num(b.rate, 0, 100); if (!(rate > 0)) bad('צריך תעריף')
  await mutate('fin/rates', d => { d[from] = Math.round(rate * 10000) / 10000; return d })
}
async function saveSettings(sess, b) {
  if (b.morningId !== undefined || b.morningSecret !== undefined) {
    const id = clean(b.morningId, 200), sec = clean(b.morningSecret, 400)
    if (!id || !sec) bad('צריך גם מזהה וגם סוד של המפתח')
    await store().setJSON('sys/morning', { id, secret: sec, at: Date.now() })
    await store().delete('sys/token').catch(() => {})
    await store().delete('cache/morning').catch(() => {})
    await morningToken(true) // check the key now, so a wrong one is reported at once
    return { ok: true }
  }
  await mutate('settings', d => ({ ...d, listPrice: num(b.listPrice, 0, 1000) || 18, kegLiters: num(b.kegLiters, 1, 100) || 20, vatRate: num(b.vatRate, 0, 50) || 18 }))
}

/* ---------- the deposit law with Makor Yarok: cans and bottles per quarter, the ministry report, reminders ---------- */
const finGuard = sess => { if (!sess.finance) bad('אין לך הרשאה לכספים', 403) }
const qOk = q => /^\d{4}-Q[1-4]$/.test(String(q || '')), yOk = y => /^\d{4}$/.test(String(y || ''))
async function depositData(force) {
  const [orders, products, customers, dep, mcfg] = await Promise.all(['orders', 'products', 'customers', 'deposit', 'sys/morning'].map(read))
  let docs = null, morningError = '', morningAt = 0
  if (mcfg && mcfg.id && mcfg.secret) {
    try { const m = await morningCache(force); docs = m.income; morningAt = m.at } catch (e) { morningError = (e && e.message) || 'מורנינג לא ענה' }
  } else morningError = 'מורנינג עוד לא מחובר, אז נספרות רק ההזמנות באפליקציה'
  return { ...depositCount({ orders: orders || {}, products: products || {}, customers: customers || {}, docs, dep: dep || {}, today: todayIL() }), morningError, morningAt }
}
async function deposit(sess, url) { finGuard(sess); return depositData(url.searchParams.get('force') === '1') }
async function depositFile(sess, url) {
  finGuard(sess)
  const q = url.searchParams.get('q'), y = url.searchParams.get('y'), D = await depositData(false)
  let bytes, name
  if (qOk(q)) { const R = D.quarters.find(x => x.q === q); if (!R) bad('אין רבעון כזה', 404); bytes = quarterlyXlsx(R, D.cfg); name = `דוח פיקדון רבעוני ${q} - ${D.cfg.co.name.replace(/["']/g, '')}.xlsx` }
  else if (yOk(y)) { const Y = D.years.find(x => x.y === y); if (!Y) bad('אין שנה כזו', 404); bytes = annualXlsx(y, D.quarters.filter(R => R.q.startsWith(y)), D.cfg); name = `דוח פיקדון שנתי ${y} - ${D.cfg.co.name.replace(/["']/g, '')}.xlsx` }
  else bad('צריך רבעון או שנה')
  return new Response(bytes, { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="deposit.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`, 'cache-control': 'no-store' } })
}
async function depSent(sess, b) {
  finGuard(sess)
  const at = b.undo ? '' : (dOK(b.date) ? b.date : todayIL())
  if (at && at > todayIL()) bad('אי אפשר לסמן שליחה בתאריך עתידי')
  if (qOk(b.q)) await mutate('deposit', d => { d.q = d.q || {}; d.q[b.q] = { ...(d.q[b.q] || {}), sent: at, sentBy: at ? sess.name : '' }; return d })
  else if (yOk(b.y)) await mutate('deposit', d => { d.y = d.y || {}; d.y[b.y] = { ...(d.y[b.y] || {}), sent: at, sentBy: at ? sess.name : '' }; return d })
  else bad('צריך רבעון או שנה')
}
async function depExtra(sess, b) {
  finGuard(sess)
  if (!qOk(b.q)) bad('צריך רבעון')
  const mat = MATS[b.mat] ? b.mat : bad('צריך סוג חומר'), n = Math.round(num(b.n, -1e6, 1e6)); if (!n) bad('צריך כמות')
  const [from, to] = qRange(b.q)
  await mutate('deposit', d => { d.q = d.q || {}; const x = d.q[b.q] = d.q[b.q] || {}; (x.extra = x.extra || []).push({ id: 'x' + rid(), mat, big: !!b.big, n, note: clean(b.note, 80), by: sess.name, at: todayIL() }); return d })
  return { from, to }
}
async function depExtraDel(sess, b) {
  finGuard(sess)
  if (!qOk(b.q)) bad('צריך רבעון')
  const id = clean(b.id, 20)
  await mutate('deposit', d => { const x = ((d.q || {})[b.q]) || {}; const n = (x.extra || []).filter(e => e.id !== id); if (n.length === (x.extra || []).length) return undefined; x.extra = n; return d })
}
// A line that was read as cans or bottles by mistake: leave it out of the count (and back in).
async function depSkip(sess, b) {
  finGuard(sess)
  if (!qOk(b.q)) bad('צריך רבעון')
  const key = clean(b.key, 80); if (!/^(ord|inv):[A-Za-z0-9_.:@+-]{1,70}$/.test(key)) bad('שורה לא תקינה')
  await mutate('deposit', d => { d.q = d.q || {}; const x = d.q[b.q] = d.q[b.q] || {}; const s = new Set(x.skip || []); if (b.skip) s.add(key); else s.delete(key); x.skip = [...s].slice(-500); return d })
}
async function depCfg(sess, b) {
  const co = b.co && typeof b.co === 'object' ? b.co : {}
  const c = {
    start: dOK(b.start) ? b.start : '2026-10-01', price: num(b.price, 0, 10) || 0.257, fee: num(b.fee, 0, 1e5), feeUnder: Math.round(num(b.feeUnder, 0, 1e7)),
    deposit: num(b.deposit, 0, 10) || 0.3, crate: Math.round(num(b.crate, 2, 96)) || 24, dueDay: Math.round(num(b.dueDay, 1, 28)) || 5,
    annualDue: /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(String(b.annualDue || '')) ? b.annualDue : '01-10', email: clean(b.email, 120),
    co: Object.fromEntries(['name', 'hp', 'addr', 'contact', 'mail', 'phone', 'signer'].map(k => [k, clean(co[k], 120)])),
  }
  await mutate('deposit', d => ({ ...d, cfg: c }))
}

/* ---------- the report for the accountant: mailbox → Morning → accountant, with nothing left out ---------- */
// The mailbox is office.mezeg on Gmail, reached with an app password the owner pastes in the settings (kept on the server only).
// What was sent to the accountant is recorded in "acct": by the app itself, or marked by hand.
const ACCT = 'acct'
const emailOk = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || ''))
const dIL = s => (s ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4) : '')
const nis = new Intl.NumberFormat('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const acctCfgOf = a => { const c = (a && a.cfg) || {}; return { to: c.to || '', morning: c.morning || '', autoFrom: c.autoFrom || '', autoSend: c.autoSend !== false, autoFwd: c.autoFwd !== false } }
async function mailCfg() { const g = await read('sys/gmail'); return g && g.user && g.pass ? g : null }
const MAIL_TTL = 10 * 60e3
async function mailScan(g, cfg, force) {
  const c = await read('cache/mail')
  if (!force && c && c.user === g.user && c.morning === cfg.morning && Date.now() - c.at < MAIL_TTL) return c
  const known = (await read('cache/mailparts')) || {}
  const mails = await scanMail(g, { since: dAdd(START, -1), morning: cfg.morning, known })
  if (Object.keys(mails.parsed || {}).length) await store().setJSON('cache/mailparts', { ...known, ...mails.parsed })
  const out = { at: Date.now(), user: g.user, morning: cfg.morning, mails: [...mails] }
  await store().setJSON('cache/mail', out)
  return out
}
// Everything the report and the hourly check read: Morning (documents, expenses, drafts),
// the mailbox matched to Morning, and the pub's till closings.
async function gather(force) {
  const [acct, g, mcfg, auto] = await Promise.all([read(ACCT), mailCfg(), read('sys/morning'), read(AUTO)])
  if (!mcfg || !mcfg.id) bad('מורנינג עוד לא מחובר. מזינים מפתח API בהגדרות', 412)
  const A = acct || {}, cfg = acctCfgOf(A)
  let draftsError = '', mailErr = '', pub = null, pubError = ''
  await morningToken(false)
  const [m, drafts, mc] = await Promise.all([
    morningCache(force),
    morningAll('/expenses/drafts/search', {}).then(x => x.filter(d => d && d.active !== false && Number(d.status) !== 100).map(normDraft)).catch(e => { draftsError = (e && e.message) || 'הטיוטות לא נטענו'; return [] }),
    g ? mailScan(g, cfg, force).catch(e => { console.error('mail scan', e); mailErr = mailError(e); return null }) : Promise.resolve(null),
    (async () => { try { usePubStore(pubStore()); pub = await pubSales(START, todayIL()) } catch (e) { console.error('pub sales', e); pubError = 'מכירות הפאב לא נטענו מאפליקציית הפאב' } })(),
  ])
  let bank = null, bankError = '', bankOff = '', inc = null, rcpt = [], debts = null
  try { const ob = await obCache(force, m.biz); bank = bankOf(ob, m, drafts, A.bankSkip || {}); debts = debtsOf(m.expenses, bankOf(ob, m, [], {}).rows, (await read('fin/debts')) || {}, dayIL(ob.at), (await read('fin/autopay')) || {}); // supplier invoices against the money that left
    const [dec, st] = await Promise.all([read('fin/incdec'), read('settings')]); inc = incomeOf(ob, m, dec || {}, (st || {}).vatRate) } catch (e) { console.error('bank', e); if (e instanceof HttpError && e.status === 403) bankOff = e.message; else bankError = (e && e.message) || 'הבנק והכרטיס לא נטענו ממורנינג' }
  // a deposit that paid an open tax invoice: the receipt to issue
  if (inc && bank) rcpt = receiptsDue(inc.rows, bank.rows.filter(r => r.dir === 'in'), m.income, A.bankSkip || {}, rcptDone(A))
  let mails = []
  if (mc) {
    const items = [...drafts.map(d => ({ key: 'r:' + d.id, created: d.created, number: d.number, supplier: d.supplier, date: d.date })), ...m.expenses.map(e => ({ key: 'e:' + e.id, created: e.created, number: e.number, supplier: e.supplier, date: e.date }))]
    const all = mc.mails.map(x => ({ ...x, files: x.files || [] }))
    const { byMail } = matchMail(all, items, A.fwd || {})
    mails = all.filter(x => !x.toMorning).map(x => ({
      id: x.id, at: x.at, subject: x.subject, from: x.from, fromName: x.fromName, invoice: !!x.invoice, maybe: !!x.maybe,
      files: x.files.map(f => ({ name: f.name, size: f.size })), items: byMail[x.id] || [], forwardedAt: x.forwardedAt || [],
      skip: (A.skip || {})[x.id] || null, appFwd: (A.fwd || {})[x.id] || null,
    })).sort((a, b) => b.at - a.at)
  }
  return { A, cfg, g, m, drafts, draftsError, mc, mails, mailErr, pub, pubError, bank, bankError, bankOff, inc, rcpt, debts, auto: auto || {} }
}
const dealsOf = income => paidWithoutInvoice(income).map(x => ({ id: x.deal.id, number: x.deal.number, client: x.deal.client, date: x.deal.date, total: x.deal.total, receipts: x.receipts.map(r => ({ id: r.id, number: r.number, date: r.date, total: r.total })) }))
async function books(sess, url) {
  finGuard(sess)
  const D = await gather(url.searchParams.get('force') === '1'), au = D.auto
  return {
    at: D.m.at, today: todayIL(), start: START, cfg: D.cfg,
    gmail: { configured: !!D.g, user: D.g ? D.g.user : '', error: D.mailErr, at: D.mc ? D.mc.at : 0 },
    docs: D.m.income, expenses: D.m.expenses, drafts: D.drafts, draftsError: D.draftsError, mails: D.mails,
    sent: D.A.sent || {}, items: D.A.items || {}, deals: dealsOf(D.m.income), pub: D.pub, pubError: D.pubError,
    bank: D.bank, bankError: D.bankError, bankOff: D.bankOff, bankSince: au.bankSince || 0, receipts: D.rcpt || [], rcptDone: D.A.rcpt || {},
    auto: { on: !!au.since, since: au.since || 0, base: au.base || {}, run: au.run || null, push: au.push || null, log: (au.log || []).slice(-80).reverse() },
  }
}
// A Morning file (document PDF or expense file) as bytes. Morning answers with the file itself, or with a page when the link expired.
async function fetchFile(link) {
  let r
  try { r = await _fetch(link, { redirect: 'follow' }) } catch (e) { throw new Error('אין גישה לקובץ במורנינג') }
  if (!r.ok) throw new Error('הקובץ לא ירד ממורנינג (' + r.status + ')')
  const buf = Buffer.from(await r.arrayBuffer()), ct = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
  const type = buf.subarray(0, 4).toString('latin1') === '%PDF' ? 'application/pdf' : buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : buf[0] === 0xff && buf[1] === 0xd8 ? 'image/jpeg' : /^image\//.test(ct) ? ct : ''
  if (!type) throw new Error('מורנינג החזיר דף ולא קובץ')
  if (buf.length > 15e6) throw new Error('הקובץ גדול מדי למייל')
  return { buf, type, ext: { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[type] || type.split('/')[1] || 'pdf' }
}
const keyOk = k => /^[de]:[A-Za-z0-9_-]{6,60}$/.test(String(k || ''))
async function acctSend(sess, b) {
  finGuard(sess)
  const keys = [...new Set((Array.isArray(b.keys) ? b.keys : []).map(k => clean(k, 70)).filter(keyOk))].slice(0, 3)
  if (!keys.length) bad('אין מה לשלוח')
  return sendDocs(keys, sess.name)
}
// Each document as its own mail, with its file from Morning attached. by: who sent it (a user, or the hourly check).
async function sendDocs(keys, by) {
  const [acct, g] = await Promise.all([read(ACCT), mailCfg()])
  const cfg = acctCfgOf(acct)
  if (!g) bad('תיבת המייל עוד לא מחוברת. מחברים אותה בהגדרות', 412)
  if (!emailOk(cfg.to)) bad('עוד לא הוזנה כתובת המייל של רואה החשבון. מזינים אותה בהגדרות', 412)
  let m = await morningCache(false), fresh = false
  const find = k => (k[0] === 'd' ? m.income.find(d => 'd:' + d.id === k) : m.expenses.find(e => 'e:' + e.id === k))
  if (keys.some(k => !find(k))) { m = await morningCache(true); fresh = true }
  const mails = [], meta = []
  for (const k of keys) {
    let it = find(k); if (!it) { meta.push({ k, why: 'המסמך לא נמצא במורנינג' }); continue }
    const inc = k[0] === 'd'
    let file = null, why = ''
    for (let i = 0; i < 2 && !file; i++) {
      const link = inc ? it.pdf : it.file
      if (!link) { why = 'אין קובץ במורנינג'; break }
      try { file = await fetchFile(link) } catch (e) { why = e.message }
      if (!file && !fresh) { m = await morningCache(true); fresh = true; it = find(k) || it } else if (!file) break
    }
    if (!file) { meta.push({ k, why }); continue }
    const name = inc ? `${it.typeName} ${it.number}` : `הוצאה ${it.supplier}${it.number ? ' ' + it.number : ''}`
    const lines = inc
      ? [`מסמך הכנסה: ${it.typeName} ${it.number}`, `לקוח: ${it.client}`, `תאריך: ${dIL(it.date)}`, `סכום: ${nis.format(Math.abs(+it.total))} ₪ (מתוכו מע״מ ${nis.format(Math.abs(+it.vat))} ₪)`]
      : [`מסמך הוצאה מספק: ${it.supplier}`, it.number ? `מספר מסמך: ${it.number}` : '', `תאריך: ${dIL(it.date)} · תקופת דיווח: ${it.reportMonth || it.month}`, `סוג: ${it.category}`, `סכום: ${nis.format(Math.abs(+it.total))} ₪ (מתוכו מע״מ ${nis.format(Math.abs(+it.vat))} ₪)`]
    mails.push({ to: cfg.to, subject: `${name} · ${dIL(it.date)}`, text: lines.filter(Boolean).join('\n') + '\n\nנשלח מאפליקציית הניהול של שיטה ומזג (בלנד קראפט).', attachments: [{ filename: `${name}.${file.ext}`.replace(/[\\/:*?"<>|]/g, ' '), content: file.buf, contentType: file.type }] })
    meta.push({ k, i: mails.length - 1, subj: mails[mails.length - 1].subject })
  }
  const res = mails.length ? await sendMails(g, mails) : []
  const sent = [], failed = []
  for (const x of meta) { if (x.i == null) failed.push({ k: x.k, why: x.why }); else if (res[x.i] && res[x.i].ok) sent.push({ k: x.k, id: res[x.i].id, subj: x.subj }); else failed.push({ k: x.k, why: (res[x.i] && res[x.i].why) || 'לא נשלח' }) }
  if (sent.length) await mutate(ACCT, d => { d.sent = d.sent || {}; for (const s of sent) d.sent[s.k] = { at: Date.now(), by, how: 'app', to: cfg.to, msg: clean(s.id, 200), subj: clean(s.subj, 200) }; return d })
  return { sent: sent.map(s => s.k), failed }
}
async function acctMark(sess, b) {
  finGuard(sess)
  const k = clean(b.key, 70); if (!keyOk(k)) bad('מסמך לא תקין')
  await mutate(ACCT, d => { d.sent = d.sent || {}; if (b.undo) { if (!d.sent[k]) return undefined; delete d.sent[k] } else d.sent[k] = { at: Date.now(), by: sess.name, how: 'manual', note: clean(b.note, 80) }; return d })
}
const mailIdOk = id => /^[A-Za-z0-9_-]{1,40}$/.test(String(id || ''))
async function mailFwd(sess, b) {
  finGuard(sess)
  const id = clean(b.id, 40); if (!mailIdOk(id)) bad('מייל לא תקין')
  return fwdMail(id, sess.name, false, !!b.again)
}
// again: Ben asked to send once more a mail that was already forwarded.
async function fwdMail(id, by, auto, again) {
  const [acct, g, c] = await Promise.all([read(ACCT), mailCfg(), read('cache/mail')])
  const cfg = acctCfgOf(acct)
  if (!g) bad('תיבת המייל עוד לא מחוברת', 412)
  if (!emailOk(cfg.morning)) bad('עוד לא הוזנה כתובת ההוצאות של מורנינג. מזינים אותה בהגדרות', 412)
  const mm = c && (c.mails || []).find(x => x.id === id)
  if (!mm) bad('המייל לא נמצא. מרעננים את הדוח ומנסים שוב', 404)
  if (!(mm.files || []).length) bad('אין במייל הזה קבצים להעביר')
  let files
  try { files = await mailFiles(g, mm.uid, mm.files) } catch (e) { bad(mailError(e), 502) }
  if (!files.length) bad('הקבצים לא ירדו מהמייל')
  // The forward is recorded before the mail leaves, so two clicks or two runs of the check at once send it only once.
  const claim = Date.now() + '-' + Math.random().toString(36).slice(2, 8)
  let before = null
  const rec = await mutate(ACCT, d => {
    d.fwd = d.fwd || {}; before = d.fwd[id] || null
    if (before && (!again || Date.now() - before.at < 2 * 60e3)) return undefined
    d.fwd[id] = { at: Date.now(), by, claim, ...(auto ? { auto: true } : {}) }; return d
  })
  if (((rec.fwd || {})[id] || {}).claim !== claim) bad('המייל הזה כבר הועבר למורנינג', 409)
  const undo = () => mutate(ACCT, d => { if (((d.fwd || {})[id] || {}).claim !== claim) return undefined; if (before) d.fwd[id] = before; else delete d.fwd[id]; return d })
  const [r] = await sendMails(g, [{ to: cfg.morning, subject: 'Fwd: ' + (mm.subject || 'חשבונית'), text: `הועבר מאפליקציית הניהול.\nמאת: ${mm.fromName ? mm.fromName + ' ' : ''}<${mm.from}>\nהתקבל: ${new Date(mm.at).toLocaleString('he-IL', { timeZone: TZ })}`, attachments: files }])
  if (!r || !r.ok) { await undo(); bad((r && r.why) || 'לא נשלח', 502) }
  await mutate(ACCT, d => { d.fwd = d.fwd || {}; d.fwd[id] = { at: Date.now(), by, msg: clean(r.id, 200), ...(auto ? { auto: true } : {}) }; return d })
  return { files: files.length }
}
const SKIP_WHY = { not: 'לא חשבונית', dup: 'כפילות, או נמחק במכוון', manual: 'הוזן במורנינג ידנית', other: 'אחר' }
async function mailSkip(sess, b) {
  finGuard(sess)
  const id = clean(b.id, 40); if (!mailIdOk(id)) bad('מייל לא תקין')
  const why = SKIP_WHY[b.why] ? b.why : 'not'
  await mutate(ACCT, d => { d.skip = d.skip || {}; if (b.undo) { if (!d.skip[id]) return undefined; delete d.skip[id] } else d.skip[id] = { why, note: clean(b.note, 80), by: sess.name, at: Date.now() }; return d })
}
// A bank or card line that needs no document (a loan, money between the owners' accounts, a personal charge), or undo.
const BANK_WHY = { nodoc: 'לא צריך מסמך', personal: 'פרטי, לא של העסק', owner: 'הלוואת בעלים או העברה בין חשבונות', other: 'אחר' }
async function bankSkip(sess, b) {
  finGuard(sess)
  const id = clean(b.id, 80); if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) bad('תנועה לא תקינה')
  const why = BANK_WHY[b.why] ? BANK_WHY[b.why] : BANK_WHY.nodoc
  await mutate(ACCT, d => { d.bankSkip = d.bankSkip || {}; if (b.undo) { if (!d.bankSkip[id]) return undefined; delete d.bankSkip[id] } else d.bankSkip[id] = { why, note: clean(b.note, 80), by: sess.name, at: Date.now() }; return d })
}
// receipts the app issued, by deposit id; one still being issued counts for 3 minutes, then it may be tried again
const rcptDone = A => Object.fromEntries(Object.entries(A.rcpt || {}).filter(([, x]) => x && (!x.pending || Date.now() - x.at < 3 * 60e3)))
// Issue the receipt the app suggested for a deposit that paid an open tax invoice. The suggestion is computed again here
// from Morning and the bank, so what is issued is what the app saw; Ben may change only the date and the description.
async function issueReceipt(sess, b) {
  finGuard(sess)
  const id = clean(b.id, 80); if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) bad('תנועה לא תקינה')
  const date = clean(b.date, 10); if (!dOK(date) || date > todayIL()) bad('תאריך הקבלה לא תקין')
  const A0 = (await read(ACCT)) || {}, was = (A0.rcpt || {})[id]
  if (was && !was.pending) bad('על התשלום הזה כבר הופקה קבלה מהאפליקציה (' + was.number + ')', 409)
  const m = await morningCache(true), ob = await obCache(false, m.biz), st = (await read('settings')) || {}
  const inc = incomeOf(ob, m, (await read('fin/incdec')) || {}, st.vatRate), bank = bankOf(ob, m, [], A0.bankSkip || {})
  const s = receiptsDue(inc.rows, bank.rows.filter(r => r.dir === 'in'), m.income, A0.bankSkip || {}, rcptDone(A0)).find(x => x.id === id)
  if (!s) bad('ההצעה כבר לא בתוקף: אולי כבר הופקה קבלה, או שהחשבונית נסגרה. מרעננים את הדוח', 409)
  const cust = Object.values((await read('customers')) || {}).find(c => c.morningId && c.morningId === s.clientId)
  const emails = cust && emailOk(cust.email) ? [cust.email] : []
  if (b.send && !emails.length) bad('ללקוח אין כתובת מייל באפליקציה. מבטלים את השליחה, או מוסיפים לו מייל')
  // taken first, so two clicks cannot issue two receipts
  let mine = false
  await mutate(ACCT, d => { d.rcpt = d.rcpt || {}; if (rcptDone(d)[id]) return undefined; d.rcpt[id] = { pending: true, at: Date.now(), by: sess.name }; mine = true; return d })
  if (!mine) bad('הקבלה כבר בהפקה', 409)
  let j
  try { j = await morning('/documents', receiptBody(s, { date, description: clean(b.description, 200), send: !!b.send, emails })) }
  catch (e) { await mutate(ACCT, d => { if (d.rcpt && d.rcpt[id] && d.rcpt[id].pending) { delete d.rcpt[id]; return d } return undefined }); throw e }
  const rec = { docId: String(j.id || ''), number: String(j.number ?? ''), at: Date.now(), by: sess.name, amount: s.amount, invoices: s.invoices.map(x => x.number) }
  await mutate(ACCT, d => { d.rcpt = d.rcpt || {}; d.rcpt[id] = rec; return d })
  await Promise.all(['cache/morning', 'cache/bank'].map(k => store().delete(k).catch(() => {})))
  return { number: rec.number, pdf: (j.url && (j.url.he || j.url.origin)) || '' }
}
// Ben's answer on a deposit: income or not (and he can change an automatic call the same way).
async function incDecide(sess, b) {
  finGuard(sess)
  const id = clean(b.id, 80); if (!/^[A-Za-z0-9_-]{6,80}$/.test(id)) bad('תנועה לא תקינה')
  await mutate('fin/incdec', d => { if (b.undo) { if (!d[id]) return undefined; delete d[id] } else d[id] = { inc: !!b.inc, note: clean(b.note, 80), by: sess.name, at: Date.now() }; return d })
  await store().delete('cache/bank').catch(() => {})
}
// Ben's answer on a supplier invoice: paid, or still owed. Kept in the app; Morning's own mark does not change.
async function debtDecide(sess, b) {
  finGuard(sess)
  const id = clean(b.id, 60); if (!/^[A-Za-z0-9_-]{6,60}$/.test(id)) bad('הוצאה לא תקינה')
  if (!b.undo && !['owe', 'paid'].includes(b.st)) bad('בחירה לא תקינה')
  await mutate('fin/debts', d => { if (b.undo) { if (!d[id]) return undefined; delete d[id] } else d[id] = { st: b.st, by: sess.name, at: Date.now() }; return d })
}
// A supplier paid by standing order: none of its invoices, now or later, is listed as a debt. b.id: one of its expenses; or b.key to undo.
async function autopaySet(sess, b) {
  finGuard(sess)
  if (b.undo) { const key = clean(b.key, 60); await mutate('fin/autopay', d => { if (!Object.hasOwn(d, key)) return undefined; delete d[key]; return d }); return }
  const id = clean(b.id, 60), e = (await morningCache(false)).expenses.find(x => x.id === id)
  if (!e) bad('ההוצאה לא נמצאה במורנינג', 404)
  if (!e.supplier || e.supplier === 'כללי') bad('להוצאה הזו אין ספק במורנינג, ולכן אי אפשר לסמן הוראת קבע')
  await mutate('fin/autopay', d => { if (isAuto(e, d)) return undefined; d['a' + rid()] = { id: e.supplierId, name: e.supplier, by: sess.name, at: Date.now() }; return d })
}
// The bank and card transactions, sent by a scheduled Claude task that reads them through Morning's own connector,
// while Morning's gateway refuses the API key. Signed with BANK_FEED_KEY (a Netlify environment variable). Rows are
// Morning open banking transactions as they come; a new send replaces the rows of the dates it covers.
export async function bankFeed(req) {
  const key = String(process.env.BANK_FEED_KEY || ''), got = String(req.headers.get('x-feed-key') || '')
  if (key.length < 24 || got.length !== key.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(key))) bad('אין הרשאה', 401)
  const t = await req.text(); if (t.length > 3e6) bad('הבקשה גדולה מדי', 413)
  let b; try { b = JSON.parse(t) } catch (e) { bad('JSON לא תקין') }
  const rows = (Array.isArray(b.tx) ? b.tx : []).filter(r => r && r.id && Number.isFinite(Number(r.amount)) && /^\d{4}-\d{2}-\d{2}/.test(String(r.valueDate || r.date || '')))
  const from = String(b.from || ''), to = String(b.to || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) bad('חסרים from ו־to')
  const keep = ['id', 'source', 'amount', 'resourceId', 'creditorName', 'debtorName', 'name', 'description', 'valueDate', 'transactionDate', 'bookingDate', 'date', 'bookingStatus', 'type']
  const slim = r => Object.fromEntries(keep.filter(k => r[k] != null).map(k => [k, typeof r[k] === 'string' ? r[k].slice(0, 200) : r[k]]))
  let n = 0
  await mutate('bank/feed', d => {
    const vd = r => String(r.valueDate || r.date || '').slice(0, 10)
    const old = (d.tx || []).filter(r => vd(r) < from || vd(r) > to)
    const tx = [...old, ...rows.map(slim)]; n = rows.length
    return { at: Date.now(), from: d.from && d.from < from ? d.from : from, tx }
  })
  await store().delete('cache/bank').catch(() => {})
  return { ok: true, rows: n }
}
// Things known to be missing that no system can see, such as a supplier invoice that never arrived.
async function acctItem(sess, b) {
  finGuard(sess)
  if (b.id) { const id = clean(b.id, 20); await mutate(ACCT, d => { if (!(d.items || {})[id]) return undefined; delete d.items[id]; return d }); return }
  const text = clean(b.text, 200); if (!text) bad('מה חסר?')
  await mutate(ACCT, d => { d.items = d.items || {}; d.items['i' + rid()] = { text, amount: num(b.amount, 0, 1e8), at: todayIL(), by: sess.name }; return d })
}
async function acctCfg(sess, b) {
  const to = clean(b.to, 120), morning = clean(b.morning, 120), autoFrom = clean(b.autoFrom, 10)
  if (to && !emailOk(to)) bad('כתובת המייל של רואה החשבון לא תקינה')
  if (morning && !emailOk(morning)) bad('כתובת ההוצאות של מורנינג לא תקינה')
  if (autoFrom && !dOK(autoFrom)) bad('תאריך לא תקין')
  await mutate(ACCT, d => { const was = acctCfgOf(d); return { ...d, cfg: { to, morning, autoFrom, autoSend: b.autoSend === undefined ? was.autoSend : !!b.autoSend, autoFwd: b.autoFwd === undefined ? was.autoFwd : !!b.autoFwd } } })
  await store().delete('cache/mail').catch(() => {})
}
async function saveGmail(sess, b) {
  if (b.clear) { await store().delete('sys/gmail').catch(() => {}); await store().delete('cache/mail').catch(() => {}); return { ok: true } }
  const user = clean(b.user, 120).toLowerCase(), pass = String(b.pass || '').replace(/\s+/g, '')
  if (!emailOk(user)) bad('צריך כתובת Gmail מלאה')
  if (pass.length < 12 || pass.length > 40) bad('סיסמת האפליקציה של Google היא 16 אותיות')
  try { await testMail({ user, pass }) } catch (e) { bad(mailError(e), 400) }
  await store().setJSON('sys/gmail', { user, pass, at: Date.now() })
  await store().delete('cache/mail').catch(() => {})
  return { ok: true, user }
}

/* ---------- the hourly check: nothing waits for Ben to open the report ---------- */
// books-check.mjs runs this every hour. It reads Morning, the mailbox and the till as the report does, and then:
// sends to the accountant each document that appeared after the check first ran (older ones stay with Ben, as he asked
// on 9.12.2026), confirms that each mail the app sent is in Sent and did not bounce, forwards to Morning an invoice mail
// that did not reach it, and pushes a notification to Ben's phone for every new thing. Nights are quiet: what comes up
// between 23:00 and 07:00 is pushed in the morning. Its log shows in the report.
const AUTO = 'acct/auto'
const BY_AUTO = 'בדיקה אוטומטית'
const WAIT_SEND = 20 * 60e3     // a new document goes 20 minutes after Morning made it, in case it is fixed or deleted
const WAIT_FWD = 90 * 60e3      // an invoice mail gets 90 minutes to reach Morning through the Gmail filter
const VER_MISSING = 2 * 3600e3  // a sent mail with no copy in Sent after 2 hours is a problem
const VER_DAYS = 3              // bounces are watched for 3 days
const hourIL = ms => +new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms))
const dayIL = ms => fmt.format(new Date(ms))
const nis0 = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 0 })
const ilsT = v => nis0.format(Math.abs(+v || 0)) + ' ₪'
const docT = d => `${d.typeName} ${d.number}, ${d.client}, ${ilsT(d.total)}`
const expT = e => `${e.supplier || 'בלי ספק'}${e.number ? ' ' + e.number : ''}, ${ilsT(e.total)}`
const mailT = x => `${x.fromName || x.from}: "${String(x.subject || '').slice(0, 60)}"`
const PUSH_T = { start: 'הבדיקה האוטומטית פועלת', new: 'הוצאה חדשה מחכה לאישור במורנינג', sent: 'נשלח לרו״ח ואומת', fail: 'בעיה בדרך לרו״ח', fwd: 'הועבר אוטומטית למורנינג', mail: 'מייל שצריך לבדוק', deal: 'חסרה חשבונית מס', till: 'סגירת קופה חסרה', bank: 'חיוב בלי מסמך במורנינג', bankin: 'כסף נכנס בלי קבלה במורנינג', receipt: 'לקוח שילם חשבונית פתוחה: להפיק קבלה', incask: 'כסף נכנס ולא זוהה: הכנסה?', debt: 'חשבונית רשומה כשולמה, ולא נמצא תשלום', err: 'תקלה בבדיקה האוטומטית', day: 'סיכום יום, דוח לרו״ח' }
const quiet = h => h >= 23 || h < 7
// What is still open, in words, for the evening summary (the report counts the same things).
function openOf(D, au, now) {
  const { A, m, drafts, mails, pub } = D, base = au.base || {}, sent = A.sent || {}, o = []
  const n = (k, one, many) => { if (k) o.push(k === 1 ? one : k + ' ' + many) }
  n(drafts.length, 'טיוטה אחת לאישור במורנינג', 'טיוטות לאישור במורנינג')
  n(mails.filter(x => x.invoice && !x.items.length && !x.skip && !(x.appFwd && now - x.appFwd.at < 2 * 3600e3)).length, 'מייל עם חשבונית שלא הגיע למורנינג', 'מיילים עם חשבונית שלא הגיעו למורנינג')
  n(dealsOf(m.income).length, 'חשבונית מס אחת שלא הופקה', 'חשבוניות מס שלא הופקו')
  n(Object.values(sent).filter(s => s && s.ver && s.ver.st !== 'ok').length, 'מייל אחד לרו״ח שלא נמסר', 'מיילים לרו״ח שלא נמסרו')
  n(m.expenses.filter(e => !e.file && !sent['e:' + e.id] && !base['e:' + e.id]).length, 'הוצאה אחת בלי קובץ', 'הוצאות בלי קובץ')
  n(((pub && pub.missing) || []).length, 'יום אחד בלי סגירת קופה', 'ימים בלי סגירת קופה')
  n(Object.keys(A.items || {}).length, 'דבר אחד שנרשם כחסר', 'דברים שנרשמו כחסרים')
  if (D.inc) n(D.inc.rows.filter(r => r.st === 'ask').length, 'הפקדה אחת לאישור כהכנסה', 'הפקדות לאישור כהכנסה')
  n((D.rcpt || []).length, 'קבלה אחת להפיק על חשבונית ששולמה', 'קבלות להפיק על חשבוניות ששולמו')
  n((D.debts || []).filter(x => x.st === 'ask').length, 'חשבונית ספק אחת שרשומה כשולמה בלי תשלום', 'חשבוניות ספק שרשומות כשולמו בלי תשלום')
  if (D.bank) { const b = D.bank.rows.filter(r => r.st === 'open'); n(b.filter(r => r.dir === 'out').length, 'חיוב אחד בלי מסמך', 'חיובים בלי מסמך'); n(b.filter(r => r.dir === 'in').length, 'כסף שנכנס בלי קבלה', 'הפקדות בלי קבלה') }
  return o
}
export async function check({ now = Date.now(), push = notify } = {}) {
  _req = null; usePubStore(pubStore()) // a scheduled run gets its own Blobs token each time
  const t0 = Date.now(), left = () => 22000 - (Date.now() - t0), today = dayIL(now)
  const au = (await read(AUTO)) || {}, seen = au.seen || {}, ev = [], out = { sent: 0, fwd: 0, ver: 0 }, errTxt = []
  const first = !au.since
  // one event per key, ever. On the first run, what is already there is only marked, not pushed.
  const add = (kind, text, key) => {
    if (key) { if (seen[key]) return false; seen[key] = now }
    if (!first || kind === 'start' || kind === 'err') ev.push({ at: now, kind, text: String(text).slice(0, 240), p: 0 })
    return true
  }
  // a connection that failed twice in a row is pushed (once a day); a single miss is usually Gmail or Morning being slow
  const errs = {}, flaky = (cat, text) => { errs[cat] = 1; errTxt.push(text); if ((au.errs || {})[cat]) add('err', text, 'err:' + cat + ':' + today) }
  let D = null
  try { D = await gather(true) } catch (e) { console.error('check gather', e); flaky('morning', e instanceof HttpError ? e.message : 'מורנינג לא ענה (' + String((e && e.message) || e).slice(0, 100) + ')') }
  if (D) {
    const { A, cfg, m, drafts, mails, pub, g } = D
    if (first) {
      au.since = now; au.base = {}
      for (const d of m.income) au.base['d:' + d.id] = 1
      for (const e of m.expenses) au.base['e:' + e.id] = 1
      add('start', 'מעכשיו, כל שעה: כל מסמך חדש במורנינג נשלח לרו״ח ונבדק שהמייל יצא ולא חזר, חשבונית שהגיעה במייל ולא הגיעה למורנינג מועברת אליו, וכל דבר חדש מגיע כהתראה. מסמכים שכבר היו לפני היום לא נשלחים לבד.')
    }
    const base = au.base || {}, sentRec = A.sent || {}, fwdRec = A.fwd || {}, tries = au.tries || {}
    const byKey = {}; for (const d of m.income) byKey['d:' + d.id] = docT(d); for (const e of m.expenses) byKey['e:' + e.id] = 'הוצאה ' + expT(e)
    const nameK = k => byKey[k] || k
    if (D.mailErr) flaky('mail', 'תיבת המייל לא נבדקה: ' + D.mailErr)
    if (D.draftsError) flaky('drafts', 'הטיוטות במורנינג לא נטענו: ' + D.draftsError)
    if (D.pubError) flaky('pub', D.pubError)

    // new in Morning and in the pub: what only Ben can close
    for (const d of drafts) add('new', expT(d) + (d.empty ? ' (מורנינג לא זיהה את הפרטים)' : d.defaults ? ' (לבדוק ספק וסיווג)' : ''), 'r:' + d.id)
    for (const x of dealsOf(m.income)) add('deal', `${x.client} שילם על חשבון עסקה ${x.number} (${ilsT(x.total)}), ועוד לא הופקה חשבונית מס`, 'deal:' + x.id)
    // every charge and every deposit from the day this check began must have a document in Morning
    if (D.bank) {
      if (!au.bankSince) { au.bankSince = now; add('start', 'מעכשיו כל חיוב בכרטיס או בבנק, וכל כסף שנכנס לבנק, צריך מסמך במורנינג. מה שאין לו מסמך מגיע כהתראה.') }
      const from = dayIL(au.bankSince - 3 * 864e5) // the card reports a charge a day or two after it is made
      const rc = new Set((D.rcpt || []).map(x => x.id))
      for (const x of D.rcpt || []) if (x.date >= from) add('receipt', `${x.client} העביר ${ilsT(x.amount)} ב־${dIL(x.date)} על ${x.description.replace('תשלום על ', '')}${x.withheld ? ` (ועוד ${ilsT(x.withheld)} ניכוי במקור)` : ''}. מומלץ להפיק קבלה: הטיוטה מוכנה באפליקציה${seen['rcpt:' + x.id] ? ' (תזכורת יומית עד שהקבלה מופקת)' : ''}`, 'rcpt:' + x.id + (seen['rcpt:' + x.id] ? ':' + today : '')) // again every day until the receipt is issued (Ben, 17.12.2026)
      for (const r of D.bank.rows) if (r.st === 'open' && r.date >= from && !rc.has(r.id)) add(r.dir === 'in' ? 'bankin' : 'bank', `${r.name} ${ilsT(r.amount)}, ${dIL(r.date)} (${r.src === 'bank' ? 'בנק' : 'כרטיס'})`, 'bank:' + r.id)
    } else if (D.bankError) flaky('bank', 'הבנק והכרטיס לא נבדקו: ' + D.bankError)
    // a supplier invoice marked as paid with no payment that fits. The first time, all of them come as one notice
    if (D.debts) {
      const ask = D.debts.filter(x => x.st === 'ask'), one = x => `${expT(x)}, מ־${dIL(x.date)}`
      if (!au.debtSince) {
        au.debtSince = now
        for (const x of ask) seen['debt:' + x.id] = now
        if (ask.length) add('debt', `${ask.length === 1 ? one(ask[0]) : `${ask.length} חשבוניות ספקים, ${ilsT(ask.reduce((s, x) => s + x.total, 0))}`}. לסמן באפליקציה, ב"אני חייב", אם שולם או לא`)
      } else for (const x of ask) add('debt', one(x) + '. לסמן באפליקציה, ב"אני חייב", אם שולם או לא', 'debt:' + x.id)
    }
    // a deposit that matches none of our invoices: Ben says whether it is income
    if (D.inc) {
      if (!au.incSince) au.incSince = now
      const from = dayIL(au.incSince - 3 * 864e5)
      for (const r of D.inc.rows) if (r.st === 'ask' && r.date >= from) add('incask', `${r.name} ${ilsT(r.amount)}, ${dIL(r.date)}: לא נמצאה חשבונית. לאשר באפליקציה אם זו הכנסה`, 'inc:' + r.id)
    }
    for (const ds of (pub && pub.missing) || []) add('till', 'הקופה של ' + dIL(ds) + ' לא נסגרה באפליקציית הפאב', 'till:' + ds)

    // new documents to the accountant: income documents Morning does not send itself, and every new expense
    const cover = d => !!cfg.autoFrom && dayIL(d.created || now) >= cfg.autoFrom
    const cands = [...m.income.filter(d => ACCT_DOC.has(+d.type) && !cover(d)).map(d => ['d:' + d.id, d]), ...m.expenses.map(e => ['e:' + e.id, e])].filter(([k]) => !base[k] && !sentRec[k])
    for (const [k, d] of cands) if (k[0] === 'e' && !d.file) add('fail', 'הוצאה בלי קובץ במורנינג, אי אפשר לשלוח אותה: ' + expT(d), 'nofile:' + k)
    const ready = cands.filter(([k, d]) => (k[0] === 'd' || d.file) && now - (d.created || now) >= WAIT_SEND && (tries[k] || 0) < 3)
    if (ready.length && cfg.autoSend) {
      if (!g) add('err', 'יש מסמכים חדשים לרו״ח, אבל תיבת המייל לא מחוברת', 'err:nomail:' + today)
      else if (!emailOk(cfg.to)) add('err', 'יש מסמכים חדשים לרו״ח, אבל חסרה כתובת המייל שלו בהגדרות', 'err:noto:' + today)
      else for (let i = 0; i < ready.length && i < 6 && left() > 9000; i += 3) {
        const keys = ready.slice(i, i + 3).map(x => x[0])
        let r
        try { r = await sendDocs(keys, BY_AUTO) } catch (e) { console.error('auto send', e); r = { sent: [], failed: keys.map(k => ({ k, why: (e && e.message) || 'תקלה' })) } }
        out.sent += r.sent.length
        for (const f of r.failed) { tries[f.k] = (tries[f.k] || 0) + 1; if (tries[f.k] >= 3) add('fail', `לא נשלח לרו״ח אחרי 3 ניסיונות: ${nameK(f.k)} (${f.why})`, 'sendfail:' + f.k) }
      }
    }

    // every mail the app sent in the last days: a copy in Sent, and no bounce
    if (g && left() > 5000) {
      const fresh = ((await read(ACCT)) || {}).sent || {}
      const todo = Object.entries(fresh).filter(([, s]) => s && s.how === 'app' && s.msg && now - s.at < VER_DAYS * 864e5 && (!s.ver || s.ver.st === 'ok'))
      if (todo.length) {
        let rep = null
        try { rep = await sentReport(g, { since: dayIL(Math.min(...todo.map(([, s]) => s.at)) - 864e5) }) } catch (e) { console.error('sent report', e); flaky('ver', 'האימות מול Gmail לא הצליח: ' + mailError(e)) }
        if (rep) {
          const byId = new Map(rep.sent.map(x => [x.id, x])), upd = {}
          for (const [k, s] of todo) {
            // by Message-ID; if Gmail gave the mail its own, by recipient, subject and time
            const x = byId.get(msgKey(s.msg)) || rep.sent.find(y => y.to.includes(String(s.to || '').toLowerCase()) && (!s.subj || y.subject === s.subj) && Math.abs(y.at - s.at) < 15 * 60e3)
            const st = s.ver && s.ver.st
            if (x && rep.bounced.has(x.id)) { upd[k] = { st: 'bounce', at: now }; add('fail', 'המייל לרו״ח חזר ולא נמסר: ' + nameK(k), 'bounce:' + k + ':' + s.at) }
            else if (x && st !== 'ok') { upd[k] = { st: 'ok', at: now }; add('sent', nameK(k)) }
            else if (!x && !st && now - s.at > VER_MISSING) { upd[k] = { st: 'missing', at: now }; add('fail', 'המייל לרו״ח לא נמצא בדואר היוצא: ' + nameK(k), 'missing:' + k + ':' + s.at) }
          }
          out.ver = Object.keys(upd).length
          if (out.ver) await mutate(ACCT, d => { for (const [k, v] of Object.entries(upd)) if (d.sent && d.sent[k] && d.sent[k].msg === fresh[k].msg) d.sent[k].ver = v; return d })
        }
      }
    }

    // invoice mails since the check began that did not reach Morning
    for (const x of mails.filter(x => x.at >= au.since && x.invoice && !x.items.length && !x.skip && now - x.at >= WAIT_FWD)) {
      const hand = Math.max(0, ...(x.forwardedAt || []))
      if (fwdRec[x.id] || hand) { if (now - Math.max(hand, fwdRec[x.id] ? fwdRec[x.id].at : 0) > 2 * 3600e3) add('mail', 'הועבר למורנינג ועדיין אין שם טיוטה: ' + mailT(x), 'fwdnone:' + x.id); continue }
      if (!(cfg.autoFwd && g && emailOk(cfg.morning) && x.files.length) || (tries['f:' + x.id] || 0) >= 3) { add('mail', (x.files.length ? 'חשבונית במייל לא הגיעה למורנינג: ' : 'מייל שנראה כמו חשבונית, בלי קובץ שאפשר להעביר: ') + mailT(x), 'mmiss:' + x.id); continue }
      if (out.fwd >= 2 || left() < 7000) continue
      try { const r = await fwdMail(x.id, BY_AUTO, true); out.fwd++; add('fwd', `${mailT(x)} (${r.files === 1 ? 'קובץ אחד' : r.files + ' קבצים'})`, 'fwd:' + x.id) }
      catch (e) { if (e instanceof HttpError && e.status === 409) continue; tries['f:' + x.id] = (tries['f:' + x.id] || 0) + 1; if (tries['f:' + x.id] >= 3) add('fail', 'לא הצלחתי להעביר למורנינג: ' + mailT(x) + ' (' + ((e && e.message) || 'תקלה') + ')', 'fwdfail:' + x.id) }
    }
    // a mail that only mentions an invoice in its text: Ben decides, nothing is forwarded
    for (const x of mails.filter(x => x.at >= au.since && x.maybe && !x.items.length && !x.skip && !x.appFwd && !x.forwardedAt.length && now - x.at >= WAIT_FWD)) add('mail', 'לא ברור אם יש כאן חשבונית, ולכן לא הועבר למורנינג: ' + mailT(x), 'mmaybe:' + x.id)
    au.tries = tries

    // the evening summary, every day from 20:00
    if (!first && hourIL(now) >= 20 && au.day !== today) {
      au.day = today
      const todays = [...(au.log || []), ...ev].filter(e => dayIL(e.at) === today), cnt = k => todays.filter(e => e.kind === k).length
      const many = (k, one, n) => (k === 1 ? one : k + ' ' + n)
      const did = [cnt('sent') ? many(cnt('sent'), 'מסמך אחד נשלח לרו״ח ואומת', 'מסמכים נשלחו לרו״ח ואומתו') : 'לא נשלחו מסמכים לרו״ח', cnt('new') ? many(cnt('new'), 'הוצאה חדשה נכנסה למורנינג', 'הוצאות חדשות נכנסו למורנינג') : '', cnt('fwd') ? many(cnt('fwd'), 'מייל אחד הועבר למורנינג', 'מיילים הועברו למורנינג') : ''].filter(Boolean)
      const open = openOf(D, au, now)
      add('day', 'היום: ' + did.join(', ') + '. ' + (open.length ? 'פתוח: ' + open.join(', ') + '.' : 'הכול סגור.'))
    }
  }
  au.errs = errs
  // push what is waiting, one notification per kind; at night it waits for the morning
  const log = [...(au.log || []), ...ev], wait = log.filter(e => !e.p)
  if (wait.length && !quiet(hourIL(now))) {
    const groups = {}; for (const e of wait) (groups[e.kind] = groups[e.kind] || []).push(e)
    let sent = 0, failed = 0
    for (const [kind, es] of Object.entries(groups)) {
      const title = (PUSH_T[kind] || 'דוח לרו״ח') + (es.length > 1 ? ' (' + es.length + ')' : '')
      try { const r = await push({ title, body: es.map(e => e.text).join(' · ').slice(0, 300), tag: 'books-' + kind + '-' + now, url: kind === 'debt' ? '/manage/#home' : '/manage/#books' }); sent += (r && r.sent) || 0; failed += (r && r.failed) || 0 }
      catch (e) { failed++; console.error('push', e) }
      for (const e of es) e.p = 1
    }
    au.push = { at: now, sent, failed }
  }
  au.log = log.slice(-300); au.seen = seen
  au.run = { at: now, ms: Date.now() - t0, ok: !!D, ...out, err: errTxt.join(' · ').slice(0, 300) }
  await store().setJSON(AUTO, au)
  return { ...out, events: ev.length, first, err: au.run.err }
}

const ROUTES = {
  sync: { owner: false, fn: syncMorning },
  customer: { fn: saveCustomer }, supplier: { fn: saveSupplier }, product: { fn: saveProduct },
  order: { fn: saveOrder }, orderdel: { fn: delOrder },
  delivery: { fn: saveDelivery }, custarea: { fn: custArea }, run: { fn: saveRun }, deliver: { fn: deliver }, keg: { fn: kegMove }, kegdel: { fn: delKegMove },
  stock: { fn: stockMove }, stockdel: { fn: delMove },
  bottle: { fn: saveBottle }, bottledel: { fn: delBottle }, bottleskip: { fn: skipBottle }, bottleinv: { fn: issueBottle },
  manual: { fn: finOnly(addManual) }, manualdel: { fn: finOnly(delFrom('fin/manual')) },
  liters: { fn: finOnly(setLiters) }, rate: { fn: finOnly(setRate) }, loan: { fn: finOnly(setLoan) },
  settings: { owner: true, fn: saveSettings },
  calendar: { owner: true, fn: saveCalendar }, site: { owner: true, fn: saveSite },
  depsent: { fn: depSent }, depextra: { fn: depExtra }, depextradel: { fn: depExtraDel }, depskip: { fn: depSkip }, depcfg: { owner: true, fn: depCfg },
  acctsend: { fn: acctSend }, acctmark: { fn: acctMark }, mailfwd: { fn: mailFwd }, mailskip: { fn: mailSkip }, acctitem: { fn: acctItem }, bankskip: { fn: bankSkip }, incdecide: { fn: incDecide }, debtdecide: { fn: debtDecide }, autopay: { fn: autopaySet }, receipt: { fn: issueReceipt },
  acctcfg: { owner: true, fn: acctCfg }, gmail: { owner: true, fn: saveGmail },
  user: { owner: true, fn: saveUser },
  password: { fn: myPassword },
}

export default async (req, context) => {
  _req = null
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/manage\/api\/?/, '').replace(/\/$/, '')
    const body = async () => { try { const t = await req.text(); if (t.length > 60000) bad('הבקשה גדולה מדי', 413); return t ? JSON.parse(t) : {} } catch (e) { if (e instanceof HttpError) throw e; return {} } }
    if (req.method === 'GET' && path === 'status') return json({ setup: !!(await read('users')) })
    if (req.method === 'POST' && path === 'login') return json(await login(await body()))
    if (req.method === 'POST' && path === 'setup') return json(await setup(await body()))
    if (req.method === 'POST' && path === 'bankfeed') return json(await bankFeed(req))
    const sess = await session(req)
    if (!sess) return json({ error: 'צריך להתחבר מחדש' }, 401)
    if (sess.role === 'brewer' && !(req.method === 'GET' ? ['state', 'calendar'] : ['bottle', 'bottledel', 'password']).includes(path)) return json({ error: 'המשתמש שלך מיועד להזנת ביקבוק בלבד' }, 403)
    if (req.method === 'GET' && path === 'state') return json(await state(sess))
    if (req.method === 'GET' && path === 'bottling') return json(await bottlingData(sess))
    if (req.method === 'GET' && path === 'finance') return json(await finance(sess, url))
    if (req.method === 'GET' && path === 'calendar') return json(await calendar(sess, url))
    if (req.method === 'GET' && path === 'site') return json(await siteStats(sess, url))
    if (req.method === 'GET' && path === 'deposit') return json(await deposit(sess, url))
    if (req.method === 'GET' && path === 'books') return json(await books(sess, url))
    if (req.method === 'GET' && path === 'depositfile') return await depositFile(sess, url)
    const r = ROUTES[path]
    if (req.method !== 'POST' || !r) return json({ error: 'לא נמצא' }, 404)
    if (r.owner && sess.role !== 'owner') return json({ error: 'רק הבעלים יכול לעשות את זה' }, 403)
    return json((await r.fn(sess, await body())) || { ok: true })
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status)
    console.error('manage api error', e)
    return json({ error: 'תקלה בשרת. נסו שוב בעוד רגע (' + String((e && e.message) || e).slice(0, 120) + ')' }, 500)
  }
}

export const config = { path: '/manage/api/*' }
