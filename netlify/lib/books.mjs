// The closed loop for the accountant: every invoice mail reaches Morning, and every Morning document reaches the accountant.
// Pure logic here (no network), so it can be tested on real examples.

// Morning keeps a hash of each expense file, but not of the bytes that came in the mail, so a mail is matched to
// Morning by time: Morning makes a draft for each file a few minutes after the mail is forwarded to its address.
const BEFORE = 2 * 60e3, AFTER = 40 * 60e3
const normName = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/\.(pdf|png|jpe?g|heic|webp)$/i, '').trim()
const normSubj = s => String(s || '').replace(/^\s*((fwd?|fw|הועבר|הועברה|re|השב)\s*:\s*)+/i, '').trim().toLowerCase()

// mails: from scanMail (incoming ones and ones this mailbox sent to Morning). items: Morning drafts and expenses, each { key, created }.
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
  const free = items.filter(i => i.created).slice().sort((a, b) => a.created - b.created)
  const used = new Set(), byMail = {}, byItem = {}
  for (const d of deliveries) {
    const cap = Math.max(1, d.m.files.length), have = (byMail[d.m.id] || []).length
    let room = cap - have
    if (room <= 0) continue
    for (const it of free) {
      if (room <= 0) break
      if (used.has(it.key) || it.created < d.t - BEFORE) continue
      if (it.created > d.t + AFTER) break
      used.add(it.key); (byMail[d.m.id] = byMail[d.m.id] || []).push(it.key); byItem[it.key] = d.m.id; room--
    }
  }
  return { byMail, byItem }
}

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
