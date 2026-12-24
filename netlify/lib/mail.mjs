// The office mailbox (office.mezeg on Gmail), reached with an app password:
// IMAP to list the mails that carry invoices, SMTP to send documents to the accountant and to Morning.
// The libraries load only when a route needs them, so other routes stay fast.

const IMAP = { host: 'imap.gmail.com', port: 993, secure: true }
const SMTP = { host: 'smtp.gmail.com', port: 465, secure: true }
const FILE = /^(application\/pdf|image\/(png|jpe?g|heic|heif|webp|gif|tiff?))$/i
const EXT = /\.(pdf|png|jpe?g|heic|heif|webp|gif|tiff?)$/i
// The words the Gmail filter uses, and a few more that suppliers write.
import { tnefFiles } from './tnef.mjs'
import { mailKind, isSignature } from './books.mjs'
const KW = '(חשבונית OR החשבונית OR חשבוניות OR קבלה OR קבלות OR invoice OR receipt OR "דרישת תשלום" OR "חשבון חודשי")'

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

// A file name from MIME parameters, also in the RFC 2231 form (filename*=utf-8''...).
function nameOf(p, key) {
  if (!p) return ''
  if (p[key]) return String(p[key])
  const star = p[key + '*'] || Object.keys(p).filter(k => k.startsWith(key + '*')).sort().map(k => p[k]).join('')
  if (!star) return ''
  const m = /^([^']*)'[^']*'(.*)$/.exec(star)
  try { return decodeURIComponent(m ? m[2] : star) } catch (e) { return m ? m[2] : star }
}
// Attachments that Morning would read: PDFs and pictures.
export function filesOf(node, out = []) {
  if (!node) return out
  if (Array.isArray(node.childNodes) && node.childNodes.length) { for (const ch of node.childNodes) filesOf(ch, out); return out }
  const type = String(node.type || '').toLowerCase(), size = Number(node.size) || 0
  if (/^(text|multipart|message)\//.test(type)) return out
  const name = nameOf(node.dispositionParameters, 'filename') || nameOf(node.parameters, 'name')
  if (!(FILE.test(type) || EXT.test(name)) || size < 100 || isSignature(name, size)) return out // an empty "noname" part or a signature logo is not a file
  out.push({ name: name || (type === 'application/pdf' ? 'file.pdf' : 'image.' + (type.split('/')[1] || 'jpg')), type, size, part: node.part || '1' })
  return out
}

// Check that the address and app password work, for IMAP and for SMTP.
export async function testMail(cfg) {
  const c = await imapClient(cfg); await close(c)
  const t = await smtpClient(cfg); if (t.verify) await t.verify(); if (t.close) t.close()
}

// Every mail from outside with a PDF or a picture since a date, the ones that look like invoices,
// and the mails this mailbox sent to Morning's expense address (forwards), to match against Morning.
// known: { mailId: files } parsed in earlier scans, so a message is parsed once; the result's parsed holds the new ones.
export async function scanMail(cfg, { since, morning, known = {} }) {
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
      const mails = [], bare = []
      if (want.length) {
        for await (const m of c.fetch(want, { uid: true, envelope: true, internalDate: true, bodyStructure: true }, { uid: true })) {
          const env = m.envelope || {}, from = (env.from && env.from[0]) || {}, to = (env.to || []).map(x => String(x.address || '').toLowerCase())
          const files = filesOf(m.bodyStructure)
          const subject = String(env.subject || '').slice(0, 200)
          mails.push({
            id: String(m.emailId || m.uid), uid: m.uid, at: new Date(m.internalDate || env.date || Date.now()).getTime(), subject,
            from: String(from.address || '').toLowerCase(), fromName: String(from.name || '').slice(0, 80),
            files, toMorning: !!morning && to.includes(String(morning).toLowerCase()),
            inBody: kw ? kw.has(m.uid) : false,
          })
          if (!files.length) bare.push(mails[mails.length - 1])
        }
      }
      // Gmail says these have attachments but the structure showed none: read the whole message.
      // Each message is parsed once (kept by the caller); new ones go invoice-like and newest first, up to 10 per scan.
      const parsed = {}
      const got = id => Array.isArray(known[id]) && known[id].length
      for (const m of bare) if (got(m.id)) m.files = known[m.id]
      const todo = bare.filter(m => !got(m.id)).sort((a, b) => (b.inBody - a.inBody) || (b.at - a.at)).slice(0, 10)
      for (const m of todo) {
        try {
          const files = await parsedFiles(c, m.uid)
          m.files = files.map((f, i) => ({ name: f.filename, type: f.contentType, size: f.content.length, part: 'raw:' + i }))
          if (m.files.length) parsed[m.id] = m.files
        } catch (e) { console.error('parse mail', m.uid, e && e.message) }
      }
      for (const m of mails) { m.files = m.files.filter(f => !isSignature(f.name, f.size)); const k = mailKind(m.subject, m.files, m.inBody); m.invoice = k === 'yes'; m.maybe = k === 'maybe' }
      mails.parsed = parsed
      return mails
    } finally { lock.release() }
  } finally { await close(c) }
}

// The PDFs and pictures of a whole message, parsed (for MIME trees whose structure shows no files),
// with Outlook's winmail.dat unpacked into the files inside it.
const typeOfName = n => /\.pdf$/i.test(n) ? 'application/pdf' : /\.png$/i.test(n) ? 'image/png' : /\.jpe?g$/i.test(n) ? 'image/jpeg' : /\.gif$/i.test(n) ? 'image/gif' : /\.tiff?$/i.test(n) ? 'image/tiff' : /\.heic$/i.test(n) ? 'image/heic' : 'application/octet-stream'
async function parsedFiles(c, uid) {
  const d = await c.download(String(uid), undefined, { uid: true })
  if (!d || !d.content) return []
  const chunks = []; for await (const ch of d.content) chunks.push(ch)
  const mp = await import('mailparser'), parse = mp.simpleParser || (mp.default && mp.default.simpleParser)
  const msg = await parse(Buffer.concat(chunks))
  const all = []
  for (const a of msg.attachments || []) {
    if (!a.content) continue
    if (/ms-tnef/i.test(String(a.contentType || '')) || /^winmail\.dat$/i.test(a.filename || '')) { for (const f of tnefFiles(a.content)) all.push({ filename: f.filename || 'file', contentType: typeOfName(f.filename || ''), content: f.content }); continue }
    all.push({ filename: a.filename || (String(a.contentType).includes('pdf') ? 'file.pdf' : 'image.jpg'), contentType: a.contentType, content: a.content })
  }
  return all.filter(a => a.content.length >= 100 && !isSignature(a.filename, a.content.length) && (FILE.test(String(a.contentType || '')) || EXT.test(a.filename || '')))
}
// Download one mail's PDFs and pictures (by UID in All Mail).
export async function mailFiles(cfg, uid, parts) {
  const c = await imapClient(cfg)
  try {
    const lock = await c.getMailboxLock(await allMail(c))
    try {
      if (parts.some(p => String(p.part).startsWith('raw:'))) return await parsedFiles(c, uid)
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

// What really left the mailbox since a date: every mail in Sent (Message-ID, recipients, subject, time),
// and which of them bounced. Gmail files its "delivery failed" reply in the thread of the mail it bounces;
// a bounce from another server that lands in a thread of its own is read, and matched by the Message-ID quoted in it.
export const msgKey = s => String(s || '').trim().replace(/^<|>$/g, '').toLowerCase()
const BOUNCE = '(from:mailer-daemon OR from:postmaster OR subject:"Delivery Status Notification" OR subject:undeliverable OR subject:"Mail delivery failed" OR subject:"Returned mail")'
export async function sentReport(cfg, { since }) {
  const c = await imapClient(cfg)
  try {
    const lock = await c.getMailboxLock(await allMail(c))
    try {
      const after = since.replace(/-/g, '/'), sent = [], bounced = new Set()
      const su = (await c.search({ gmraw: `in:sent after:${after}` }, { uid: true })) || []
      if (su.length) for await (const m of c.fetch(su, { uid: true, envelope: true, threadId: true, internalDate: true }, { uid: true })) {
        const env = m.envelope || {}, id = msgKey(env.messageId)
        if (id) sent.push({ id, thread: String(m.threadId || ''), at: new Date(m.internalDate || env.date || 0).getTime(), subject: String(env.subject || ''), to: [...(env.to || []), ...(env.cc || []), ...(env.bcc || [])].map(x => String(x.address || '').toLowerCase()) })
      }
      const byThread = new Map(sent.filter(x => x.thread).map(x => [x.thread, x.id])), odd = []
      const bu = sent.length ? ((await c.search({ gmraw: `after:${after} ${BOUNCE}` }, { uid: true })) || []) : []
      if (bu.length) for await (const m of c.fetch(bu, { uid: true, threadId: true }, { uid: true })) {
        const id = byThread.get(String(m.threadId || ''))
        if (id) bounced.add(id); else odd.push(m.uid)
      }
      for (const uid of odd.slice(0, 6)) {
        try {
          const d = await c.download(String(uid), undefined, { uid: true, maxBytes: 300000 })
          if (!d || !d.content) continue
          const chunks = []; for await (const ch of d.content) chunks.push(ch)
          const txt = Buffer.concat(chunks).toString('latin1').toLowerCase()
          for (const x of sent) if (txt.includes(x.id)) bounced.add(x.id)
        } catch (e) { console.error('bounce read', uid, e && e.message) }
      }
      return { sent, bounced }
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
