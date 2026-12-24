// The closed loop for the accountant: every invoice mail reaches Morning, and every Morning document reaches the accountant.
// Pure logic here (no network), so it can be tested on real examples.

// Morning keeps a hash of each expense file, but not of the bytes that came in the mail, so a mail is matched to
// Morning by time: Morning makes a draft for each file a few minutes after the mail is forwarded to its address.
const BEFORE = 2 * 60e3, AFTER = 40 * 60e3
const normName = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/\.(pdf|png|jpe?g|heic|webp)$/i, '').trim()
const normSubj = s => String(s || '').replace(/^\s*((fwd?|fw|הועבר|הועברה|re|השב)\s*:\s*)+/i, '').trim().toLowerCase()

// The supplier's document number, as it appears in a subject or a file name: "חשבונית מס (372615)", "TM_0009113139_0730433596_…",
// "SI26M01030737" (Morning keeps 2601030737), "RC269017060". Digits only, without leading zeros, at least 5 of them.
const numKey = s => { const d = String(s || '').replace(/\D/g, '').replace(/^0+/, ''); return d.length >= 5 ? d : '' }
function numsOf(m) {
  const out = new Set()
  for (const t of [m.subject, ...m.files.map(f => f.name)].join(' ').split(/[^A-Za-z0-9]+/)) {
    if (!/\d/.test(t)) continue
    const all = numKey(t); if (all) out.add(all)
    for (const run of t.match(/\d+/g) || []) { const k = numKey(run); if (k) out.add(k) }
  }
  return out
}
// Words of a sender or a supplier name, to match a mail like "בזק" to the supplier "בזק החברה הישראלית לתקשורת".
const GENERIC = new Set(['invoice', 'invoices', 'digital', 'noreply', 'reply', 'donotreply', 'info', 'office', 'mail', 'gmail', 'com', 'net', 'org', 'www', 'החברה', 'חברת', 'בעמ', 'מערכת', 'מנהל', 'שירות', 'לקוחות', 'ltd', 'billing', 'accounts', 'finance', 'fin1', 'priority', 'הישראלית', 'בע', 'מ'])
const wordsOf = s => new Set(String(s || '').toLowerCase().replace(/["'״׳]/g, '').split(/[^a-z\u05d0-\u05ea]+/).filter(w => w.length >= 3 && !GENERIC.has(w)))
const DAY = 86400e3

// mails: from scanMail (incoming ones and ones this mailbox sent to Morning). items: Morning drafts and expenses, each { key, created, number, supplier, date }.
// Three passes: the document number in the mail (strongest; a mail sent twice matches twice), then the time Morning opened a draft after the mail
// was forwarded to it, then the sender's name against the supplier with a date close to the mail.
// appFwd: { mailId: { at } } forwards the app itself sent. Returns which Morning items came from which mail.
export function matchMail(mails, items, appFwd = {}) {
  const incoming = mails.filter(m => !m.toMorning).sort((a, b) => a.at - b.at)
  const forwards = mails.filter(m => m.toMorning).sort((a, b) => a.at - b.at)
  const deliveries = []
  for (const m of incoming) deliveries.push({ m, t: m.at })
  for (const [id, f] of Object.entries(appFwd || {})) { const m = incoming.find(x => x.id === id); if (m && f && f.at) deliveries.push({ m, t: f.at }) }
  // a forward to Morning belongs to the latest earlier mail with the same file names, or else the same subject
  for (const f of forwards) {
    const names = new Set(f.files.map(x => normName(x.name)).filter(Boolean)), subj = normSubj(f.subject)
    const before = incoming.filter(m => m.at <= f.at)
    const hit = before.filter(m => m.files.some(x => names.has(normName(x.name)))).pop() || before.filter(m => subj && normSubj(m.subject) === subj).pop()
    if (hit) { deliveries.push({ m: hit, t: f.at, fwd: f.id }); (hit.forwardedAt = hit.forwardedAt || []).push(f.at) }
  }
  deliveries.sort((a, b) => a.t - b.t)
  const used = new Set(), byMail = {}, byItem = {}
  const add = (m, k) => { const l = (byMail[m.id] = byMail[m.id] || []); if (!l.includes(k)) l.push(k); byItem[k] = byItem[k] || m.id }
  // 1. by document number
  const byNum = {}
  for (const it of items) { const k = numKey(it.number); if (k) (byNum[k] = byNum[k] || []).push(it.key) }
  for (const m of incoming) for (const n of numsOf(m)) for (const k of byNum[n] || []) { add(m, k); used.add(k) }
  // 2. by time
  const free = items.filter(i => i.created).slice().sort((a, b) => a.created - b.created)
  for (const d of deliveries) {
    const cap = Math.max(1, d.m.files.length), have = (byMail[d.m.id] || []).length
    let room = cap - have
    if (room <= 0) continue
    for (const it of free) {
      if (room <= 0) break
      if (used.has(it.key) || it.created < d.t - BEFORE) continue
      if (it.created > d.t + AFTER) break
      used.add(it.key); add(d.m, it.key); room--
    }
  }
  // 3. by sender name and date (the supplier's document is dated up to 40 days before the mail, or 5 days after)
  for (const m of incoming) {
    if ((byMail[m.id] || []).length || !m.files.length) continue
    const w = wordsOf(m.fromName + ' ' + String(m.from || '').replace(/@/g, ' '))
    if (!w.size) continue
    let best = null
    for (const it of items) {
      if (used.has(it.key) || !it.date || !it.supplier) continue
      const t = Date.parse(it.date + 'T12:00:00Z'); if (!(t >= m.at - 40 * DAY && t <= m.at + 5 * DAY)) continue
      if (![...wordsOf(it.supplier)].some(x => w.has(x))) continue
      const gap = Math.abs(m.at - t); if (!best || gap < best.gap) best = { it, gap }
    }
    if (best) { used.add(best.it.key); add(m, best.it.key) }
  }
  return { byMail, byItem }
}

// Is a mail with files an invoice? Only 'yes' is ever forwarded to Morning by itself (Ben, 24.12.2026: quotes, forms and
// repeats were piling up there). 'maybe' is shown to Ben to decide. 'no' is not counted.
// A name counts, a word in the body does not: a quote says "INVOICE" and a contract says "קבלה" somewhere in the text.
const HEB = '\u05d0-\u05ea'
const DOC_RE = new RegExp(`חשבונית(?![${HEB}])|חשבוניות מס|חש['׳]\\s*בילינג|(?<![${HEB}])קבלה(?![${HEB}])|זיכוי|מסמך חשבונאי|invoice|receipt|credit note`, 'i')
const DOC_FILE_RE = /^(IN|SI|RC|INV)[-_ ]?\d{5,}/i // the way suppliers' systems name an invoice file
const NOT_DOC_RE = new RegExp(`הצעת מחיר|הצעה|quot(e|ation)|pro-?forma|פרופורמה|הסכם|agreement|contract|תנאי שימוש|terms|טופס|טפסים|רישיון|ברוך הבא|ברוכים הבאים|welcome|הצטרפ|חשבוניות פתוחות|כרטסת|(?<![${HEB}])יתרה|statement|תעודת משלוח|delivery note|הזמנת רכש|purchase order`, 'i')
export function mailKind(subject, files, inBody) {
  const subj = String(subject || ''), names = (files || []).map(f => String(f.name || '').replace(/_/g, ' '))
  if (names.some(n => (DOC_RE.test(n) || DOC_FILE_RE.test(n)) && !NOT_DOC_RE.test(n))) return 'yes'
  const doc = DOC_RE.test(subj), not = NOT_DOC_RE.test(subj)
  if (doc) return not ? 'maybe' : 'yes'
  if (not) return 'no'
  return inBody && names.length ? 'maybe' : 'no'
}
// The logos in a mail signature: Outlook names them image001.png, Outlook-abc.png. Each one became a draft in Morning.
export const isSignature = (name, size) => /^(image\d{3}|outlook-[\w-]+)\.(png|jpe?g|gif)$/i.test(String(name || '')) && (Number(size) || 0) < 200e3

// Income documents the accountant needs: tax invoices, invoice-receipts, credit notes and receipts (not quotes or transaction accounts).
export const ACCT_DOC = new Set([305, 320, 330, 400])

// A transaction account (300) that was paid but has no tax invoice yet: a receipt says "חשבון עסקה <no>",
// and no tax invoice of the same client and amount was issued on or after it.
export function paidWithoutInvoice(docs) {
  const live = d => ![3, 4].includes(+d.status)
  const deals = docs.filter(d => +d.type === 300 && live(d))
  const out = []
  for (const p of deals) {
    const rc = docs.filter(d => +d.type === 400 && live(d) && new RegExp('חשבון עסקה\\s*:?\\s*' + p.number + '(?!\\d)').test((d.remarks || '') + ' ' + (d.description || '')))
    if (!rc.length) continue
    const inv = docs.find(d => [305, 320].includes(+d.type) && live(d) && (p.clientId ? d.clientId === p.clientId : d.client === p.client) && d.date >= p.date && Math.abs(Math.abs(+d.total) - Math.abs(+p.total)) < 1)
    if (!inv) out.push({ deal: p, receipts: rc })
  }
  return out
}
