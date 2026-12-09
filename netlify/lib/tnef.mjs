// Outlook's winmail.dat (TNEF): the files inside it. Some suppliers (Rubinstein) send invoices this way;
// Gmail unpacks it for display, but Morning's expense address gets only winmail.dat and opens no draft.
// Spec: [MS-OXTNEF]. Only what is needed for attachments: their data, and their long file name from the MAPI properties.

const SIG = 0x223e9f78
const A_RENDDATA = 0x9002, A_TITLE = 0x8010, A_DATA = 0x800f, A_ATTACHMENT = 0x9005
const PR_LONG_FILENAME = 0x3707, PR_FILENAME = 0x3704
const FIXED = { 0x0001: 4, 0x0002: 4, 0x0003: 4, 0x0004: 4, 0x0005: 8, 0x0006: 8, 0x0007: 8, 0x000a: 4, 0x000b: 4, 0x0014: 8, 0x0040: 8, 0x0048: 16 }
const pad4 = n => (n + 3) & ~3

export const isTnef = buf => Buffer.isBuffer(buf) && buf.length > 6 && buf.readUInt32LE(0) === SIG

function cstr(b) { const i = b.indexOf(0); return (i < 0 ? b : b.subarray(0, i)).toString('latin1') }

// The attachment's MAPI properties: return the long file name if there is one.
function mapiName(b) {
  let o = 0
  const need = n => { if (o + n > b.length) throw new Error('short') }
  need(4); const count = b.readUInt32LE(o); o += 4
  let long = '', short = ''
  for (let i = 0; i < count && o < b.length; i++) {
    need(4); const type = b.readUInt16LE(o), id = b.readUInt16LE(o + 2); o += 4
    if (id >= 0x8000) { need(20); const kind = b.readUInt32LE(o + 16); o += 20; if (kind === 0) { need(4); o += 4 } else { need(4); const n = b.readUInt32LE(o); o += 4 + pad4(n) } }
    const base = type & 0x0fff, mv = (type & 0x1000) !== 0
    if (FIXED[base] != null) { if (mv) { need(4); const n = b.readUInt32LE(o); o += 4 + n * FIXED[base] } else o += FIXED[base]; continue }
    if (![0x001e, 0x001f, 0x0102, 0x000d].includes(base)) throw new Error('type ' + base)
    need(4); const n = b.readUInt32LE(o); o += 4
    for (let k = 0; k < n; k++) {
      need(4); const len = b.readUInt32LE(o); o += 4; need(len)
      const v = b.subarray(o, o + len); o += pad4(len)
      if (k === 0 && (id === PR_LONG_FILENAME || id === PR_FILENAME)) {
        const s = base === 0x001f ? v.toString('utf16le').replace(/\0+$/, '') : base === 0x001e ? cstr(v) : ''
        if (id === PR_LONG_FILENAME) long = s; else short = s
      }
    }
  }
  return long || short
}

// [{ filename, content }] for each file in the winmail.dat. Stops quietly at anything it cannot read.
export function tnefFiles(buf) {
  if (!isTnef(buf)) return []
  const out = []
  let cur = null, o = 6
  while (o + 9 <= buf.length) {
    const id = buf.readUInt32LE(o + 1) & 0xffff, len = buf.readUInt32LE(o + 5)
    const start = o + 9, end = start + len
    if (end + 2 > buf.length) break
    const data = buf.subarray(start, end)
    if (id === A_RENDDATA) { cur = { filename: '', content: null }; out.push(cur) }
    else if (cur && id === A_TITLE) { if (!cur.filename) cur.filename = cstr(data) }
    else if (cur && id === A_DATA) cur.content = Buffer.from(data)
    else if (cur && id === A_ATTACHMENT) { try { const n = mapiName(data); if (n) cur.filename = n } catch (e) {} }
    o = end + 2
  }
  return out.filter(f => f.content && f.content.length)
}
