// Every charge on the business card or the bank account needs a document in Morning (Ben, 16.12.2026).
// Morning's open banking gives the charges; this matches each one to an expense or a draft in Morning.
// Pure logic here (no network), so it can be tested on real examples.

const DAY = 86400e3
const dayMs = s => Date.parse(String(s || '').slice(0, 10) + 'T00:00:00Z')
const gap = (a, b) => Math.abs(dayMs(a) - dayMs(b)) / DAY

// Words of a name, to match a card line like "שבירו גז תעשיתי ורפו" to the supplier "שבירו גז תעשיתי ורפואי בע"מ".
const STOP = new Set(['בעמ', 'החברה', 'הישראלית', 'ועוד', 'yellow', 'בית', 'הוראת', 'קבע', 'סניף', 'ltd', 'inc', 'com'])
export const words = s => new Set(String(s || '').toLowerCase().replace(/["'״׳”`]/g, '').split(/[^a-z0-9א-ת]+/).filter(w => w.length >= 3 && !STOP.has(w)))
// Card lines are cut at 20 letters, so a word also matches by its first 4 letters.
export function sameName(a, b) {
  const A = words(a), B = words(b)
  for (const x of A) for (const y of B) if (x === y || (x.length >= 4 && y.length >= 4 && x.slice(0, 4) === y.slice(0, 4))) return true
  return false
}

// Charges that never get a supplier document: what the bank or the state takes, salaries, and the card's monthly bill
// (its charges are checked one by one). Returns the reason, or ''.
export function noDoc(t) {
  const n = `${t.name || ''} ${t.desc || ''}`
  if (/אמריקן אקספרס|ישראכרט|כאל |לאומי קארד|מקס איט/.test(n) && t.src === 'bank') return 'תשלום חשבון הכרטיס (החיובים עצמם נבדקים אחד אחד)'
  if (/משכורת|(?<![א-ת])שכר(?![א-ת])(?!\s*(?:טרח|דירה|לימוד))/.test(n)) return 'שכר'
  if (/ביטוח לאומי|מס הכנסה|מע"מ|מעמ תשלום|רשות המסים/.test(n)) return 'מסים ותשלומי חובה'
  if (/ע\.מפעולות|עמלת|השלמה למינ|דמי ניהול חשבון/.test(n)) return 'עמלות בנק'
  if (/דמי כרטיס/.test(n)) return 'דמי כרטיס'
  const m = /תשלום (\d+) מתוך (\d+)/.exec(t.desc || '')
  if (m && m[1] !== '1') return 'תשלום נוסף של עסקה בתשלומים (העסקה נבדקת בתשלום הראשון)'
  return ''
}
const parts = t => { const m = /תשלום \d+ מתוך (\d+)/.exec(t.desc || ''); return m ? +m[1] : 1 }

// tx: Morning open banking charges, each { id, src: 'ccard'|'bank', date, name, desc, amount (positive) }.
// docs: Morning expenses and drafts, each { key, date, supplier, total }.
// Each charge is matched to one document: the same amount (to the agora when the name differs, to a shekel when it matches)
// within 10 days, or 45 days when the name matches. A purchase in N payments matches one document of N times the payment.
// One payment may cover 2 to 5 documents of one supplier.
// Returns { rows: [{ t, st: 'match'|'open'|'nodoc', docs, why }], spare: documents no charge matched }.
export function matchCharges(tx, docs) {
  const used = new Set(), rows = []
  const list = [...tx].sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.amount - b.amount)
  for (const t of list) {
    const why = noDoc(t)
    if (why) { rows.push({ t, st: 'nodoc', why, docs: [] }); continue }
    const n = parts(t)
    let best = null
    for (const d of docs) {
      if (used.has(d.key)) continue
      const nm = sameName(d.supplier, t.name), g = gap(d.date, t.date), tot = Math.abs(+d.total || 0)
      const amtOk = Math.abs(tot - t.amount) <= (nm ? 1 : 0.05) || (n > 1 && nm && Math.abs(tot - t.amount * n) <= n)
      if (!amtOk || g > (nm ? 45 : 10)) continue
      const sc = (nm ? 1000 : 0) - g
      if (!best || sc > best.sc) best = { sc, d }
    }
    if (best) { used.add(best.d.key); rows.push({ t, st: 'match', docs: [best.d] }); continue }
    rows.push({ t, st: 'open', docs: [] })
  }
  // a supplier paid months after the invoice (שוטף + 60): the same name and amount, once every closer pair is taken
  for (const r of rows) {
    if (r.st !== 'open') continue
    const d = docs.filter(d => !used.has(d.key) && sameName(d.supplier, r.t.name) && Math.abs(Math.abs(+d.total || 0) - r.t.amount) <= 1 && dayMs(r.t.date) >= dayMs(d.date) && gap(d.date, r.t.date) <= LATE_PAY)
      .sort((a, b) => (a.date < b.date ? 1 : -1))[0]
    if (d) { used.add(d.key); r.st = 'match'; r.docs = [d] }
  }
  // one payment for several documents of one supplier (a transfer, or a standing order like Bezeq's)
  for (const r of rows) {
    if (r.st !== 'open') continue
    const c = docs.filter(d => !used.has(d.key) && sameName(d.supplier, r.t.name) && gap(d.date, r.t.date) <= 60).slice(0, 12)
    const n = parts(r.t), hit = subset(c, r.t.amount * n) // in N payments: the invoices add up to all of them
    if (hit) { for (const d of hit) used.add(d.key); r.st = 'match'; r.docs = hit }
  }
  return { rows, spare: docs.filter(d => !used.has(d.key)) }
}
function subset(c, want) {
  const go = (i, k, sum, pick) => {
    if (k >= 2 && Math.abs(sum - want) <= 1) return pick
    if (k === 5 || i === c.length || sum > want + 1) return null
    return go(i + 1, k + 1, sum + Math.abs(+c[i].total || 0), [...pick, c[i]]) || go(i + 1, k, sum, pick)
  }
  return go(0, 0, 0, [])
}

// A Morning open banking transaction as the matcher wants it. Money out only.
export function normTx(r) {
  const amt = -Number(r.amount)
  if (!(amt > 0)) return null
  return {
    id: String(r.id || ''), src: r.source === 'bank' ? 'bank' : 'ccard', res: String(r.resourceId || ''),
    date: String(r.transactionDate || r.valueDate || r.date || '').slice(0, 10), charged: String(r.valueDate || r.date || '').slice(0, 10),
    name: String(r.creditorName || r.name || '').replace(/\s+/g, ' ').trim(), desc: String(r.description || '').replace(/\s+/g, ' ').trim(),
    amount: Math.round(amt * 100) / 100, pending: r.bookingStatus === 'pending',
  }
}

/* ---------- money in: income is what reaches the bank (Ben, 16.12.2026), not what the receipts say ---------- */
// Each deposit is matched to the company's own invoices in Morning. What is not income (the owners' money, a VAT refund)
// is set aside by itself; card clearing is sales; and whatever is left goes to Ben to approve as income or not.
const OWNERS = /צוקרון|ארליך|הלוואת בעלים|העברת בעלים|הון בעלים/
const STATE = /מכס ומע|מע"מ|מע”מ|רשות המסים|מס הכנסה|ביטוח לאומי|פקיד שומה/
const CLEARING = /מקס איט|ישראכרט|כאל |כרטיסי אשראי לישראל|לאומי קארד|אמריקן אקספרס|דיינרס|שב"א/
const WITHHOLD = [0.95, 0.97, 0.98, 0.99, 0.93, 0.92, 0.9, 0.8, 0.7] // withholding tax kept by the customer (ניכוי במקור)

// ins: deposits { id, date, name, desc, amount }. docs: income documents { key, type, number, date, client, total, exVat }
// (tax invoices, invoice-receipts and transaction accounts). dec: Ben's answers by deposit id { inc: true|false, note }.
// vat: e.g. 0.18. Returns rows { t, st, why, docs, f, exVat, counted }, where st is
// doc (matched to invoices), card (card clearing), own (owners' money), state (a refund from the state), yes / no (Ben said), ask.
export function matchIncome(ins, docs, dec = {}, vat = 0.18) {
  const used = new Set(), rows = [], r2 = x => Math.round(x * 100) / 100
  const pref = d => (+d.type === 300 ? 0 : 1) // a tax invoice before the transaction account of the same deal
  const live = docs.filter(d => Math.abs(+d.total) > 0)
  const ratio = ds => { const t = ds.reduce((s, d) => s + Math.abs(+d.total), 0), x = ds.reduce((s, d) => s + Math.abs(+d.exVat || 0), 0); return t ? x / t : 1 / (1 + vat) }
  // a transaction account and its tax invoice are one deal: once one is used, so is its twin (same client and total)
  const take = ds => { for (const d of ds) { used.add(d.key); for (const o of live) if (o.key !== d.key && sameName(o.client, d.client) && Math.abs(Math.abs(+o.total) - Math.abs(+d.total)) < 0.01 && (+o.type === 300) !== (+d.type === 300)) used.add(o.key) } }
  const free = () => live.filter(d => !used.has(d.key))
  const list = [...ins].sort((a, b) => String(a.date).localeCompare(String(b.date)))
  for (const t of list) {
    const n = `${t.name || ''} ${t.desc || ''}`, row = { t, st: 'ask', why: '', docs: [], f: 1, exVat: 0 }
    rows.push(row)
    if (OWNERS.test(n)) { row.st = 'own'; row.why = 'כסף של הבעלים (הלוואה או הון), לא הכנסה'; continue }
    if (STATE.test(n)) { row.st = 'state'; row.why = 'החזר מהמדינה (מע״מ או מס), לא הכנסה'; continue }
    if (CLEARING.test(n)) { row.st = 'card'; row.why = 'סליקת אשראי: מכירות בכרטיס'; continue }
    // 1. the deposit names its invoices ("50009+50008", "חש 50007")
    const refs = (String(t.desc || '').match(/\d{4,6}/g) || [])
    let hit = refs.length ? free().filter(d => refs.includes(String(d.number)) && +d.type !== 300) : []
    if (hit.length) { const s = hit.reduce((a, d) => a + Math.abs(+d.total), 0), f = t.amount / s; if (f > 0.65 && f < 1.01) { Object.assign(row, { st: 'doc', docs: hit, f: f > 0.995 ? 1 : f, why: 'לפי מספר החשבונית בהעברה' }) } }
    // 2. one invoice of the same amount; 3. several invoices of one client; 4. the same with withholding tax
    for (const f of [1, ...WITHHOLD]) {
      if (row.st === 'doc') break
      const c = free().filter(d => { const nm = sameName(d.client, t.name), g = gap(d.date, t.date); return nm ? g <= 90 : (f === 1 && g <= 30) })
      let best = null
      for (const d of c) {
        const nm = sameName(d.client, t.name), want = Math.abs(+d.total) * f
        if (Math.abs(want - t.amount) > (nm ? 1 : 0.5) || (!nm && f !== 1)) continue
        const sc = (nm ? 1000 : 0) + pref(d) * 100 - gap(d.date, t.date)
        if (!best || sc > best.sc) best = { sc, d, nm }
      }
      if (best) { Object.assign(row, { st: 'doc', docs: [best.d], f, why: f === 1 ? (best.nm ? 'סכום ושם הלקוח' : 'אותו סכום, בתוך 30 יום מהחשבונית') : `סכום החשבונית פחות ניכוי במקור של ${Math.round((1 - f) * 100)}%` }); break }
      const same = c.filter(d => sameName(d.client, t.name) && +d.type !== 300).slice(0, 12)
      const sub = subset(same.map(d => ({ ...d, total: Math.abs(+d.total) * f })), t.amount)
      if (sub) { Object.assign(row, { st: 'doc', docs: same.filter(d => sub.some(s => s.key === d.key)), f, why: (f === 1 ? 'כמה חשבוניות של הלקוח' : `כמה חשבוניות פחות ניכוי במקור של ${Math.round((1 - f) * 100)}%`) }); break }
    }
    if (row.st === 'doc') take(row.docs)
  }
  for (const row of rows) {
    const d = dec[row.t.id]
    if (d) { row.auto = row.st; row.st = d.inc ? 'yes' : 'no'; row.note = d.note || '' }
    row.counted = ['doc', 'card', 'yes'].includes(row.st)
    // income before VAT. With withholding tax the income is the whole invoice: the tax kept is paid on our account.
    row.exVat = !row.counted ? 0 : row.docs.length ? r2(row.t.amount / row.f * ratio(row.docs)) : r2(row.t.amount / (1 + vat))
    row.withheld = row.f < 1 ? r2(row.t.amount / row.f - row.t.amount) : 0
  }
  return { rows: rows.sort((a, b) => (a.t.date < b.t.date ? 1 : -1)), spare: free() }
}

/* ---------- a customer paid an open tax invoice: suggest the receipt, ready to issue (Ben, 17.12.2026) ---------- */
// inc: incomeOf rows (deposits matched to invoices). bankIn: bankOf rows of money in ({ id, st }), where 'match' means a
// receipt for that deposit is already in Morning. income: Morning's income documents (status 0 = open, opened = still owed).
// skip: deposits Ben marked as needing nothing. done: receipts the app already issued, by deposit id.
// Returns one suggestion per deposit whose invoices are still open: the receipt as Morning will get it.
export function receiptsDue(inc, bankIn, income, skip = {}, done = {}) {
  const r2 = x => Math.round(x * 100) / 100, byId = new Map(income.map(d => [String(d.id), d]))
  const hasRcpt = new Set(bankIn.filter(r => r.st === 'match' || r.st === 'skip').map(r => r.id))
  const out = []
  for (const r of inc) {
    if (r.st !== 'doc' || skip[r.id] || done[r.id] || hasRcpt.has(r.id)) continue
    const inv = r.docs.map(d => byId.get(String(d.id))).filter(d => d && +d.type === 305 && +d.status === 0 && Math.abs(+d.opened) > 0.009)
    if (!inv.length || inv.length !== r.docs.length) continue // an invoice already closed, or a transaction account: not this flow
    const owed = r2(inv.reduce((s, d) => s + Math.abs(+d.opened), 0))
    const withheld = r2(Math.max(0, owed - r.amount))
    if (withheld > owed * 0.31) continue // a partial payment, not withholding tax: Ben decides by hand
    const nums = inv.map(d => d.number)
    out.push({
      id: r.id, date: r.date, amount: r.amount, name: r.name, desc: r.desc || '', why: r.why || '',
      client: inv[0].client, clientId: inv[0].clientId || '', owed, withheld,
      invoices: inv.map(d => ({ id: String(d.id), number: d.number, date: d.date, total: Math.abs(+d.total), opened: Math.abs(+d.opened) })),
      description: (nums.length === 1 ? 'תשלום על חשבונית מס ' : 'תשלום על חשבוניות מס ') + nums.join(', '),
      payment: [{ type: 4, price: r.amount, date: r.date }, ...(withheld > 0.009 ? [{ type: 0, price: withheld, date: r.date }] : [])],
    })
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1))
}
// The body Morning's POST /documents takes for that receipt. date: the receipt's date (YYYY-MM-DD); send: email it to the client.
export function receiptBody(s, { date, description, send = false, emails = [] } = {}) {
  return {
    type: 400, lang: 'he', currency: 'ILS', vatType: 0, date, rounding: false, signed: true,
    description: description || s.description,
    remarks: (s.invoices.length === 1 ? 'קבלה עבור חשבונית מס ' : 'קבלה עבור חשבוניות מס ') + s.invoices.map(d => d.number).join(', ') + (s.withheld ? '. הלקוח קיזז ניכוי במקור' : ''),
    client: { ...(s.clientId ? { id: s.clientId } : {}), name: s.client, emails: send ? emails : [] },
    income: [],
    payment: s.payment.map(p => ({ ...p, currency: 'ILS', currencyRate: 1 })),
    linkedDocumentIds: s.invoices.map(d => d.id), linkType: 'link',
  }
}

/* ---------- what we owe suppliers: every invoice in Morning against the money that really left (Ben, 24.12.2026) ---------- */
// Morning marks an expense as paid by the payment method someone picked, not by the bank. So each invoice is checked against
// the bank and card charges, and one marked as paid with no payment that fits is shown to Ben.
const NO_TRACE = [1, 5, 10, 11] // cash, PayPal, a payment app, other: these need not show in the bank or on the card
const DEBT_WAIT = 5 // days before asking: the card reports a charge a day or two late, and the bank data arrives once a day
const LATE_PAY = 120 // a supplier may be paid months after the invoice (שוטף + 90), later than matchCharges looks
const GENERIC = /^כללי$/ // Morning's placeholder supplier: the name says nothing

// expenses: Morning's approved expenses { id, date, supplier, supplierId, number, docType, total, paid, payType }.
// rows: bankOf rows (all of them), or null when the bank was not read. dec: Ben's answers by expense id { st: 'owe'|'paid' }.
// upTo: the day the bank data was last read. Returns rows { id, supplier, number, date, total, st, why, pay, hint }, where st is
// owe (not paid), ask (marked as paid, no payment found: Ben decides), found (marked unpaid, but the payment is there),
// said (Ben said it was paid).
// Invoices that are paid as Morning says are left out.
export function debtsOf(expenses, rows, dec = {}, upTo = '') {
  const pay = new Map(), out = []
  const tot = e => Math.abs(+e.total || 0), isDebt = e => +e.total > 0 && +e.docType !== 330
  const same = (a, b) => !GENERIC.test(a.supplier) && (a.supplierId && b.supplierId ? a.supplierId === b.supplierId : sameName(a.supplier, b.supplier))
  if (rows) {
    const outs = rows.filter(r => r.dir === 'out')
    for (const r of outs) for (const d of r.docs || []) if (d.key.startsWith('e:')) pay.set(d.key.slice(2), r)
    // a payment by the supplier's name that no document took, made long after the invoice
    for (const r of outs.filter(x => x.st === 'open').sort((a, b) => (a.date < b.date ? -1 : 1))) {
      const c = expenses.filter(e => isDebt(e) && !pay.has(e.id) && +e.docType !== 400 && sameName(e.supplier, r.name) && dayMs(r.date) >= dayMs(e.date) && gap(e.date, r.date) <= LATE_PAY)
        .sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 12)
      const one = c.find(e => Math.abs(tot(e) - r.amount) <= 1), hit = one ? [one] : subset(c, r.amount)
      if (hit) for (const e of hit) pay.set(e.id, r)
    }
  }
  // the supplier's own receipt for the invoice settles it too
  const receipts = expenses.filter(e => +e.docType === 400 && +e.total > 0).sort((a, b) => (a.date < b.date ? -1 : 1)), covered = new Set()
  const under = r => expenses.filter(e => isDebt(e) && ![400, 320].includes(+e.docType) && !covered.has(e.id) && same(e, r) && dayMs(r.date) >= dayMs(e.date) && gap(e.date, r.date) <= LATE_PAY)
  for (const r of receipts) {
    const c = under(r).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 12), one = c.find(e => Math.abs(tot(e) - tot(r)) <= 1), hit = one ? [one] : subset(c, tot(r))
    if (hit) for (const e of hit) covered.add(e.id)
  }
  for (const e of expenses) {
    if (!isDebt(e)) continue
    const r = pay.get(e.id), d = dec[e.id]
    const row = { id: e.id, date: e.date, supplier: e.supplier, number: e.number, total: e.total, file: e.file || '', marked: !!e.paid, st: '', why: '', pay: r ? { date: r.date, amount: r.amount, src: r.src } : null, hint: null }
    if (r) { if (e.paid === false) out.push({ ...row, st: 'found', why: 'נמצא תשלום' }); continue } // money that left beats every mark
    if (d && d.st === 'paid') { out.push({ ...row, st: 'said', why: 'סימנת ששולם' }); continue }
    if (d && d.st === 'owe') { out.push({ ...row, st: 'owe', why: 'סימנת שלא שולם' }); continue }
    if (e.paid === false) { out.push({ ...row, st: 'owe', why: 'רשום במורנינג כלא שולם' }); continue }
    if (!rows || [320, 400].includes(+e.docType) || covered.has(e.id) || NO_TRACE.includes(+e.payType)) continue
    if (upTo && (dayMs(upTo) - dayMs(e.date)) / DAY < DEBT_WAIT) continue
    const rc = receipts.find(x => same(x, e) && dayMs(x.date) >= dayMs(e.date) && tot(x) > tot(e) && gap(x.date, e.date) <= LATE_PAY)
    out.push({ ...row, st: 'ask', why: 'רשום במורנינג כשולם, ולא נמצא תשלום', hint: rc ? { number: rc.number, date: rc.date, total: rc.total } : null })
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
}

/* ---------- the same money twice (checked on the real data, 29.12.2026) ---------- */
// Morning can hold one card charge twice, when the card's charge day moves (20.1 and then 15.1): the same card, day, shop,
// amount and text, with two charge days. Only the newer copy stays. Two real purchases alike share one charge day, so both stay.
export function dropTwins(tx) {
  const by = new Map(), day = r => String(r.valueDate || r.date || '').slice(0, 10)
  for (const r of tx) {
    if (r.source === 'bank' || !r.transactionDate) continue
    const k = [r.resourceId, r.transactionDate, r.amount, r.creditorName || r.name, r.description || ''].join('|')
    if (!by.has(k)) by.set(k, [])
    by.get(k).push(r)
  }
  const drop = new Set()
  for (const g of by.values()) {
    if (new Set(g.map(day)).size < 2) continue
    const keep = day([...g].sort((a, b) => (+b.createdAt || 0) - (+a.createdAt || 0) || (day(a) < day(b) ? -1 : 1))[0])
    for (const r of g) if (day(r) !== keep) drop.add(r)
  }
  return tx.filter(r => !drop.has(r))
}
