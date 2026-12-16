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
  if (/משכורת|שכר עבודה/.test(n)) return 'שכר'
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
  // one payment for several documents of one supplier (a transfer, or a standing order like Bezeq's)
  for (const r of rows) {
    if (r.st !== 'open') continue
    const c = docs.filter(d => !used.has(d.key) && sameName(d.supplier, r.t.name) && gap(d.date, r.t.date) <= 60).slice(0, 12)
    const hit = subset(c, r.t.amount)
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
