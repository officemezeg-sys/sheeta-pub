// The office mailbox (office.mezeg on Gmail), reached with an app password:
// IMAP to list the mails that carry invoices, SMTP to send documents to the accountant and to Morning.
// The libraries load only when a route needs them, so other routes stay fast.

const IMAP = { host: 'imap.gmail.com', port: 993, secure: true }
const SMTP = { host: 'smtp.gmail.com', port: 465, secure: true }
const FILE = /^(application\/pdf|image\/(png|jpe?g|heic|heif|webp|gif|tiff?))$/i
const EXT = /\.(pdf|png|jpe?g|heic|heif|webp|gif|tiff?)$/i
// The words the Gmail filter uses, and a few more that suppliers write.
const KW = '(חשבונית OR החשבונית OR חשבוניות OR קבלה OR קבלות OR invoice OR receipt OR "דרישת תשלום" OR "חשבון חודשי")'
export const INVOICE_RE = /חשבוני|קבל[הות]|invoice|receipt|דרישת תשלום|חשבון חודשי|bill\b/i

let _imap = null, _smtp = null
export function useMail(imapFactory, smtpFactory) { _imap = imapFactory; _smtp = smtpFactory } // for local tests

async function imapClient(cfg) {
  if (_imap) return _imap(cfg)
  const { ImapFlow } = await import('imapflow')
  const c = new ImapFlow({ ...IMAP, auth: { user: cfg.user, pass: cfg.pass }, logger: false, connectionTimeout: 6000, greetingTimeout: 5000, socketTimeout: 9000 })
  await c.connect()
  return c
}
async function smtpClient(cfg) {
  if (_smtp) return _smtp(cfg)
  const nm = await import('nodemailer'), mk = nm.createTransport || (nm.default && nm.default.createTransport)
  return mk({ ...SMTP, auth: { user: cfg.user, pass: cfg.pass }, connectionTimeout: 6000, greetingTimeout: 5000, socketTimeout: 9000 })
}
export function mailError(e) {
  const t = String((e && (e.responseText || e.response || e.message)) || e || '')
  if (/AUTHENTICATIONFAILED|Invalid credentials|Username and Password not accepted|535|application-specific password/i.test(t)) return 'Gmail לא קיבל את סיסמת האפליקציה. בודקים שהועתקה כולה (16 אותיות) ושהיא של office.mezeg'
  if (/timed? ?out|ETIMEDOUT|ECONNRESET|ENOTFOUND/i.test(t)) return 'Gmail לא ענה בזמן. נסו שוב בעוד רגע'
  return 'תקלה מול Gmail: ' + t.slice(0, 140)
}
async function allMail(c) {
  const list = await c.list()
  const box = list.find(b => b.specialUse === '\\All') || list.find(b => /All Mail|כל הדואר/i.test(b.path))
  return box ? box.path : 'INBOX'
}
const close = async c => { try { await c.logout() } catch (e) { try { c.close() } catch (x) {} } }

// Attachments that Morning would read: PDFs and pictures.
function filesOf(node, out = []) {
  if (!node) return out
  if (Array.isArray(node.childNodes) && node.childNodes.length) { for (const ch of node.childNodes) filesOf(ch, out); return out }
  const type = String(node.type || '').toLowerCase()
  const name = (node.dispositionParameters && node.dispositionParameters.filename) || (node.parameters && node.parameters.name) || ''
  if (!name && node.disposition !== 'attachment') return out
  if (FILE.test(type) || EXT.test(name) || (type === 'application/octet-stream' && EXT.test(name))) out.push({ name: String(name || 'file'), type, size: Number(node.size) || 0, part: node.part || '1' })
  return out
}

// Check that the address and app password work, for IMAP and for SMTP.
export async function testMail(cfg) {
  const c = await imapClient(cfg); await close(c)
  const t = await smtpClient(cfg); if (t.verify) await t.verify(); if (t.close) t.close()
}

// Every mail from outside with a PDF or a picture since a date, the ones that look like invoices,
// and the mails this mailbox sent to Morning's expense address (forwards), to match against Morning.
export async function scanMail(cfg, { since, morning }) {
  const c = await imapClient(cfg)
  try {
    const lock = await c.getMailboxLock(await allMail(c))
    try {
      const after = since.replace(/-/g, '/')
      const base = `after:${after} has:attachment -from:me -from:greeninvoice.co.il -from:morning.co`
      const all = (await c.search({ gmraw: base }, { uid: true })) || []
      let kw = null
      try { kw = new Set((await c.search({ gmraw: base + ' ' + KW }, { uid: true })) || []) } catch (e) { kw = null } // words in the body; subject and file names are checked anyway
      const sent = morning ? ((await c.search({ gmraw: `after:${after} from:me to:${morning}` }, { uid: true })) || []) : []
      const want = [...new Set([...all, ...sent])]
      const mails = []
      if (want.length) {
        for await (const m of c.fetch(want, { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true })) {
          const env = m.envelope || {}, from = (env.from && env.from[0]) || {}, to = (env.to || []).map(x => String(x.address || '').toLowerCase())
          const files = filesOf(m.bodyStructure)
          const subject = String(env.subject || '').slice(0, 200)
          mails.push({
            id: String(m.emailId || m.uid), uid: m.uid, at: new Date(m.internalDate || env.date || Date.now()).getTime(), subject,
            from: String(from.address || '').toLowerCase(), fromName: String(from.name || '').slice(0, 80),
            files, toMorning: !!morning && to.includes(String(morning).toLowerCase()),
            invoice: (kw ? kw.has(m.uid) : false) || INVOICE_RE.test(subject) || files.some(f => INVOICE_RE.test(f.name)),
          })
        }
      }
      return mails
    } finally { lock.release() }
  } finally { await close(c) }
}

// Download one mail's PDFs and pictures (by UID in All Mail).
export async function mailFiles(cfg, uid, parts) {
  const c = await imapClient(cfg)
  try {
    const lock = await c.getMailboxLock(await allMail(c))
    try {
      const out = []
      for (const p of parts) {
        const d = await c.download(String(uid), p.part, { uid: true })
        if (!d || !d.content) continue
        const chunks = []; for await (const ch of d.content) chunks.push(ch)
        out.push({ filename: p.name, contentType: p.type || undefined, content: Buffer.concat(chunks) })
      }
      return out
    } finally { lock.release() }
  } finally { await close(c) }
}

// Send mails through the mailbox; each one gets its own result. A copy stays in Sent.
export async function sendMails(cfg, list) {
  const t = await smtpClient(cfg), out = []
  try {
    for (const m of list) {
      try { const r = await t.sendMail({ from: cfg.user, ...m }); out.push({ ok: true, id: r && r.messageId }) }
      catch (e) { out.push({ ok: false, why: mailError(e) }) }
    }
  } finally { if (t.close) t.close() }
  return out
}
