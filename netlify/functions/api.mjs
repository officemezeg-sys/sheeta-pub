// Sheeta pub: staff, shifts and time clock API.
// One Netlify function serves every /api/* route. Data lives in Netlify Blobs.
// Roles: mgr (the owner, phone + password), emp (an employee, phone + 4-digit code),
// kiosk (the pub tablet: clock in/out with each employee's code, nothing else).
import { getStore } from '@netlify/blobs'
import crypto from 'node:crypto'

const TZ = 'Asia/Jerusalem'
let _store = null
export function useStore(s) { _store = s } // for local tests
// Netlify gives each invocation its own short-lived Blobs token, so never keep a store from an earlier request.
let _reqStore = null
const store = () => _store || _reqStore || (_reqStore = getStore({ name: 'sheeta-pub', consistency: 'strong' }))
let _wp = null
const wp = async () => _wp || (_wp = (await import('web-push')).default)
let _send = async (sub, body, opts) => (await wp()).sendNotification(sub, body, opts)
export function usePush(fn) { _send = fn } // for local tests
let ORIGIN = 'https://sheeta.app', BG = p => p // set per request
const BGQ = []

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status } }
const bad = (msg, status = 400) => { throw new HttpError(status, msg) }
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

/* ---------- storage ---------- */
async function retry(fn) {
  for (let i = 0; ; i++) {
    try { return await fn() } catch (e) {
      if (e instanceof HttpError || i >= 2 || (e && e.status === 401)) throw e
      console.error('blobs retry', i + 1, e && e.message)
      await new Promise(r => setTimeout(r, 150 * (i + 1) + Math.random() * 150))
    }
  }
}
async function read(key) { const r = await retry(() => store().getWithMetadata(key, { type: 'json' })); return r ? r.data : null }
// Read-modify-write with an etag check, so two phones writing at once never overwrite each other.
// fn returns the new document, or undefined to leave it unchanged. Throwing inside fn aborts.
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

/* ---------- time (Israel) ---------- */
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
function parts(ms) { const o = {}; for (const p of fmt.formatToParts(new Date(ms))) o[p.type] = p.value; return o }
const monthOf = ms => { const p = parts(ms); return p.year + '-' + p.month }
const ymOK = s => /^\d{4}-\d{2}$/.test(String(s || ''))
const dOK = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))
const tOK = s => /^\d{2}:\d{2}$/.test(String(s || ''))
const ymAdd = (ym, n) => { let [y, m] = ym.split('-').map(Number); m += n; while (m > 12) { m -= 12; y++ } while (m < 1) { m += 12; y-- } return y + '-' + String(m).padStart(2, '0') }
function offsetMin(ms) { const s = Math.floor(ms / 1000) * 1000, p = parts(s); return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - s) / 6e4 }
function localToMs(ds, t) {
  const [y, mo, d] = ds.split('-').map(Number), [h, mi] = String(t).split(':').map(Number)
  const g = Date.UTC(y, mo - 1, d, h, mi); let ms = g - offsetMin(g) * 6e4
  const o2 = offsetMin(ms); if (o2 !== offsetMin(g)) ms = g - o2 * 6e4
  return ms
}
const shiftRange = s => { const a = localToMs(s.date, s.start); let b = localToMs(s.date, s.end); if (b <= a) b += 864e5; return [a, b] }
const addDays = (ds, n) => { const [y, m, d] = ds.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, d + n)); return t.toISOString().slice(0, 10) }

/* ---------- auth ---------- */
const rid = () => crypto.randomBytes(5).toString('hex')
const clean = (s, n) => String(s ?? '').trim().slice(0, n)
const hash = (pw, salt, n = 120000) => crypto.pbkdf2Sync(String(pw), salt, n, 32, 'sha256').toString('hex')
const eqHex = (a, b) => !!a && !!b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
const normPhone = p => { let s = String(p || '').replace(/\D/g, ''); if (s.startsWith('972')) s = '0' + s.slice(3); return s }
let _secret = null
async function secret() {
  if (_secret) return _secret
  const s = await read('sys/secret'); if (s && s.k) return (_secret = s.k)
  const k = crypto.randomBytes(32).toString('hex')
  const res = await store().setJSON('sys/secret', { k }, { onlyIfNew: true })
  return (_secret = res.modified ? k : (await read('sys/secret')).k)
}
async function sign(payload) {
  const k = await secret(), body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return body + '.' + crypto.createHmac('sha256', k).update(body).digest('base64url')
}
async function verify(tok) {
  if (!tok || tok.indexOf('.') < 1) return null
  const [body, sig] = tok.split('.'), k = await secret()
  const exp = crypto.createHmac('sha256', k).update(body).digest('base64url')
  if (!sig || sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return null
  let p; try { p = JSON.parse(Buffer.from(body, 'base64url').toString()) } catch { return null }
  return p && p.x > Date.now() ? p : null
}
async function session(req) {
  const p = await verify((req.headers.get('authorization') || '').replace(/^Bearer\s+/i, ''))
  if (!p) return null
  if (p.r === 'mgr' || p.r === 'kiosk') {
    const m = await read('sys/manager'); if (!m) return null
    if (p.r === 'mgr' && p.v !== m.v) return null
    if (p.r === 'kiosk' && p.v !== (m.kv || 1)) return null
    return { r: p.r, name: m.name }
  }
  if (p.r === 'emp') {
    const [staff, auth] = await Promise.all([read('staff'), read('auth')])
    const e = staff && staff[p.e], a = auth && auth[p.e]
    if (!e || e.active === false || !a || a.v !== p.v) return null
    return { r: 'emp', eid: p.e, name: e.name }
  }
  return null
}
async function throttle(key, ok) {
  const k = 'fail/' + key
  if (ok) { await store().delete(k); return }
  const f = await read(k), now = Date.now()
  const n = f && now - (f.t || 0) < 15 * 6e4 ? (f.n || 0) + 1 : 1
  await store().setJSON(k, { n, t: now, until: n >= 5 ? now + 15 * 6e4 : 0 })
}
async function locked(key) { const f = await read('fail/' + key); return !!(f && f.until > Date.now()) }

async function login(b) {
  const phone = normPhone(b.phone), code = String(b.code || '')
  if (phone.length < 9 || !code) bad('חסרים מספר טלפון או קוד')
  if (await locked(phone)) bad('יותר מדי ניסיונות. נסו שוב בעוד רבע שעה', 429)
  const m = await read('sys/manager')
  if (m && m.phone === phone && eqHex(hash(code, m.s), m.h)) {
    await throttle(phone, true)
    return { token: await sign({ r: 'mgr', v: m.v, x: Date.now() + 30 * 864e5 }), r: 'mgr' }
  }
  if (/^\d{4}$/.test(code)) {
    const [staff, auth] = await Promise.all([read('staff'), read('auth')])
    for (const [eid, e] of Object.entries(staff || {})) {
      const a = (auth || {})[eid]
      if (e && e.phone === phone && e.active !== false && a && eqHex(hash(code, a.s, 60000), a.h)) {
        await throttle(phone, true)
        return { token: await sign({ r: 'emp', e: eid, v: a.v, x: Date.now() + 180 * 864e5 }), r: 'emp' }
      }
    }
  }
  await throttle(phone, false)
  bad('מספר הטלפון או הקוד לא נכונים', 401)
}
async function setup(b) {
  const name = clean(b.name, 60), phone = normPhone(b.phone), pw = String(b.password || '')
  if (!name || phone.length < 9) bad('חסרים שם או מספר טלפון')
  if (pw.length < 6) bad('הסיסמה צריכה להיות לפחות 6 תווים')
  const s = crypto.randomBytes(16).toString('hex')
  const res = await store().setJSON('sys/manager', { name, phone, s, h: hash(pw, s), v: 1, kv: 1 }, { onlyIfNew: true })
  if (!res.modified) bad('המערכת כבר הוגדרה. היכנסו עם הטלפון והסיסמה', 409)
  return { token: await sign({ r: 'mgr', v: 1, x: Date.now() + 30 * 864e5 }), r: 'mgr' }
}

/* ---------- read everything a role may see ---------- */
async function state(sess, url) {
  try { await roll() } catch (e) { console.error('roll', e) }
  const now = Date.now(), cur = monthOf(now), prev = ymAdd(cur, -1)
  let m = url.searchParams.get('m'); if (!ymOK(m)) m = cur
  const shM = [...new Set([prev, cur, ymAdd(cur, 1), ymAdd(cur, 2), m])]
  const tM = [...new Set([prev, cur, m])]
  const fixed = ['cfg', 'staff', 'auth', 'pay', 'reqs', 'sys/manager', 'log/' + prev, 'log/' + cur, 'tillsum', 'docs', 'sys/form101meta', 'sys/employer']
  const keys = [...fixed, ...shM.map(k => 'shifts/' + k), ...tM.map(k => 'time/' + k), ...tM.map(k => 'till/' + k)]
  const docs = await Promise.all(keys.map(read))
  const [cfg, staff, auth, pay, reqs, mgr, logP, logC, tillsum, edocs, f101m, empl] = docs.slice(0, fixed.length).map(x => x || {})
  const employer = empl.name ? { name: empl.name, addr: empl.addr || '', phone: empl.phone || '', tik: empl.tik || '' } : null
  const f101tpl = f101m.at ? { name: f101m.name, size: f101m.size, at: f101m.at } : null
  const shifts = {}; docs.slice(fixed.length, fixed.length + shM.length).forEach(d => Object.assign(shifts, d || {}))
  markLead(shifts, cfg)
  const time = {}
  for (const d of docs.slice(fixed.length + shM.length, fixed.length + shM.length + tM.length)) for (const [eid, ps] of Object.entries(d || {})) time[eid] = Object.assign(time[eid] || {}, ps)
  const till = {}; docs.slice(fixed.length + shM.length + tM.length).forEach(d => Object.assign(till, d || {}))
  const pub = {}; for (const [id, e] of Object.entries(staff)) pub[id] = { name: e.name, role: e.role, roles: e.roles || [], active: e.active !== false }
  const me = { r: sess.r, eid: sess.eid || null, name: sess.name }
  if (sess.r === 'kiosk') {
    const open = {}, pin = {}
    for (const [eid, ps] of Object.entries(time)) for (const p of Object.values(ps)) if (p && !p.out) open[eid] = p.in
    for (const id of Object.keys(pub)) pin[id] = !!auth[id]
    const today = {}; for (const [sid, s] of Object.entries(shifts)) if (s && shiftRange(s)[1] > now - 864e5 && shiftRange(s)[0] < now + 864e5) today[sid] = s
    return { me, cfg, staff: pub, shifts: today, open, pin, now }
  }
  const log = Object.assign({}, logP, logC)
  if (sess.r === 'mgr') {
    const hasPin = {}; for (const id of Object.keys(staff)) hasPin[id] = !!auth[id]
    // Documents: only their status here. The details and files are fetched when the manager opens them.
    const docsum = {}; for (const [id, d] of Object.entries(edocs)) docsum[id] = docStatus(d)
    return { me, cfg, tpl: tplOf(cfg), staff, shifts, time, reqs, pay, log, hasPin, till, tillsum, docsum, f101tpl, employer, mgrName: mgr.name, now }
  }
  const myPay = pay[sess.eid] ? { type: pay[sess.eid].type, rate: pay[sess.eid].rate, salary: pay[sess.eid].salary, travel: pay[sess.eid].travel } : null
  // A shift lead sees only the till reports they may still fill in: today and yesterday.
  const myTill = {}
  { const bd = bizDay(now); for (const ds of [bd, addDays(bd, -1)]) if (till[ds] && leadOn(staff[sess.eid], sess.eid, shifts, ds)) myTill[ds] = till[ds] }
  return {
    me, cfg, staff: pub, shifts, log, mgrName: mgr.name, now, till: myTill, mydocs: myDocs(edocs[sess.eid]), f101tpl, employer,
    time: { [sess.eid]: time[sess.eid] || {} }, reqs: { [sess.eid]: reqs[sess.eid] || {} }, pay: myPay ? { [sess.eid]: myPay } : {},
  }
}

/* ---------- manager notifications (Web Push to the installed app) ---------- */
async function vapid() {
  const v = await read('sys/vapid'); if (v && v.pub) return v
  const k = (await wp()).generateVAPIDKeys(), n = { pub: k.publicKey, priv: k.privateKey }
  const res = await store().setJSON('sys/vapid', n, { onlyIfNew: true })
  return res.modified ? n : await read('sys/vapid')
}
export async function notify(payload) { // also used by the deposit reminder (deposit-reminder.mjs)
  const subs = (await read('push')) || {}, ids = Object.keys(subs)
  if (!ids.length) return { sent: 0, failed: 0 }
  const v = await vapid(), gone = []; let sent = 0, failed = 0
  const opts = { TTL: 6 * 3600, urgency: 'high', vapidDetails: { subject: ORIGIN, publicKey: v.pub, privateKey: v.priv } }
  await Promise.all(ids.map(async id => {
    try { await _send(subs[id].sub, JSON.stringify(payload), opts); sent++ }
    catch (e) { failed++; if (e && (e.statusCode === 404 || e.statusCode === 410)) gone.push(id); else console.error('push', e && e.statusCode, e && e.body) }
  }))
  if (gone.length) await mutate('push', d => { for (const id of gone) delete d[id]; return d })
  return { sent, failed }
}
const hmIL = ms => { const p = parts(ms); return p.hour + ':' + p.minute }
const dur = m => Math.floor(m / 60) + ':' + String(Math.round(m % 60)).padStart(2, '0')
async function clockNote(eid, action, p, src) {
  try {
    const staff = (await read('staff')) || {}, name = (staff[eid] && staff[eid].name) || 'עובד'
    let shift = ''
    if (p.sid) { const s = ((await read('shifts/' + String(p.sid).slice(0, 7))) || {})[p.sid]; if (s) shift = s.role + ' ' + s.start + '–' + s.end }
    const where = src === 'kiosk' ? 'בטאבלט' : ''
    const body = action === 'in'
      ? [hmIL(p.in), shift && 'משמרת ' + shift, where].filter(Boolean).join(' · ')
      : [hmIL(p.out), dur((p.out - p.in) / 6e4) + ' שעות', p.tips ? 'טיפים ₪' + p.tips : '', where, p.ed ? 'שעה שתוקנה ידנית' : '', p.note ? '"' + p.note.slice(0, 80) + '"' : ''].filter(Boolean).join(' · ')
    await notify({ title: (action === 'in' ? 'כניסה · ' : 'יציאה · ') + name, body, tag: 'clock-' + eid, url: '/#now' })
  } catch (e) { console.error('notify', e) }
}
async function pushSub(sess, b) {
  const sub = b.sub || {}, ep = String(sub.endpoint || '')
  if (!/^https:\/\//.test(ep) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) bad('המנוי להתראות לא תקין')
  const id = crypto.createHash('sha256').update(ep).digest('hex').slice(0, 20)
  await mutate('push', d => { d[id] = { sub: { endpoint: ep, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) } }, at: Date.now(), ua: clean(b.ua, 120) }; return d })
  return { id }
}
async function pushUnsub(sess, b) {
  const id = crypto.createHash('sha256').update(String(b.endpoint || '')).digest('hex').slice(0, 20)
  await mutate('push', d => { if (!d[id]) return undefined; delete d[id]; return d })
}

/* ---------- clock in / out ---------- */
async function doClock(eid, action, o, src) {
  const staff = (await read('staff')) || {}
  if (!staff[eid] || staff[eid].active === false) bad('העובד לא נמצא', 404)
  const now = Date.now(), cur = monthOf(now), prev = ymAdd(cur, -1)
  const [tc, tp] = await Promise.all([read('time/' + cur), read('time/' + prev)])
  const openIn = d => { for (const [pid, p] of Object.entries((d && d[eid]) || {})) if (p && !p.out) return pid; return null }
  const openPid = openIn(tc) || openIn(tp)
  if (action === 'in') {
    if (openPid) bad('כבר במשמרת', 409)
    let sid = clean(o.sid, 40) || null
    const pid = cur + '.' + rid()
    await mutate('time/' + cur, d => {
      d[eid] = d[eid] || {}
      if (Object.values(d[eid]).some(p => p && !p.out)) bad('כבר במשמרת', 409)
      d[eid][pid] = { in: now, out: null, sid, src, note: '', tips: 0 }
      return d
    })
    if (src !== 'mgr') BG(clockNote(eid, 'in', { in: now, sid }, src))
    return { pid, in: now }
  }
  if (action === 'out') {
    if (!openPid) bad('אין משמרת פתוחה', 409)
    let out = now, done = null
    if (o.out != null && o.out !== '') { out = Math.round(+o.out); if (!isFinite(out)) bad('שעת יציאה לא תקינה') }
    await mutate('time/' + openPid.slice(0, 7), d => {
      const p = d[eid] && d[eid][openPid]
      if (!p || p.out) bad('אין משמרת פתוחה', 409)
      if (out <= p.in && (o.out == null || o.out === '')) out = p.in + 1000
      if (out <= p.in) bad('שעת היציאה לפני שעת הכניסה')
      if (out > now + 5 * 6e4) bad('אי אפשר להחתים יציאה בעתיד')
      p.out = out; p.note = clean(o.note, 600); p.tips = Math.max(0, Math.round(+o.tips || 0))
      p.ed = !!p.ed || Math.abs(out - now) > 10 * 6e4
      done = { ...p }
      return d
    })
    if (src !== 'mgr' && done) BG(clockNote(eid, 'out', done, src))
    return { out }
  }
  bad('פעולה לא מוכרת')
}
async function kioskPunch(sess, b) {
  const eid = clean(b.eid, 40), auth = (await read('auth')) || {}, a = auth[eid]
  if (a) {
    if (await locked('k-' + eid)) bad('יותר מדי ניסיונות. נסו שוב בעוד רבע שעה', 429)
    const ok = /^\d{4}$/.test(String(b.pin || '')) && eqHex(hash(String(b.pin), a.s, 60000), a.h)
    await throttle('k-' + eid, ok)
    if (!ok) bad('הקוד לא נכון', 422)
  }
  return doClock(eid, b.action, b, 'kiosk')
}

/* ---------- weekly template: fixed shifts open for sign-up five weeks ahead ---------- */
const HORIZON = 35
// A row applies from its from date and up to its to date, both optional and inclusive.
// From 1.1.2027 the pub opens Wednesday 19:00–23:30, Thursday 19:00–01:00, Friday 12:00–15:30 and Saturday night
// 19:00–23:30; each has a shift lead and a cook, and Thursday a bartender too (Ben, 21.12.2026). Until then Friday is 11:30–15:30 with a bartender.
const DEFAULT_TPL = [
  { id: 'wed-lead', dow: 3, start: '19:00', end: '23:30', role: 'אחראי משמרת', need: 1, from: '2027-01-01' },
  { id: 'wed-kitchen', dow: 3, start: '19:00', end: '23:30', role: 'מטבח', need: 1, from: '2027-01-01' },
  { id: 'thu-bar', dow: 4, start: '19:00', end: '01:00', role: 'בר', need: 1 },
  { id: 'thu-kitchen', dow: 4, start: '19:00', end: '01:00', role: 'מטבח', need: 1 },
  { id: 'thu-lead', dow: 4, start: '19:00', end: '01:00', role: 'אחראי משמרת', need: 1 },
  { id: 'fri-bar', dow: 5, start: '11:30', end: '15:30', role: 'בר', need: 1, to: '2026-12-31' },
  { id: 'fri-kitchen', dow: 5, start: '11:30', end: '15:30', role: 'מטבח', need: 1, to: '2026-12-31' },
  { id: 'fri-lead', dow: 5, start: '11:30', end: '15:30', role: 'אחראי משמרת', need: 1, to: '2026-12-31' },
  { id: 'fri27-lead', dow: 5, start: '12:00', end: '15:30', role: 'אחראי משמרת', need: 1, from: '2027-01-01' },
  { id: 'fri27-kitchen', dow: 5, start: '12:00', end: '15:30', role: 'מטבח', need: 1, from: '2027-01-01' },
  { id: 'sat-lead', dow: 6, start: '19:00', end: '23:30', role: 'אחראי משמרת', need: 1, from: '2027-01-01' },
  { id: 'sat-kitchen', dow: 6, start: '19:00', end: '23:30', role: 'מטבח', need: 1, from: '2027-01-01' },
]
// Rows added to the template after launch. A template the manager already saved gets each batch once
// (cfg.tplv records which), so a row he later removes does not come back.
// A batch with set changes fields of rows that are already there (v3: Wednesday's bartender is also the shift lead, Ben 9.12.2026),
// and drop removes rows.
// refit moves shifts that are already open, from its from date on: a shift of a row in map gets the hours of the new row
// and keeps whoever signed up; an empty shift of a row in gone is removed, and one with people on it stays for the manager to decide.
// v4: the pub's hours from 1.1.2027 (Ben, 21.12.2026).
const TPL_ADDS = [
  { v: 2, ids: ['wed-bar', 'wed-kitchen'] },
  { v: 3, ids: [], set: { 'wed-bar': { lead: true } } },
  {
    v: 4, ids: ['wed-lead', 'fri27-lead', 'fri27-kitchen', 'sat-lead', 'sat-kitchen'], drop: ['wed-bar'],
    set: { 'wed-kitchen': { end: '23:30' }, 'fri-bar': { to: '2026-12-31' }, 'fri-kitchen': { to: '2026-12-31' }, 'fri-lead': { to: '2026-12-31' } },
    refit: { from: '2027-01-01', map: { 'wed-kitchen': 'wed-kitchen', 'fri-kitchen': 'fri27-kitchen', 'fri-lead': 'fri27-lead' }, gone: ['wed-bar', 'fri-bar'] },
  },
]
const TPL_V = TPL_ADDS[TPL_ADDS.length - 1].v
const tplOf = cfg => (cfg && Array.isArray(cfg.tpl) ? cfg.tpl : DEFAULT_TPL)
// A fixed shift marked lead: whoever works it is also that day's shift lead (closes the till), without the role.
// Read from the template, so changing the mark there applies to shifts already open too.
const leadIds = cfg => new Set(tplOf(cfg).filter(t => t.lead).map(t => t.id))
const markLead = (shifts, cfg) => { const ids = leadIds(cfg); for (const s of Object.values(shifts)) if (s) { if (s.tk && ids.has(s.tk)) s.lead = true; else delete s.lead } }
const onShift = (s, eid) => (s.staff || []).includes(eid) || !!(s.self || {})[eid]
// Is eid the shift lead for business day ds: by role, or by working a lead shift that starts that day.
const leadOn = (e, eid, shifts, ds) => isLead(e) || (!!e && e.active !== false && Object.values(shifts).some(s => s && s.lead && s.date === ds && onShift(s, eid)))
// Returns the ids of rows that were just added, so roll fills their dates even inside the horizon it already covered.
async function migrateTpl() {
  const cfg = (await read('cfg')) || {}
  if ((+cfg.tplv || 1) >= TPL_V) return []
  let added = [], refits = [], tpl = null
  await mutate('cfg', d => {
    d = d || {}
    const v = +d.tplv || 1
    if (v >= TPL_V) { added = []; refits = []; return undefined }
    const due = TPL_ADDS.filter(a => a.v > v)
    const ids = due.flatMap(a => a.ids)
    if (Array.isArray(d.tpl)) {
      const drop = new Set(due.flatMap(a => a.drop || []))
      const have = new Set(d.tpl.map(t => t.id))
      const rows = DEFAULT_TPL.filter(t => ids.includes(t.id) && !have.has(t.id))
      d.tpl = [...d.tpl.filter(t => !drop.has(t.id)), ...rows.map(t => ({ ...t }))]
      added = rows.map(t => t.id)
      for (const a of due) if (a.set) for (const t of d.tpl) if (a.set[t.id]) Object.assign(t, a.set[t.id])
      // By day, and on the same day the earlier dates first, so the settings list reads in order.
      if (due.some(a => a.refit)) d.tpl.sort((x, y) => x.dow - y.dow || (x.from || '').localeCompare(y.from || ''))
    } else added = ids
    refits = due.map(a => a.refit).filter(Boolean)
    tpl = tplOf(d)
    d.tplv = TPL_V
    return d
  })
  for (const r of refits) await refit(r, tpl)
  return added
}
// Moves the template shifts already open from r.from on to the template's new rows (see TPL_ADDS).
async function refit(r, tpl) {
  const today = todayIL(), end = addDays(today, HORIZON + 1), byId = new Map(tpl.map(t => [t.id, t]))
  const first = r.from > today ? r.from : addDays(today, 1), kept = []
  for (let ym = first.slice(0, 7); ym <= end.slice(0, 7); ym = ymAdd(ym, 1)) {
    let k = []
    await mutate('shifts/' + ym, d => {
      let changed = false; k = []
      for (const [sid, s] of Object.entries(d)) {
        if (!s || !s.tk || s.date < first) continue
        const to = r.map[s.tk] && byId.get(r.map[s.tk])
        if (!to && !r.map[s.tk] && !r.gone.includes(s.tk)) continue
        const taken = (s.staff || []).length || Object.keys(s.self || {}).length
        if (to && to.dow === dowOf(s.date) && !(to.from && s.date < to.from) && !(to.to && s.date > to.to)) {
          if (s.tk !== to.id || s.start !== to.start || s.end !== to.end) { Object.assign(s, { tk: to.id, start: to.start, end: to.end }); changed = true }
        } else if (!taken) { delete d[sid]; changed = true }
        else k.push(s)
      }
      return changed ? d : undefined
    })
    kept.push(...k)
  }
  if (kept.length) {
    const staff = (await read('staff')) || {}
    const who = s => [...(s.staff || []), ...Object.keys(s.self || {})].map(id => (staff[id] && staff[id].name) || 'עובד').join(', ')
    kept.sort((a, b) => (a.date + a.start < b.date + b.start ? -1 : 1))
    BG(notify({
      title: 'נרשמו למשמרות שאין בשעות החדשות',
      body: (kept.map(s => s.role + ' ' + dayTxt(s.date) + ' (' + who(s) + ')').join(' · ').slice(0, 300) + '. המשמרות נשארו בסידור, כדי שתחליט מה לעשות איתן'),
      tag: 'tpl-refit', url: '/#roster',
    }).catch(e => console.error('notify', e)))
  }
}
const todayIL = () => { const p = parts(Date.now()); return p.year + '-' + p.month + '-' + p.day }
const dowOf = ds => { const [y, m, d] = ds.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay() }
// Creates the template's shifts up to HORIZON days ahead. Normally runs once a day and only for new dates,
// so a shift the manager deleted (a holiday, say) does not come back. force fills every missing one;
// clean first removes future template shifts that nobody has taken, so a changed template replaces them.
async function roll(force = false, clean = false) {
  const added = await migrateTpl()
  const today = todayIL(), meta = (await read('sys/roll')) || {}
  if (!force && !added.length && meta.day === today) return
  const tpl = tplOf(await read('cfg')), end = addDays(today, HORIZON), upto = meta.upto || ''
  const byMonth = {}
  for (let ds = today; ds <= end; ds = addDays(ds, 1)) (byMonth[ds.slice(0, 7)] = byMonth[ds.slice(0, 7)] || []).push(ds)
  for (const [ym, dates] of Object.entries(byMonth)) {
    await mutate('shifts/' + ym, d => {
      let changed = false
      if (clean) for (const [sid, s] of Object.entries(d)) {
        if (s && s.tk && s.date > today && !(s.staff || []).length && !Object.keys(s.self || {}).length) { delete d[sid]; changed = true }
      }
      for (const ds of dates) {
        const done = !force && !clean && ds <= upto
        const w = dowOf(ds)
        for (const t of tpl) {
          if (t.dow !== w) continue
          if (done && !added.includes(t.id)) continue
          if (t.from && ds < t.from) continue
          if (t.to && ds > t.to) continue
          if (Object.values(d).some(s => s && s.tk === t.id && s.date === ds)) continue
          d[ym + '.' + rid()] = { date: ds, start: t.start, end: t.end, role: t.role, need: t.need || 1, note: '', staff: [], self: {}, tk: t.id }
          changed = true
        }
      }
      return changed ? d : undefined
    })
  }
  await store().setJSON('sys/roll', { day: today, upto: end > upto ? end : upto })
}
async function saveTpl(sess, b) {
  const list = (Array.isArray(b.tpl) ? b.tpl : []).slice(0, 40).map(t => ({
    id: clean(t.id, 20) || rid(), dow: Math.max(0, Math.min(6, Math.round(+t.dow))), start: tOK(t.start) ? t.start : '', end: tOK(t.end) ? t.end : '',
    role: clean(t.role, 40), need: Math.max(1, Math.min(30, Math.round(+t.need || 1))),
    ...(dOK(t.from) ? { from: t.from } : {}),
    ...(dOK(t.to) ? { to: t.to } : {}),
    ...(t.lead ? { lead: true } : {}),
  }))
  if (list.some(t => !t.start || !t.end || !t.role)) bad('בכל שורה צריך יום, שעות ותפקיד')
  if (list.some(t => t.from && t.to && t.to < t.from)) bad('בשורה אחת תאריך הסיום מוקדם מתאריך ההתחלה')
  await mutate('cfg', d => ({ ...d, tpl: list, tplv: TPL_V }))
  await roll(true, true)
}

/* ---------- shifts ---------- */
async function signup(sess, b) {
  const sid = clean(b.sid, 40), ym = sid.slice(0, 7), on = !!b.on, isMgr = sess.r === 'mgr'
  if (!ymOK(ym)) bad('המשמרת לא נמצאה', 404)
  const eid = isMgr ? clean(b.eid, 40) : sess.eid
  const [staff, cfg] = await Promise.all([read('staff'), read('cfg')])
  if (!staff || !staff[eid]) bad('העובד לא נמצא', 404)
  const lockH = cfg && cfg.lockH != null ? +cfg.lockH : 24
  await mutate('shifts/' + ym, d => {
    const s = d[sid]; if (!s) bad('המשמרת לא נמצאה', 404)
    s.staff = s.staff || []; s.self = s.self || {}
    const [a, e] = shiftRange(s), now = Date.now()
    if (isMgr) {
      if (on) { if (!s.staff.includes(eid) && !s.self[eid]) s.staff.push(eid) } else { s.staff = s.staff.filter(x => x !== eid); delete s.self[eid] }
      return d
    }
    if (e < now) bad('המשמרת כבר נגמרה')
    const me = staff[eid], allowed = ((me.roles && me.roles.length) ? me.roles : [me.role]).filter(Boolean)
    if (on && allowed.length && !allowed.includes(s.role)) bad('המשמרת הזו מיועדת ל' + s.role + '. אפשר לבקש מהמנהל להוסיף לך את התפקיד', 403)
    if (on) {
      if (s.staff.includes(eid) || s.self[eid]) return undefined
      const n = new Set([...s.staff, ...Object.keys(s.self)].filter(x => staff[x])).size
      if (n >= (+s.need || 1)) bad('המשמרת כבר מלאה', 409)
      s.self[eid] = now; return d
    }
    if (s.staff.includes(eid) && !s.self[eid]) bad('המנהל שיבץ אותך למשמרת הזו. כדי לבטל צריך לדבר איתו', 403)
    if (a - now < lockH * 36e5) bad('כבר מאוחר מדי לבטל. דברו עם המנהל', 403)
    if (!s.self[eid]) return undefined
    delete s.self[eid]; return d
  })
}
function shiftData(b, staff) {
  if (!dOK(b.date) || !tOK(b.start) || !tOK(b.end)) bad('חסרים תאריך או שעות')
  return {
    date: b.date, start: b.start, end: b.end, role: clean(b.role, 40) || 'בר',
    need: Math.max(1, Math.min(30, Math.round(+b.need || 1))), note: clean(b.note, 200),
    staff: [...new Set((Array.isArray(b.staff) ? b.staff : []).map(x => clean(x, 40)))].filter(x => staff[x]),
  }
}
async function saveShift(sess, b) {
  const staff = (await read('staff')) || {}, data = shiftData(b, staff)
  const sid = clean(b.sid, 40)
  if (sid) {
    const oldYm = sid.slice(0, 7), newYm = data.date.slice(0, 7)
    const keep = new Set(Array.isArray(b.keepSelf) ? b.keepSelf : [])
    let old = null
    await mutate('shifts/' + oldYm, d => {
      old = d[sid]; if (!old) bad('המשמרת לא נמצאה', 404)
      const self = {}; for (const [k, v] of Object.entries(old.self || {})) if (keep.has(k)) self[k] = v
      if (oldYm === newYm) { d[sid] = { ...data, self }; return d }
      old = { ...data, self }; delete d[sid]; return d
    })
    if (oldYm !== newYm) { const nsid = newYm + '.' + rid(); await mutate('shifts/' + newYm, d => { d[nsid] = old; return d }); return { sid: nsid } }
    return { sid }
  }
  const rep = Math.max(0, Math.min(12, Math.round(+b.rep || 0))), byMonth = {}
  for (let i = 0; i <= rep; i++) { const ds = addDays(data.date, 7 * i); (byMonth[ds.slice(0, 7)] = byMonth[ds.slice(0, 7)] || []).push(ds) }
  for (const [ym, dates] of Object.entries(byMonth)) await mutate('shifts/' + ym, d => { for (const ds of dates) d[ym + '.' + rid()] = { ...data, date: ds, self: {} }; return d })
  return { added: rep + 1 }
}
async function delShift(sess, b) {
  const sid = clean(b.sid, 40); if (!ymOK(sid.slice(0, 7))) bad('המשמרת לא נמצאה', 404)
  await mutate('shifts/' + sid.slice(0, 7), d => { if (!d[sid]) return undefined; delete d[sid]; return d })
}

/* ---------- staff and pay ---------- */
async function saveStaff(sess, b) {
  const eid = clean(b.eid, 40) || 'e' + rid(), name = clean(b.name, 60), phone = normPhone(b.phone)
  if (!name) bad('חסר שם')
  if (phone && (phone.length < 9 || phone.length > 10)) bad('מספר הטלפון לא תקין')
  const pin = String(b.pin || '').trim()
  if (pin && !/^\d{4}$/.test(pin)) bad('הקוד צריך להיות 4 ספרות')
  const mgr = await read('sys/manager')
  await mutate('staff', d => {
    if (phone) for (const [id, e] of Object.entries(d)) if (id !== eid && e.phone === phone) bad('מספר הטלפון הזה כבר שייך ל' + e.name, 409)
    const roles = [...new Set((Array.isArray(b.roles) ? b.roles : []).map(r => clean(r, 40)).filter(Boolean))].slice(0, 12)
    const old = d[eid] || {}
    const active = b.active === undefined ? old.active !== false : (b.active !== false && b.active !== '0')
    // since: the first day of work. Sent from the form; a new employee without one starts today.
    const since = dOK(b.since) ? b.since : (old.since || (old.name ? '' : todayIL()))
    d[eid] = { name, role: clean(b.role, 40), roles, phone, active }
    if (since) d[eid].since = since
    if (!active && old.ended) d[eid].ended = old.ended
    return d
  })
  await mutate('pay', d => {
    d[eid] = { type: b.type === 'monthly' ? 'monthly' : 'hourly', rate: Math.max(0, +b.rate || 0), salary: Math.max(0, +b.salary || 0), travel: Math.max(0, +b.travel || 0), notes: clean(b.notes, 2000) }
    return d
  })
  if (pin) {
    const s = crypto.randomBytes(12).toString('hex')
    await mutate('auth', d => { d[eid] = { s, h: hash(pin, s, 60000), v: ((d[eid] && d[eid].v) || 0) + 1 }; return d })
  }
  return { eid, mgrPhone: mgr && mgr.phone === phone }
}
/* ---------- end of employment ---------- */
async function dropFromFuture(eid) {
  const now = Date.now(), cur = monthOf(now); let n = 0
  for (const ym of [cur, ymAdd(cur, 1), ymAdd(cur, 2), ymAdd(cur, 3)]) {
    let k = 0
    await mutate('shifts/' + ym, d => {
      k = 0
      for (const sh of Object.values(d)) {
        if (!sh || shiftRange(sh)[0] <= now) continue
        if ((sh.staff || []).includes(eid) || (sh.self && sh.self[eid])) { sh.staff = (sh.staff || []).filter(x => x !== eid); if (sh.self) delete sh.self[eid]; k++ }
      }
      return k ? d : undefined
    })
    n += k
  }
  return n
}
async function isClockedIn(eid) {
  const cur = monthOf(Date.now()), docs = await Promise.all([read('time/' + cur), read('time/' + ymAdd(cur, -1))])
  return docs.some(d => Object.values((d && d[eid]) || {}).some(p => p && !p.out))
}
// Ends employment: no more sign-in, out of every future shift; hours and pay stay for payroll.
async function endJob(sess, b) {
  const eid = clean(b.eid, 40), staff = (await read('staff')) || {}
  if (!staff[eid]) bad('העובד לא נמצא', 404)
  if (await isClockedIn(eid)) bad(staff[eid].name + ' במשמרת עכשיו. קודם מחתימים יציאה', 409)
  const ended = todayIL()
  await mutate('staff', d => { if (!d[eid]) return undefined; d[eid] = { ...d[eid], active: false, ended }; return d })
  await mutate('auth', d => { if (!d[eid]) return undefined; delete d[eid]; return d })
  return { removed: await dropFromFuture(eid), ended }
}
async function rehire(sess, b) {
  const eid = clean(b.eid, 40)
  await mutate('staff', d => { if (!d[eid]) bad('העובד לא נמצא', 404); const e = { ...d[eid], active: true }; delete e.ended; d[eid] = e; return d })
}
// Full delete, only for someone with no hours on record (an employee added by mistake).
async function delStaff(sess, b) {
  const eid = clean(b.eid, 40), staff = (await read('staff')) || {}
  if (!staff[eid]) bad('העובד לא נמצא', 404)
  const cur = monthOf(Date.now()), months = Array.from({ length: 25 }, (_, i) => ymAdd(cur, 1 - i))
  const docs = await Promise.all(months.map(m => read('time/' + m)))
  if (docs.some(d => d && d[eid] && Object.values(d[eid]).some(Boolean))) bad('יש שעות רשומות על ' + staff[eid].name + ', ולכן אפשר רק לסיים העסקה. ככה השעות והשכר נשמרים', 409)
  await dropFromFuture(eid)
  await dropDocs(eid)
  for (const key of ['staff', 'pay', 'auth', 'reqs']) await mutate(key, d => { if (!d[eid]) return undefined; delete d[eid]; return d })
}

async function myPin(sess, b) {
  const old = String(b.old || ''), nw = String(b.code || '')
  if (!/^\d{4}$/.test(nw)) bad('הקוד החדש צריך להיות 4 ספרות')
  const s = crypto.randomBytes(12).toString('hex'); let v = 0
  await mutate('auth', d => {
    const a = d[sess.eid]; if (!a || !eqHex(hash(old, a.s, 60000), a.h)) bad('הקוד הנוכחי לא נכון', 422)
    v = (a.v || 0) + 1; d[sess.eid] = { s, h: hash(nw, s, 60000), v }; return d
  })
  return { token: await sign({ r: 'emp', e: sess.eid, v, x: Date.now() + 180 * 864e5 }) }
}
async function password(sess, b) {
  const nw = String(b.code || ''); if (nw.length < 6) bad('הסיסמה צריכה להיות לפחות 6 תווים')
  const s = crypto.randomBytes(16).toString('hex'); let v = 0
  await mutate('sys/manager', m => {
    if (!m.h || !eqHex(hash(String(b.old || ''), m.s), m.h)) bad('הסיסמה הנוכחית לא נכונה', 422)
    v = (m.v || 1) + 1; return { ...m, s, h: hash(nw, s), v }
  })
  return { token: await sign({ r: 'mgr', v, x: Date.now() + 30 * 864e5 }) }
}

/* ---------- punches and correction requests ---------- */
async function savePunch(sess, b) {
  const eid = clean(b.eid, 40), staff = (await read('staff')) || {}
  if (!staff[eid]) bad('העובד לא נמצא', 404)
  const inT = Math.round(+b.in), outT = b.out == null || b.out === '' ? null : Math.round(+b.out)
  if (!isFinite(inT) || (outT !== null && (!isFinite(outT) || outT <= inT))) bad('השעות לא תקינות')
  if (outT !== null && outT - inT > 24 * 36e5) bad('משמרת לא יכולה להיות ארוכה מ־24 שעות')
  const ym = monthOf(inT); let pid = clean(b.pid, 40), prevData = {}
  if (pid && pid.slice(0, 7) !== ym) {
    await mutate('time/' + pid.slice(0, 7), d => { if (!d[eid] || !d[eid][pid]) return undefined; prevData = d[eid][pid]; delete d[eid][pid]; return d })
    pid = ''
  }
  if (!pid) pid = ym + '.' + rid()
  await mutate('time/' + ym, d => {
    d[eid] = d[eid] || {}
    const old = d[eid][pid] || prevData
    if (outT === null && Object.entries(d[eid]).some(([k, p]) => k !== pid && p && !p.out)) bad('לעובד כבר יש משמרת פתוחה', 409)
    d[eid][pid] = { in: inT, out: outT, sid: old.sid || null, src: old.src || 'mgr', note: clean(b.note, 600), tips: Math.max(0, Math.round(+b.tips || 0)), ed: true }
    return d
  })
  return { pid }
}
async function delPunch(sess, b) {
  const eid = clean(b.eid, 40), pid = clean(b.pid, 40)
  await mutate('time/' + pid.slice(0, 7), d => { if (!d[eid] || !d[eid][pid]) return undefined; delete d[eid][pid]; return d })
}
async function request(sess, b) {
  const eid = sess.r === 'mgr' ? clean(b.eid, 40) : sess.eid
  if (!dOK(b.d) || !tOK(b.a) || !tOK(b.b)) bad('חסרים תאריך או שעות')
  const old = Date.now() - 60 * 864e5
  await mutate('reqs', d => {
    const list = d[eid] = d[eid] || {}
    for (const [k, r] of Object.entries(list)) if (r && r.st !== 'open' && r.at < old) delete list[k]
    if (Object.values(list).filter(r => r && r.st === 'open').length >= 10) bad('יש כבר 10 בקשות פתוחות')
    list[rid()] = { d: b.d, a: b.a, b: b.b, note: clean(b.note, 200), at: Date.now(), st: 'open' }
    return d
  })
}
async function decide(sess, b) {
  const eid = clean(b.eid, 40), r = clean(b.rid, 40), ok = !!b.ok
  let req = null
  await mutate('reqs', d => { req = d[eid] && d[eid][r]; if (!req || req.st !== 'open') bad('הבקשה כבר טופלה', 409); req.st = ok ? 'ok' : 'no'; return d })
  if (ok) {
    const inT = localToMs(req.d, req.a); let outT = localToMs(req.d, req.b); if (outT <= inT) outT += 864e5
    const ym = monthOf(inT), pid = ym + '.' + rid()
    await mutate('time/' + ym, d => { d[eid] = d[eid] || {}; d[eid][pid] = { in: inT, out: outT, sid: null, src: 'req', note: req.note || '', tips: 0, ed: true }; return d })
  }
}

/* ---------- board ---------- */
const CATS = ['כללי', 'מלאי', 'תקלה', 'לקוחות', 'משמרת']
async function post(sess, b) {
  const t = clean(b.t, 1000); if (!t) bad('ההודעה ריקה')
  const now = Date.now(), ym = monthOf(now), id = ym + '.' + rid()
  await mutate('log/' + ym, d => { d[id] = { t, cat: CATS.includes(b.cat) ? b.cat : 'כללי', at: now, eid: sess.r === 'emp' ? sess.eid : null, mgr: sess.r === 'mgr', pin: false }; return d })
}
async function postPin(sess, b) {
  const id = clean(b.id, 40)
  await mutate('log/' + id.slice(0, 7), d => { if (!d[id]) return undefined; d[id].pin = !d[id].pin; return d })
}
async function postDel(sess, b) {
  const id = clean(b.id, 40)
  await mutate('log/' + id.slice(0, 7), d => {
    const p = d[id]; if (!p) return undefined
    if (sess.r !== 'mgr' && p.eid !== sess.eid) bad('אפשר למחוק רק הודעות שלך', 403)
    delete d[id]; return d
  })
}

/* ---------- end of day: the till report the shift lead files ---------- */
// One line per work day: the till total and how many people came. Ben asked to keep it to that (6.12.2026).
const LEAD = 'אחראי משמרת'
const isLead = e => !!e && e.active !== false && (e.role === LEAD || (Array.isArray(e.roles) && e.roles.includes(LEAD)))
// The business day: a night shift that ends after midnight belongs to the day it started, so until 06:00 it is still yesterday.
const bizDay = ms => { const p = parts(ms), ds = p.year + '-' + p.month + '-' + p.day; return +p.hour < 6 ? addDays(ds, -1) : ds }
const num = v => (v === '' || v == null || !isFinite(+v)) ? null : Math.max(0, Math.min(1e7, Math.round(+v * 100) / 100))
const ils = n => (n < 0 ? '−' : '') + '₪' + Math.round(Math.abs(n)).toLocaleString('he-IL')
const DOWS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳']
const dayTxt = ds => 'יום ' + DOWS[dowOf(ds)] + ' ' + (+ds.slice(8)) + '.' + (+ds.slice(5, 7))
// Month totals in one small doc, so the till screen can chart every month without reading them all.
async function tillSum(ym) {
  const d = (await read('till/' + ym)) || {}, o = { total: 0, guests: 0, days: 0 }
  for (const r of Object.values(d)) { o.total += +r.total || 0; o.guests += +r.guests || 0; o.days++ }
  o.total = Math.round(o.total * 100) / 100
  await mutate('tillsum', x => { if (o.days) x[ym] = o; else delete x[ym]; return x })
}
async function saveTill(sess, b) {
  const ds = String(b.date || '')
  if (!dOK(ds)) bad('חסר תאריך')
  const bd = bizDay(Date.now())
  if (ds > bd) bad('אי אפשר לסגור קופה ליום שעוד לא התחיל')
  const staff = (await read('staff')) || {}
  if (sess.r === 'emp') {
    if (ds !== bd && ds !== addDays(bd, -1)) bad('אפשר להזין רק את היום או את אתמול. ימים קודמים מזין המנהל', 403)
    let ok = isLead(staff[sess.eid])
    if (!ok) { const [cfg, sh] = await Promise.all([read('cfg'), read('shifts/' + ds.slice(0, 7))]); const d = sh || {}; markLead(d, cfg); ok = leadOn(staff[sess.eid], sess.eid, d, ds) }
    if (!ok) bad('את סגירת הקופה מזינים אחראי המשמרת או המנהל', 403)
  }
  const guests = Math.max(0, Math.min(5000, Math.round(+b.guests || 0))), total = num(b.total) || 0
  if (!total) bad('חסר סכום הקופה')
  const now = Date.now(), ym = ds.slice(0, 7); let rec = null, isNew = false
  await mutate('till/' + ym, d => {
    const old = d[ds] || null
    isNew = !old
    rec = { date: ds, guests, total, by: old ? old.by : (sess.r === 'emp' ? sess.eid : null), at: old ? old.at : now }
    if (old) { rec.upd = now; rec.updBy = sess.r === 'emp' ? sess.eid : 'mgr' }
    d[ds] = rec
    return d
  })
  await tillSum(ym)
  if (sess.r === 'emp') BG(tillNote(rec, (staff[sess.eid] || {}).name || '', isNew))
  return { date: ds, total: rec.total, guests: rec.guests }
}
async function tillNote(r, name, isNew) {
  try {
    const body = [ils(r.total), r.guests ? r.guests + ' אנשים' : '', r.guests ? ils(r.total / r.guests) + ' לאדם' : '',
      name ? (isNew ? 'נסגרה ע״י ' : 'עודכנה ע״י ') + name : ''].filter(Boolean).join(' · ')
    await notify({ title: 'סגירת קופה · ' + dayTxt(r.date), body, tag: 'till-' + r.date, url: '/#till' })
  } catch (e) { console.error('notify till', e) }
}
// Pub sales for the management app's accountant report: each day's till closing, and the worked days that have none.
// A worked day is a business day on which someone outside the brewery roles clocked in (as on the pub's own till screen).
// A day counts as missing once it is over (06:00 the next morning), from the day till closings began.
const BREW = ['מבשלה', 'אריזה'], TILL_FROM = '2026-12-06'
export async function pubSales(from, to) {
  const bd = bizDay(Date.now())
  if (!dOK(to) || to > bd) to = bd
  if (!dOK(from) || from > to) from = to
  const months = []; for (let m = from.slice(0, 7); m <= to.slice(0, 7) && months.length < 36; m = ymAdd(m, 1)) months.push(m)
  const [staff, tills, times] = await Promise.all([
    read('staff'), Promise.all(months.map(m => read('till/' + m))),
    Promise.all([...months, ymAdd(months[months.length - 1], 1)].map(m => read('time/' + m))), // a night punch is filed by its clock-in month
  ])
  const days = []
  for (const d of tills) for (const r of Object.values(d || {})) if (r && dOK(r.date) && r.date >= from && r.date <= to) days.push({ date: r.date, total: +r.total || 0, guests: +r.guests || 0, at: r.at || 0 })
  const st = staff || {}, worked = new Set()
  for (const d of times) for (const [eid, ps] of Object.entries(d || {})) {
    const e = st[eid]; if (!e || BREW.includes(String(e.role || ''))) continue
    for (const p of Object.values(ps || {})) if (p && p.in) { const ds = bizDay(p.in); if (ds >= from && ds <= to) worked.add(ds) }
  }
  const have = new Set(days.map(x => x.date))
  const missing = [...worked].filter(ds => ds >= TILL_FROM && ds < bd && !have.has(ds)).sort()
  return { from, to, tillFrom: TILL_FROM, days: days.sort((a, b) => (a.date < b.date ? -1 : 1)), missing }
}
async function delTill(sess, b) {
  const ds = String(b.date || ''); if (!dOK(ds)) bad('חסר תאריך')
  await mutate('till/' + ds.slice(0, 7), d => { if (!d[ds]) return undefined; delete d[ds]; return d })
  await tillSum(ds.slice(0, 7))
}

/* ---------- employee documents for payroll: personal details, bank account, ID photo, the signed Form 101 ---------- */
// The employee fills these in and uploads; only the manager reads them back in full. The employee's own view
// shows the last digits of the ID number and of the account, so a borrowed phone or a guessed code reveals little.
// 'docs' holds the details and the list of files; each file is a binary blob at docf/<eid>/<fid>.
const DOC_MAX = 4 * 1024 * 1024
const DOC_KINDS = { id: 4, f101: 6 } // how many files of each kind an employee may keep
const yearIL = () => +parts(Date.now()).year
const idOK = s => {
  s = String(s || '').replace(/\D/g, ''); if (s.length < 5 || s.length > 9) return false
  s = s.padStart(9, '0'); let t = 0
  for (let i = 0; i < 9; i++) { let d = +s[i] * (i % 2 + 1); if (d > 9) d -= 9; t += d }
  return t % 10 === 0
}
const tail = (s, n = 3) => (s ? '•'.repeat(Math.max(0, String(s).length - n)) + String(s).slice(-n) : '')
function docStatus(d) {
  d = d || {}; const p = d.p || {}, b = d.bank || {}, f = d.files || {}, y = yearIL()
  return {
    p: !!(p.first && p.last && p.idn && p.dob && p.street && p.city),
    bank: !!(b.bank && b.branch && b.acct && b.holder),
    id: (f.id || []).length,
    f101: (f.f101 || []).filter(x => x.y === y).length,
    f101y: Math.max(0, ...(f.f101 || []).map(x => x.y || 0)),
    chAt: b.chAt || 0, chBy: b.chBy || '',
  }
}
const docDone = s => !!(s && s.p && s.bank && s.id && s.f101)
function myDocs(d) {
  d = d || {}; const p = d.p || {}, b = d.bank || {}, f = d.files || {}
  const files = k => (f[k] || []).map(x => ({ fid: x.fid, name: x.name, size: x.size, at: x.at, y: x.y }))
  return {
    p: { first: p.first || '', last: p.last || '', idn: tail(p.idn), dob: p.dob || '', street: p.street || '', city: p.city || '', email: p.email || '' },
    bank: { bank: b.bank || '', bname: b.bname || '', branch: b.branch || '', acct: tail(b.acct), holder: b.holder || '' },
    files: { id: files('id'), f101: files('f101') }, st: docStatus(d),
  }
}
function sniff(b) {
  const s = (a, z) => b.subarray(a, z).toString('latin1')
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (s(0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png'
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'image/webp'
  if (s(0, 5) === '%PDF-') return 'application/pdf'
  if (s(4, 8) === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(s(8, 12))) return 'image/heic'
  return null
}
async function readUpload(req) {
  if ((+req.headers.get('content-length') || 0) > DOC_MAX) bad('הקובץ גדול מדי. אפשר עד 4MB', 413)
  const ab = await req.arrayBuffer()
  if (!ab.byteLength) bad('הקובץ ריק')
  if (ab.byteLength > DOC_MAX) bad('הקובץ גדול מדי. אפשר עד 4MB', 413)
  const buf = Buffer.from(ab), type = sniff(buf)
  if (!type) bad('אפשר להעלות רק תמונה או קובץ PDF', 415)
  return { ab, buf, type }
}
const fileName = (s, def) => clean(s, 80).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '') || def
const docEid = (sess, v, staff) => { const eid = sess.r === 'mgr' ? clean(v, 40) : sess.eid; if (!staff[eid]) bad('העובד לא נמצא', 404); return eid }
async function docNote(eid, name, before, after, bankChanged) {
  try {
    if (bankChanged) await notify({ title: 'פרטי חשבון הבנק שונו', body: name + ' עדכן/ה את חשבון הבנק לתלוש. כדאי לוודא שזה באמת הוא/היא לפני המשכורת', tag: 'bank-' + eid, url: '/#team' })
    if (!docDone(before) && docDone(after)) await notify({ title: 'המסמכים לתלוש הושלמו', body: name + ' מילא/ה פרטים אישיים וחשבון בנק, והעלה/תה צילום תעודת זהות וטופס 101 לשנת ' + yearIL(), tag: 'docs-' + eid, url: '/#team' })
  } catch (e) { console.error('notify docs', e) }
}
async function saveDocs(sess, b) {
  const staff = (await read('staff')) || {}, eid = docEid(sess, b.eid, staff)
  const by = sess.r === 'mgr' ? 'mgr' : 'emp', now = Date.now()
  let before = null, after = null, bankChanged = false
  await mutate('docs', d => {
    const cur = d[eid] || {}; before = docStatus(cur)
    if (b.sec === 'p') {
      const o = cur.p || {}, idRaw = String(b.idn || '').replace(/\D/g, '')
      const p = { first: clean(b.first, 40), last: clean(b.last, 40), idn: idRaw || o.idn || '', dob: dOK(b.dob) ? b.dob : '', street: clean(b.street, 80), city: clean(b.city, 40), email: clean(b.email, 80).toLowerCase() }
      if (!p.first || !p.last) bad('חסרים שם פרטי ושם משפחה')
      if (!p.idn) bad('חסר מספר תעודת זהות')
      if (idRaw && !idOK(idRaw)) bad('מספר תעודת הזהות לא תקין. בודקים שכל 9 הספרות נכונות, כולל ספרת הביקורת')
      p.idn = p.idn.padStart(9, '0')
      if (!p.dob) bad('חסר תאריך לידה')
      const age = (now - Date.parse(p.dob)) / (365.25 * 864e5)
      if (!(age > 13 && age < 100)) bad('תאריך הלידה לא נראה נכון')
      if (!p.street || !p.city) bad('חסרה כתובת: רחוב ומספר בית, ועיר')
      if (p.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(p.email)) bad('כתובת האימייל לא תקינה')
      cur.p = { ...p, at: now, by }
    } else if (b.sec === 'bank') {
      const o = cur.bank || {}, acctRaw = String(b.acct || '').replace(/\D/g, '')
      const nb = { bank: String(b.bank || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 3), bname: clean(b.bname, 40), branch: String(b.branch || '').replace(/\D/g, ''), acct: acctRaw || o.acct || '', holder: clean(b.holder, 80) }
      if (!nb.bank) bad('חסר הבנק')
      if (!nb.branch || nb.branch.length > 3) bad('מספר הסניף לא תקין. הוא עד 3 ספרות')
      if (!nb.acct) bad('חסר מספר חשבון')
      if (acctRaw && (acctRaw.length < 4 || acctRaw.length > 13)) bad('מספר החשבון לא תקין')
      if (!nb.holder) bad('חסר שם בעל החשבון')
      const changed = !!o.acct && (o.acct !== nb.acct || o.bank !== nb.bank || o.branch !== nb.branch)
      cur.bank = { ...nb, at: now, by }
      if (changed) { cur.bank.chAt = now; cur.bank.chBy = by; cur.bank.prev = { bank: o.bank, bname: o.bname || '', branch: o.branch, acct: tail(o.acct), at: o.at || 0 } }
      else for (const k of ['chAt', 'chBy', 'prev']) if (o[k]) cur.bank[k] = o[k]
      bankChanged = changed && by === 'emp'
    } else bad('לא ברור מה לשמור')
    cur.at = now; d[eid] = cur; after = docStatus(cur)
    return d
  })
  if (by === 'emp') BG(docNote(eid, staff[eid].name, before, after, bankChanged))
  return { st: after }
}
async function docUpload(sess, req, url) {
  const staff = (await read('staff')) || {}, eid = docEid(sess, url.searchParams.get('eid'), staff)
  const k = url.searchParams.get('k'); if (!DOC_KINDS[k]) bad('סוג המסמך לא ידוע')
  const y0 = yearIL(), y = k === 'f101' ? (Math.round(+url.searchParams.get('y')) || y0) : 0
  if (k === 'f101' && (y < y0 - 1 || y > y0 + 1)) bad('שנת המס לא תקינה')
  const cur = ((await read('docs')) || {})[eid] || {}
  if (((cur.files || {})[k] || []).length >= DOC_KINDS[k]) bad('יש כבר ' + DOC_KINDS[k] + ' קבצים כאן. מוחקים קובץ ישן ומעלים שוב', 409)
  const { ab, buf, type } = await readUpload(req)
  const fid = crypto.randomBytes(8).toString('hex'), now = Date.now(), by = sess.r === 'mgr' ? 'mgr' : 'emp'
  const name = fileName(url.searchParams.get('name'), k === 'id' ? 'תעודת זהות' : 'טופס 101')
  const key = 'docf/' + eid + '/' + fid
  await retry(() => store().set(key, ab, { metadata: { type, name } }))
  let before = null, after = null
  try {
    await mutate('docs', d => {
      const c = d[eid] || {}; before = docStatus(c)
      c.files = c.files || {}; const L = c.files[k] = c.files[k] || []
      if (L.length >= DOC_KINDS[k]) bad('יש כבר ' + DOC_KINDS[k] + ' קבצים כאן. מוחקים קובץ ישן ומעלים שוב', 409)
      const m = { fid, name, type, size: buf.length, at: now, by }; if (y) m.y = y
      L.push(m); c.at = now; d[eid] = c; after = docStatus(c)
      return d
    })
  } catch (e) { await store().delete(key).catch(() => {}); throw e }
  if (by === 'emp') BG(docNote(eid, staff[eid].name, before, after, false))
  return { fid, st: after }
}
async function docDel(sess, b) {
  const staff = (await read('staff')) || {}, eid = docEid(sess, b.eid, staff), k = String(b.k || ''), fid = clean(b.fid, 40)
  if (!DOC_KINDS[k]) bad('סוג המסמך לא ידוע')
  let hit = false, st = null
  await mutate('docs', d => {
    const c = d[eid], L = c && c.files && c.files[k]; if (!L) return undefined
    const i = L.findIndex(x => x.fid === fid); if (i < 0) return undefined
    L.splice(i, 1); hit = true; c.at = Date.now(); st = docStatus(c); return d
  })
  if (!hit) bad('הקובץ כבר נמחק', 404)
  await retry(() => store().delete('docf/' + eid + '/' + fid))
  return { st }
}
async function docsFull(url) {
  const eid = clean(url.searchParams.get('eid'), 40), d = ((await read('docs')) || {})[eid] || {}
  return { eid, docs: d, st: docStatus(d) }
}
async function sendFile(key, def) {
  const r = await retry(() => store().getWithMetadata(key, { type: 'arrayBuffer' }))
  if (!r || !r.data) bad('הקובץ לא נמצא', 404)
  const m = r.metadata || {}
  return new Response(r.data, { headers: {
    'content-type': m.type || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-disposition': "inline; filename*=UTF-8''" + encodeURIComponent(m.name || def),
  } })
}
function docGet(url) {
  const eid = String(url.searchParams.get('eid') || ''), fid = String(url.searchParams.get('fid') || '')
  if (!/^[\w-]{1,40}$/.test(eid) || !/^[a-f0-9]{8,40}$/.test(fid)) bad('הקובץ לא נמצא', 404)
  return sendFile('docf/' + eid + '/' + fid, 'file')
}
// Form 101 itself: the manager may upload a copy with the employer's part already filled in.
// Without one the employees get a link to the official form on the Tax Authority site.
async function tplUpload(req, url) {
  const { ab, buf, type } = await readUpload(req)
  if (type !== 'application/pdf') bad('מעלים כאן את הטופס כקובץ PDF', 415)
  const name = fileName(url.searchParams.get('name'), 'טופס 101.pdf')
  await retry(() => store().set('sys/form101', ab, { metadata: { type, name } }))
  const meta = { name, size: buf.length, at: Date.now() }
  await store().setJSON('sys/form101meta', meta)
  return meta
}
// The employer's part of Form 101 (section A), shown to every employee next to the form.
async function saveEmployer(sess, b) {
  const e = { name: clean(b.name, 80), addr: clean(b.addr, 120), phone: clean(b.phone, 30), tik: String(b.tik || '').replace(/\D/g, '').slice(0, 12), at: Date.now() }
  if (!e.name) bad('חסר שם המעסיק')
  await store().setJSON('sys/employer', e)
  return e
}
async function tplDel() { await store().delete('sys/form101'); await store().delete('sys/form101meta') }
async function dropDocs(eid) {
  const d = ((await read('docs')) || {})[eid]; if (!d) return
  for (const L of Object.values(d.files || {})) for (const f of L || []) await store().delete('docf/' + eid + '/' + f.fid).catch(() => {})
  await mutate('docs', x => { if (!x[eid]) return undefined; delete x[eid]; return x })
}

/* ---------- settings and tablet ---------- */
async function saveCfg(sess, b) {
  const n = (v, d, lo, hi) => { v = parseFloat(v); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d }
  const roles = [...new Set((Array.isArray(b.roles) ? b.roles : []).map(r => clean(r, 40)).filter(Boolean))].slice(0, 30)
  if (!roles.length) bad('צריך לפחות תפקיד אחד')
  await mutate('cfg', d => ({
    ...d, roles, day: n(b.day, 8.6, 4, 12), night: n(b.night, 7, 4, 12), brk: n(b.brk, 0, 0, 90), lockH: n(b.lockH, 24, 0, 168),
    sbOn: !!b.sbOn, sbFrom: tOK(b.sbFrom) ? b.sbFrom : '17:00', sbTo: tOK(b.sbTo) ? b.sbTo : '19:00',
  }))
}
async function kioskStart() { const m = await read('sys/manager'); return { token: await sign({ r: 'kiosk', v: m.kv || 1, x: Date.now() + 400 * 864e5 }) } }
async function kioskRevoke() { await mutate('sys/manager', m => ({ ...m, kv: (m.kv || 1) + 1 })) }

/* ---------- pay by main role, read by Claude through a connector (MCP, read-only) ---------- */
// The same rules as the app's own pay screen (calc and month in public/index.html), in Israel time:
// clocked minutes, overtime after the regular day (night shift: shorter day), 125% for two hours then 150%,
// +50% inside the Shabbat window, a break off shifts over 6 hours, or the monthly salary; travel per day worked.
const PAY_DEF = { day: 8.6, night: 7, brk: 0, sbOn: true, sbFrom: '17:00', sbTo: '19:00' }
const offAt = ms => { const p = parts(ms); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000 }
function payCalc(p, c, now) {
  const end = p.out || now, tot = Math.max(0, Math.min(1440, Math.round((end - p.in) / 6e4)))
  const o1 = offAt(p.in), o2 = offAt(p.in + tot * 6e4), same = o1 === o2
  let night = 0; const sb = new Uint8Array(tot)
  for (let i = 0; i < tot; i++) {
    const t = p.in + i * 6e4, d = new Date(t + (same ? o1 : offAt(t))), h = d.getUTCHours(), w = d.getUTCDay()
    if (h >= 22 || h < 6) night++
    if (c.sbOn) {
      const hm = String(h).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0')
      if ((w === 5 && hm >= c.sbFrom) || (w === 6 && hm < c.sbTo)) sb[i] = 1
    }
  }
  const work = Math.max(0, tot - (c.brk > 0 && tot > 360 ? c.brk : 0)), thr = Math.round((night >= 120 ? c.night : c.day) * 60)
  let w = 0
  for (let i = 0; i < work; i++) { let m = i < thr ? 1 : i < thr + 120 ? 1.25 : 1.5; if (sb[i]) m += 0.5; w += m }
  return { min: work, w }
}
// role null: every employee, each row with the main role.
export async function payByRole(role, from, to) {
  const now = Date.now(), cur = monthOf(now)
  if (!ymOK(to) || to > cur) to = cur
  if (!ymOK(from)) from = ymAdd(to, -2)
  if (from > to) from = to
  const months = []; for (let m = from; m <= to && months.length < 24; m = ymAdd(m, 1)) months.push(m)
  const [cfg, staff, pay] = (await Promise.all(['cfg', 'staff', 'pay'].map(read))).map(x => x || {})
  const c = { ...PAY_DEF, ...cfg }
  const ids = Object.keys(staff).filter(id => staff[id] && (role === null || String(staff[id].role || '') === role))
  const byE = {}
  if (ids.length) {
    const docs = await Promise.all([...months, ymAdd(months[months.length - 1], 1)].map(m => read('time/' + m)))
    for (const d of docs) for (const [eid, ps] of Object.entries(d || {})) {
      if (!ids.includes(eid)) continue
      for (const [pid, p] of Object.entries(ps || {})) if (p && p.in) (byE[eid] = byE[eid] || new Map()).set(pid, p)
    }
  }
  const r2 = v => Math.round(v * 100) / 100, rows = []
  for (const ym of months) for (const id of ids) {
    const e = staff[id], pr = pay[id] || {}, monthly = pr.type === 'monthly'
    const ps = [...(byE[id] || new Map()).values()].filter(p => monthOf(p.in) === ym)
    const since = String(e.since || '').slice(0, 7), ended = String(e.ended || '').slice(0, 7)
    // A monthly salary counts in each month from the first day of work to the end of employment;
    // without a first day, only this month (and any month with clocked hours).
    const employed = since ? since <= ym && (!ended || ended >= ym) : (e.active !== false && ym === cur)
    if (!ps.length && !(monthly && employed)) continue
    let min = 0, w = 0; const days = new Set()
    for (const p of ps) { const k = payCalc(p, c, now); min += k.min; w += k.w; const q = parts(p.in); days.add(q.year + q.month + q.day) }
    const wage = monthly ? (+pr.salary || 0) : (+pr.rate || 0) * w / 60, travel = (+pr.travel || 0) * days.size
    rows.push({ month: ym, employee: String(e.name || ''), ...(role === null ? { role: String(e.role || '') } : {}), pay_type: monthly ? 'monthly' : 'hourly', shifts: ps.length, hours: r2(min / 60), wage: r2(wage), travel: r2(travel), total: r2(wage + travel) })
  }
  return { role, from: months[0], to: months[months.length - 1], updated_at: new Date(now).toISOString(), basis: 'gross pay before employer costs, as on the app pay screen', rows }
}

// Pub sales per business day with that day's pub labor, the same numbers as the manager's till screen (dayLabor in
// public/index.html): hourly pay and travel of everyone who clocked in, without the brewery roles. Totals only, no names.
export async function pubByDay(from, to) {
  const now = Date.now(), bd = bizDay(now)
  if (!dOK(to) || to > bd) to = bd
  if (!dOK(from)) from = addDays(to, -90)
  const sales = await pubSales(from, to)
  from = sales.from; to = sales.to
  const months = []; for (let m = from.slice(0, 7); m <= to.slice(0, 7) && months.length < 36; m = ymAdd(m, 1)) months.push(m)
  const [cfg, staff, pay, ...times] = (await Promise.all(['cfg', 'staff', 'pay', ...[...months, ymAdd(months[months.length - 1], 1)].map(m => 'time/' + m)].map(read))).map(x => x || {})
  const c = { ...PAY_DEF, ...cfg }, labor = {}, seen = new Set()
  for (const d of times) for (const [eid, ps] of Object.entries(d)) {
    const e = staff[eid]; if (!e || BREW.includes(String(e.role || ''))) continue
    const pr = pay[eid] || {}
    for (const [pid, p] of Object.entries(ps || {})) {
      if (!p || !p.in || seen.has(eid + '/' + pid)) continue
      const ds = bizDay(p.in); if (ds < from || ds > to) continue
      seen.add(eid + '/' + pid)
      const o = labor[ds] = labor[ds] || { min: 0, cost: 0, ppl: new Set() }, k = payCalc(p, c, now)
      o.min += k.min
      if (pr.type !== 'monthly') o.cost += (+pr.rate || 0) * k.w / 60
      if (!o.ppl.has(eid)) { o.ppl.add(eid); o.cost += +pr.travel || 0 }
    }
  }
  const r2 = v => Math.round(v * 100) / 100, till = {}
  for (const x of sales.days) till[x.date] = x
  const rows = [...new Set([...Object.keys(till), ...Object.keys(labor)])].sort().map(ds => {
    const t = till[ds], l = labor[ds]
    return { date: ds, weekday: DOWS[dowOf(ds)], total: t ? t.total : null, guests: t ? t.guests : null, staff: l ? l.ppl.size : 0, staff_hours: l ? r2(l.min / 60) : 0, staff_cost: l ? r2(l.cost) : 0 }
  })
  return { from, to, updated_at: new Date(now).toISOString(), closings_since: TILL_FROM, basis: 'till total as typed in the closing form; staff cost is gross pay and travel of hourly pub staff, before employer costs', days: rows, missing_closings: sales.missing }
}

const MCP_PROTO = ['2025-06-18', '2025-03-26', '2024-11-05']
async function mcpKey(make) {
  const m = await read('sys/mcp'); if (m && m.key) return m.key
  if (!make) return null
  const key = crypto.randomBytes(24).toString('hex')
  const res = await store().setJSON('sys/mcp', { key, at: Date.now() }, { onlyIfNew: true })
  return res.modified ? key : ((await read('sys/mcp')) || {}).key
}
async function mcpNewKey() { const key = crypto.randomBytes(24).toString('hex'); await store().setJSON('sys/mcp', { key, at: Date.now() }); return key }
const sameKey = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y) }
const MCP_TOOLS = [{
  name: 'payroll_by_role',
  title: 'שכר לפי תפקיד',
  description: 'Read-only. Monthly gross pay (wage plus travel, before employer costs) of the Sheeta pub app employees whose main role is the given role, worked out with the same rules as the app pay screen: clocked hours with overtime and Shabbat rates, or the monthly salary. One row per employee per month: month, employee, pay_type, shifts, hours, wage, travel, total.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      role: { type: 'string', description: 'Main role as written in the app. Default: מבשלה' },
      from: { type: 'string', pattern: '^\\d{4}-\\d{2}$', description: 'First month, YYYY-MM. Default: two months before the last one' },
      to: { type: 'string', pattern: '^\\d{4}-\\d{2}$', description: 'Last month, YYYY-MM. Default and latest: this month' },
    },
  },
  annotations: { title: 'שכר לפי תפקיד', readOnlyHint: true, openWorldHint: false },
}, {
  name: 'pub_sales_by_day',
  title: 'קופת הפאב לפי יום',
  description: 'Read-only. The Sheeta pub till closings, one row per business day: date, weekday, total (till total in ILS as typed in the closing form; null when the day has no closing), guests, staff (how many clocked in), staff_hours and staff_cost (gross, hourly pub staff). Also lists worked days with no closing. No employee names.',
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'First day, YYYY-MM-DD. Default: 90 days before the last one' },
      to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Last day, YYYY-MM-DD. Default and latest: today' },
    },
  },
  annotations: { title: 'קופת הפאב לפי יום', readOnlyHint: true, openWorldHint: false },
}]
async function mcp(req, key) {
  const k = await mcpKey(false)
  if (!k || !sameKey(key, k)) return json({ error: 'לא נמצא' }, 404)
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
  let msg; try { msg = JSON.parse(await req.text()) } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400) }
  const one = async m => {
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0') return { jsonrpc: '2.0', id: (m && m.id) ?? null, error: { code: -32600, message: 'Invalid request' } }
    if (m.id === undefined || m.id === null) return null
    const ok = result => ({ jsonrpc: '2.0', id: m.id, result }), err = (code, message) => ({ jsonrpc: '2.0', id: m.id, error: { code, message } })
    const p = m.params || {}
    if (m.method === 'initialize') return ok({
      protocolVersion: MCP_PROTO.includes(p.protocolVersion) ? p.protocolVersion : MCP_PROTO[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'sheeta-pub', title: 'שיטה · משמרות הפאב', version: '1.1.0' },
      instructions: 'Read-only data from the Sheeta pub staff app: pay totals by main role, and the pub till closings by day. Nothing here can change the app.',
    })
    if (m.method === 'ping') return ok({})
    if (m.method === 'tools/list') return ok({ tools: MCP_TOOLS })
    if (m.method === 'tools/call') {
      if (p.name !== 'payroll_by_role' && p.name !== 'pub_sales_by_day') return err(-32602, 'Unknown tool: ' + clean(p.name, 60))
      const a = p.arguments || {}
      try {
        const out = p.name === 'pub_sales_by_day' ? await pubByDay(a.from, a.to) : await payByRole(clean(a.role, 40) || 'מבשלה', a.from, a.to)
        return ok({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out, isError: false })
      } catch (e) {
        console.error('mcp ' + p.name, e)
        return ok({ content: [{ type: 'text', text: 'Could not read the data right now. Try again in a minute.' }], isError: true })
      }
    }
    return err(-32601, 'Method not found')
  }
  const res = Array.isArray(msg) ? (await Promise.all(msg.map(one))).filter(Boolean) : await one(msg)
  if (!res || (Array.isArray(res) && !res.length)) return new Response(null, { status: 202 })
  return json(res)
}

const ROUTES = {
  clock: { roles: ['mgr', 'emp'], fn: (s, b) => doClock(s.r === 'mgr' ? clean(b.eid, 40) : s.eid, b.action, b, s.r === 'mgr' ? 'mgr' : 'self') },
  kiosk: { roles: ['kiosk', 'mgr'], fn: kioskPunch },
  signup: { roles: ['mgr', 'emp'], fn: signup },
  request: { roles: ['mgr', 'emp'], fn: request },
  post: { roles: ['mgr', 'emp'], fn: post },
  postdel: { roles: ['mgr', 'emp'], fn: postDel },
  mypin: { roles: ['emp'], fn: myPin },
  postpin: { roles: ['mgr'], fn: postPin },
  staff: { roles: ['mgr'], fn: saveStaff },
  shift: { roles: ['mgr'], fn: saveShift },
  shiftdel: { roles: ['mgr'], fn: delShift },
  punch: { roles: ['mgr'], fn: savePunch },
  punchdel: { roles: ['mgr'], fn: delPunch },
  decide: { roles: ['mgr'], fn: decide },
  cfg: { roles: ['mgr'], fn: saveCfg },
  kioskstart: { roles: ['mgr'], fn: kioskStart },
  kioskrevoke: { roles: ['mgr'], fn: kioskRevoke },
  password: { roles: ['mgr'], fn: password },
  tpl: { roles: ['mgr'], fn: saveTpl },
  endjob: { roles: ['mgr'], fn: endJob },
  rehire: { roles: ['mgr'], fn: rehire },
  delstaff: { roles: ['mgr'], fn: delStaff },
  pushkey: { roles: ['mgr'], fn: async () => ({ key: (await vapid()).pub }) },
  pushsub: { roles: ['mgr'], fn: pushSub },
  pushunsub: { roles: ['mgr'], fn: pushUnsub },
  pushtest: { roles: ['mgr'], fn: () => notify({ title: 'התראת ניסיון', body: 'מעכשיו תקבל כאן התראה על כל כניסה ויציאה מהמשמרת', tag: 'test', url: '/#now' }) },
  roll: { roles: ['mgr'], fn: () => roll(true, false) },
  till: { roles: ['mgr', 'emp'], fn: saveTill },
  docs: { roles: ['mgr', 'emp'], fn: saveDocs },
  docdel: { roles: ['mgr', 'emp'], fn: docDel },
  form101del: { roles: ['mgr'], fn: tplDel },
  employer: { roles: ['mgr'], fn: saveEmployer },
  tilldel: { roles: ['mgr'], fn: delTill },
  mcpget: { roles: ['mgr'], fn: async () => ({ url: ORIGIN + '/api/mcp/' + await mcpKey(true) }) },
  mcpnew: { roles: ['mgr'], fn: async () => ({ url: ORIGIN + '/api/mcp/' + await mcpNewKey() }) },
}

export default async (req, context) => {
  _reqStore = null
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/api\/?/, '').replace(/\/$/, '')
    const body = async () => { try { const t = await req.text(); if (t.length > 20000) bad('הבקשה גדולה מדי', 413); return t ? JSON.parse(t) : {} } catch (e) { if (e instanceof HttpError) throw e; return {} } }
    ORIGIN = url.origin.startsWith('https://') ? url.origin : 'https://sheeta.app'
    BG = context && typeof context.waitUntil === 'function'
      ? p => context.waitUntil(p)
      : p => { BGQ.push(p) }
    const mk = path.match(/^mcp\/([a-f0-9]{16,64})$/)
    if (mk) return await mcp(req, mk[1])
    if (req.method === 'GET' && path === 'status') return json({ setup: !!(await read('sys/manager')) })
    if (req.method === 'POST' && path === 'login') return json(await login(await body()))
    if (req.method === 'POST' && path === 'setup') return json(await setup(await body()))
    const sess = await session(req)
    if (!sess) return json({ error: 'צריך להתחבר מחדש' }, 401)
    if (req.method === 'GET' && path === 'state') return json(await state(sess, url))
    const deny = () => json({ error: 'אין הרשאה לפעולה הזו' }, 403)
    // Employee documents: the files go up and down as raw bytes, outside the JSON routes.
    if (req.method === 'GET' && path === 'docs') return sess.r === 'mgr' ? json(await docsFull(url)) : deny()
    if (req.method === 'GET' && path === 'docfile') return sess.r === 'mgr' ? await docGet(url) : deny()
    if (req.method === 'GET' && path === 'form101') return sess.r === 'mgr' || sess.r === 'emp' ? await sendFile('sys/form101', 'טופס 101.pdf') : deny()
    let out
    if (req.method === 'POST' && path === 'docfile') { if (sess.r !== 'mgr' && sess.r !== 'emp') return deny(); out = await docUpload(sess, req, url) }
    else if (req.method === 'POST' && path === 'form101') { if (sess.r !== 'mgr') return deny(); out = await tplUpload(req, url) }
    else {
      const r = ROUTES[path]
      if (req.method !== 'POST' || !r) return json({ error: 'לא נמצא' }, 404)
      if (!r.roles.includes(sess.r)) return deny()
      out = (await r.fn(sess, await body())) || { ok: true }
    }
    if (BGQ.length) { const q = BGQ.splice(0); await Promise.race([Promise.allSettled(q), new Promise(res => setTimeout(res, 4000))]) }
    return json(out)
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status)
    console.error('api error', e)
    const why = String((e && (e.name + ': ' + e.message)) || e).slice(0, 140)
    return json({ error: 'תקלה בשרת. נסו שוב בעוד רגע (' + why + ')' }, 500)
  }
}

export const config = { path: '/api/*' }
