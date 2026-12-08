// The deposit law (חוק הפיקדון) with Makor Yarok: which sold containers are cans or bottles, how many per quarter,
// when each report is due, and the ministry's Excel report filled in. Pure functions, shared by the API and the reminder.
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate'
import { QUARTERLY, ANNUAL } from './deposit-templates.mjs'

export const MATS = { plastic: 'פלסטיק', glass: 'זכוכית', metal: 'מתכת' }
export const DEFAULT_CFG = {
  start: '2026-10-01', // the agreement starts with Q4 2026
  price: 0.257, fee: 300, feeUnder: 15000, deposit: 0.3, crate: 24,
  dueDay: 5, // quarterly report to Makor Yarok by the 5th of the month after the quarter
  annualDue: '01-10', // annual report with the CPA opinion, the day after the year (agreement 4.3)
  email: 'main@makor-yarok.com',
  co: { name: 'בלנד קראפט החזקות בע"מ', hp: '517374062', addr: 'בית קמה 256', contact: 'בן צוקרון', mail: 'office.mezeg@gmail.com', phone: '055-953-0424', signer: 'בן צוקרון' },
}
export const cfgOf = dep => {
  const c = { ...DEFAULT_CFG, ...((dep && dep.cfg) || {}) }
  c.co = { ...DEFAULT_CFG.co, ...((dep && dep.cfg && dep.cfg.co) || {}) }
  return c
}

/* ---------- dates ---------- */
const pad = n => String(n).padStart(2, '0')
export const qOf = d => d.slice(0, 4) + '-Q' + (Math.floor((+d.slice(5, 7) - 1) / 3) + 1)
export const qRange = q => { const y = +q.slice(0, 4), n = +q.slice(-1), m = (n - 1) * 3 + 1, last = new Date(Date.UTC(y, m + 2, 0)).getUTCDate(); return [`${y}-${pad(m)}-01`, `${y}-${pad(m + 2)}-${pad(last)}`] }
export const qNext = q => { const y = +q.slice(0, 4), n = +q.slice(-1); return n === 4 ? `${y + 1}-Q1` : `${y}-Q${n + 1}` }
export const qLabel = q => ['ינואר–מרץ', 'אפריל–יוני', 'יולי–ספטמבר', 'אוקטובר–דצמבר'][+q.slice(-1) - 1] + ' ' + q.slice(0, 4)
export const qDue = (q, cfg) => { const [, to] = qRange(q), y = +to.slice(0, 4), m = +to.slice(5, 7); return m === 12 ? `${y + 1}-01-${pad(cfg.dueDay)}` : `${y}-${pad(m + 1)}-${pad(cfg.dueDay)}` }
export const yDue = (y, cfg) => `${+y + 1}-${cfg.annualDue}`
const addD = (ds, n) => { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
// every quarter from the agreement's start to the one that holds today
export function quarters(cfg, today) { const out = []; for (let q = qOf(cfg.start); q <= qOf(today) && out.length < 80; q = qNext(q)) out.push(q); return out }

/* ---------- which lines are cans or bottles ---------- */
const SKIP = /פיקדון|פקדון|חבית|חביות|keg|כוס|כוסות|סדנ|סיור|שירותי בר|ברמן|הובל|משלוח/i
const CAN = /פחית|פחיות|\bcans?\b/i, BOTTLE = /בקבוק|בקבוקים|bottles?/i, CRATE = /ארגז|קרטון|מארז|שישיי?ה|\bcase\b|\bpack\b/i, PLASTIC = /פלסטיק|\bPET\b/i
const ML = /(\d{3,4})\s*(?:מ["״'׳]?\s?ל|ml)/i, LT = /(\d+(?:[.,]\d+)?)\s*(?:ליטר|ל["׳'](?!\S)|ltr|lt\b|l\b)/i
// returns { mat, big, per } or null. per = containers in one unit (a crate of 24 bottles is 24).
export function detect(text, cfg = DEFAULT_CFG) {
  const t = String(text || '')
  if (!t || SKIP.test(t)) return null
  const can = CAN.test(t), bottle = BOTTLE.test(t)
  if (!can && !bottle && !PLASTIC.test(t)) return null
  const mat = can ? 'metal' : PLASTIC.test(t) ? 'plastic' : 'glass'
  let size = 0
  const ml = t.match(ML), lt = t.match(LT)
  if (ml) size = +ml[1] / 1000; else if (lt) size = +lt[1].replace(',', '.')
  if (size > 5) return null // over 5 liters is not a deposit container
  let per = 1
  if (CRATE.test(t)) { const n = t.replace(ML, ' ').match(/(?:^|\D)(\d{1,3})(?:\D|$)/); per = n && +n[1] >= 2 && +n[1] <= 96 ? +n[1] : (/שישי/.test(t) ? 6 : cfg.crate) }
  return { mat, big: size >= 1.5, per }
}

/* ---------- counting a quarter ---------- */
const empty = () => ({ plastic: { s: 0, l: 0 }, glass: { s: 0, l: 0 }, metal: { s: 0, l: 0 } })
const liveDoc = d => [305, 320, 330].includes(+d.type) && ![3, 4].includes(+d.status)
// orders: the app's orders; products: the app's products; docs: Morning income documents (normalized, with .packs)
export function count({ orders = {}, products = {}, customers = {}, docs = null, dep = {}, today }) {
  const cfg = cfgOf(dep), qs = quarters(cfg, today), Q = {}
  for (const q of qs) Q[q] = { q, from: qRange(q)[0], to: qRange(q)[1], due: qDue(q, cfg), tot: empty(), n: 0, src: [], pending: [], extra: [] }
  const qd = (dep.q || {})
  const docByNo = new Map((docs || []).filter(d => liveDoc(d) && +d.type !== 330).map(d => [String(d.number), d]))
  const add = (q, s) => {
    const R = Q[q]; if (!R) return
    s.skipped = ((qd[q] || {}).skip || []).includes(s.key)
    R.src.push(s)
    if (!s.skipped) { R.tot[s.mat][s.big ? 'l' : 's'] += s.n; R.n += s.n }
  }
  const cname = id => (customers[id] && customers[id].name) || ''
  for (const [oid, o] of Object.entries(orders)) {
    if (o.status === 'cancelled') continue
    const lines = (o.lines || []).map((l, i) => {
      const p = l.productId && products[l.productId]
      const text = p ? p.beer + ' · ' + (p.pack || '') : l.desc
      const d = p ? detect(p.pack, cfg) : detect(l.desc, cfg)
      return d && l.qty > 0 ? { i, text, ...d, n: Math.round(l.qty * d.per) } : null
    }).filter(Boolean)
    if (!lines.length) continue
    // an order whose Morning invoice has the cans and bottles is counted from the invoice, on the invoice's date
    const inv = o.invoiceNo && docByNo.get(String(o.invoiceNo))
    if (inv && (inv.packs || []).length) continue
    if (o.status !== 'delivered') { const q = qOf(o.due || o.date || today); if (Q[q]) Q[q].pending.push({ no: o.no, id: oid, customer: cname(o.customerId), n: lines.reduce((a, l) => a + l.n, 0), due: o.due || '' }); continue }
    const date = o.deliveredAt || o.due || o.date
    if (!date || date < cfg.start) continue
    for (const l of lines) add(qOf(date), { key: `ord:${oid}:${l.i}`, kind: 'order', ref: 'הזמנה ' + o.no, id: oid, date, customer: cname(o.customerId), text: l.text, mat: l.mat, big: l.big, n: l.n })
  }
  for (const d of docs || []) {
    if (!liveDoc(d) || !(d.packs || []).length || !d.date || d.date < cfg.start) continue
    const sg = +d.type === 330 ? -1 : 1
    for (const p of d.packs) add(qOf(d.date), { key: `inv:${d.id}:${p.i}`, kind: 'invoice', ref: (d.typeName || 'חשבונית') + ' ' + d.number, id: d.id, date: d.date, customer: d.client, text: p.text, mat: p.mat, big: p.big, n: sg * Math.round(p.qty * p.per) })
  }
  for (const q of qs) {
    const R = Q[q], x = qd[q] || {}
    for (const e of x.extra || []) { R.extra.push(e); R.tot[e.mat][e.big ? 'l' : 's'] += +e.n || 0; R.n += +e.n || 0 }
    R.src.sort((a, b) => (a.date < b.date ? -1 : 1))
    R.sent = x.sent || ''
    R.state = R.sent ? 'sent' : today <= R.to ? 'open' : today > R.due ? 'late' : 'due'
    R.pay = payment(R.n, cfg)
  }
  const years = [...new Set(qs.map(q => q.slice(0, 4)))].map(y => {
    const yq = qs.filter(q => q.startsWith(y)), done = today > y + '-12-31', sent = ((dep.y || {})[y] || {}).sent || ''
    return { y, quarters: yq, n: yq.reduce((a, q) => a + Q[q].n, 0), due: yDue(y, cfg), sent, state: sent ? 'sent' : !done ? 'open' : today > yDue(y, cfg) ? 'late' : 'due' }
  })
  return { cfg, quarters: qs.map(q => Q[q]), years }
}
export function payment(n, cfg) {
  const base = Math.round(n * cfg.price * 100) / 100, fee = n < cfg.feeUnder ? cfg.fee : 0 // the handling fee under the threshold, also in a quarter with no sales
  return { base, fee, total: Math.round((base + fee) * 100) / 100, deposit: Math.round(n * cfg.deposit * 100) / 100 }
}

/* ---------- what is due, for the home screen and for the daily reminder ---------- */
export function dueItems(dep, today) {
  const cfg = cfgOf(dep), out = []
  for (const q of quarters(cfg, today)) {
    const [, to] = qRange(q), due = qDue(q, cfg), sent = ((dep.q || {})[q] || {}).sent
    if (sent || today <= to) continue
    out.push({ key: 'q:' + q, kind: 'quarter', ref: q, start: addD(to, 1), due, late: today > due, title: `דוח פיקדון רבעוני ${qLabel(q)}`, body: `לשלוח למקור ירוק עד ${heDate(due)}, עם התשלום. הדוח הממולא מחכה באפליקציית הניהול.` })
  }
  const y0 = +cfg.start.slice(0, 4)
  for (let y = y0; `${y}-12-31` < today; y++) {
    if (((dep.y || {})[y] || {}).sent) continue
    const due = yDue(y, cfg)
    out.push({ key: 'y:' + y, kind: 'year', ref: String(y), start: `${y + 1}-01-01`, due, late: today > due, title: `דוח פיקדון שנתי ${y}`, body: `לשלוח לרואה החשבון לחוות דעת, ואחר כך למקור ירוק עד ${heDate(due)}.` })
  }
  return out
}
// Push on the first day, two days before the deadline, on the deadline, and every day once it is late (at most 10 times).
export function remindToday(dep, today) {
  const sent = (dep.notified || {})
  return dueItems(dep, today).filter(it => {
    const log = sent[it.key] || []
    if (log.includes(today) || log.length >= 10) return false
    return today === it.start || today === addD(it.due, -2) || today >= it.due
  })
}
const heDate = d => `${+d.slice(8, 10)}.${+d.slice(5, 7)}.${d.slice(0, 4)}`

/* ---------- the ministry's Excel report, filled in ---------- */
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const colN = c => [...c].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
function setCell(xml, ref, value) {
  const [, col, row] = ref.match(/^([A-Z]+)(\d+)$/)
  const isNum = typeof value === 'number'
  const body = isNum ? `<v>${value}</v>` : `<is><t xml:space="preserve">${esc(value)}</t></is>`, t = isNum ? '' : ' t="inlineStr"'
  const cell = new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>[\\s\\S]*?</c>)`)
  const m = xml.match(cell)
  if (m) return xml.replace(cell, `<c r="${ref}"${m[1].replace(/\s+t="[^"]*"/, '')}${t}>${body}</c>`)
  const rowRe = new RegExp(`<row r="${row}"([^>]*?)(/>|>([\\s\\S]*?)</row>)`), rm = xml.match(rowRe)
  if (!rm) throw new Error('row ' + row + ' missing')
  const nc = `<c r="${ref}"${t}>${body}</c>`
  if (rm[2] === '/>') return xml.replace(rowRe, `<row r="${row}"${rm[1]}>${nc}</row>`)
  const inner = rm[3], cells = [...inner.matchAll(/<c r="([A-Z]+)\d+"/g)]
  const at = (cells.find(c => colN(c[1]) > colN(col)) || { index: inner.length }).index
  return xml.replace(rowRe, `<row r="${row}"${rm[1]}>${inner.slice(0, at)}${nc}${inner.slice(at)}</row>`)
}
function fill(b64, cells) {
  const files = unzipSync(Uint8Array.from(Buffer.from(b64, 'base64')))
  let xml = strFromU8(files['xl/worksheets/sheet1.xml'])
  for (const [ref, v] of Object.entries(cells)) if (v !== '' && v != null) xml = setCell(xml, ref, v)
  // drop the old results of the formulas, so no program shows a stale total
  xml = xml.replace(/(<c [^>]*>)(<f[^>]*?(?:\/>|>[\s\S]*?<\/f>))<v>[\s\S]*?<\/v>(<\/c>)/g, '$1$2$3').replace(/(<c [^>]*?) t="(?:str|e|n)"([^>]*><f)/g, '$1$2')
  files['xl/worksheets/sheet1.xml'] = strToU8(xml)
  // the totals and percentages are formulas: have Excel work them out again on open
  files['xl/workbook.xml'] = strToU8(strFromU8(files['xl/workbook.xml']).replace(/<calcPr([^>]*?)\/>/, (m, a) => `<calcPr${a.replace(/\s*fullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"/>`))
  return zipSync(files, { level: 6 })
}
const num = v => (v ? v : '')
export function quarterlyXlsx(R, cfg) {
  const c = cfg.co, T = R.tot
  return fill(QUARTERLY, {
    C6: c.name, J6: c.hp, C8: c.addr, J8: c.contact, C10: R.q, J10: c.mail, C12: c.signer, J12: c.phone, C92: c.signer,
    C18: num(T.plastic.s), D18: num(T.plastic.l), C19: num(T.glass.s), D19: num(T.glass.l), C20: num(T.metal.s), D20: num(T.metal.l),
  })
}
export function annualXlsx(y, Qs, cfg) {
  const c = cfg.co, cells = { B5: c.name, J5: c.hp, B7: c.addr, J7: c.contact, C9: +y, J9: c.mail, B11: c.signer, J11: c.phone }
  const row = { plastic: 19, glass: 20, metal: 21 }
  for (const R of Qs) {
    const n = +R.q.slice(-1)
    for (const m of Object.keys(row)) { cells['BCDE'[n - 1] + row[m]] = num(R.tot[m].s); cells['GHIJ'[n - 1] + row[m]] = num(R.tot[m].l) }
  }
  return fill(ANNUAL, cells)
}
