/* Sheeta management app: one page, plain JS. Data comes from /manage/api. */
'use strict'
const $ = s => document.querySelector(s)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const nf0 = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 0 }), nf1 = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 1 }), nf2 = new Intl.NumberFormat('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const ok = v => v != null && v !== '' && isFinite(v)
const money = v => ok(v) ? `<span class="t">${v < 0 ? '−' : ''}${nf0.format(Math.abs(Math.round(v)))} ₪</span>` : '—'
const money1 = v => ok(v) ? `<span class="t">${nf1.format(v)} ₪</span>` : '—'
const int = v => ok(v) ? `<span class="t">${nf0.format(Math.round(v))}</span>` : '—'
const pct = v => ok(v) ? `<span class="t">${nf0.format(Math.round(v * 100))}%</span>` : '—'
const sum = (a, f) => a.reduce((s, x) => s + (Number(f(x)) || 0), 0)
const r2 = v => Math.round(v * 100) / 100
const HM = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר']
const mLabel = m => { const [y, mm] = String(m || '').split('-').map(Number); return mm ? HM[mm - 1] + ' ' + y : String(m || '') }
const dHe = s => s ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(2, 4) : '—'
const nextM = m => { let [y, mm] = m.split('-').map(Number); mm++; if (mm > 12) { mm = 1; y++ } return y + '-' + String(mm).padStart(2, '0') }
const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5)
const kpiAct = (act, tip, ...a) => kpi(...a).replace('<div class="kpi">', `<div class="kpi click" data-act="${act}" title="${tip}">`)
const kpiGo = (...a) => kpi(...a).replace('<div class="kpi">', '<div class="kpi click" data-act="go" data-id="books" title="לכל ההכנסות וההוצאות, אחת אחת">')
const kpi = (l, v, s, cls) => `<div class="kpi"><span>${l}</span><b class="${cls || ''}">${v}</b>${s ? `<small>${s}</small>` : ''}</div>`

let TOK = ''; try { TOK = localStorage.getItem('sheeta.manage.tok') || '' } catch (e) {}
let S = null, F = null, FERR = '', FBUSY = false, NEED = null, view = 'home', SEL = {}
let DEP = null, DEPERR = '', DEPBUSY = false // the deposit tab (Makor Yarok), loaded when opened
const ME = () => (S && S.me) || {}

/* ---------- server ---------- */
async function api(path, body, method) {
  let r
  try { r = await fetch('/manage/api/' + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOK }, body: body ? JSON.stringify(body) : undefined }) }
  catch (e) { throw { msg: 'אין חיבור לאינטרנט' } }
  let j = {}; try { j = await r.json() } catch (e) {}
  if (r.status === 401 && path !== 'login') { logout(); throw { quiet: true } }
  if (!r.ok) throw { msg: j.error || ('שגיאה ' + r.status), status: r.status }
  return j
}
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2600) }
async function call(path, body, okMsg, btn) {
  if (btn) btn.setAttribute('aria-busy', 'true')
  try { const j = await api(path, body); if (okMsg) toast(okMsg); await load(); return j }
  catch (e) { if (!e.quiet) toast(e.msg || 'משהו השתבש'); return null }
  finally { if (btn && btn.isConnected) btn.removeAttribute('aria-busy') }
}
function setTok(t) { TOK = t || ''; try { if (TOK) localStorage.setItem('sheeta.manage.tok', TOK); else localStorage.removeItem('sheeta.manage.tok') } catch (e) {} }
function logout() { setTok(''); S = null; F = null; CAL = null; DEP = null; WEB = null; BK = null; BT = null; SEL = {}; closeAll(); boot() }
async function boot() {
  if (!TOK) { try { const st = await api('status'); NEED = st.setup ? 'login' : 'setup' } catch (e) { NEED = 'login' } draw(); return }
  NEED = null; await load()
}
async function load() {
  try { S = await api('state') } catch (e) { if (!e.quiet) { $('#app').innerHTML = `<div class="wrap"><div class="card">לא הצלחנו לטעון: ${esc(e.msg || '')}. <button class="btn sm" data-act="reload">שוב</button></div></div>` } return }
  draw(); paintM()
  if (ME().finance && S.morning.configured && !F && !FBUSY && ['home', 'money', 'customers', 'suppliers', 'orders'].includes(view)) loadFin(false)
  if (S.calendar && S.calendar.configured && !CAL && !CALBUSY && !CALERR) loadCal(false)
  if (view === 'deposit' && ME().finance && !DEPBUSY) loadDep(false, true)
  if (view === 'site' && ME().finance) loadSite()
  if (view === 'bottling' && ME().finance && !BTBUSY) loadBot(false)
  if (ME().finance && S.morning.configured && !BKBUSY && (view === 'books' || (view === 'home' && !BK && !BKERR))) loadBooks(false, view !== 'books' || !!BK)
}
async function loadFin(force) {
  if (FBUSY) return; FBUSY = true; FERR = ''; draw()
  try { F = await api('finance' + (force ? '?force=1' : '')); F.loadedAt = Date.now(); calcFin(); if (force) toast('הנתונים עודכנו ממורנינג') }
  catch (e) { if (!e.quiet) FERR = e.msg || 'הכספים לא נטענו' }
  finally { FBUSY = false; draw(); paintM() }
}

/* ---------- stock and orders ---------- */
const OPEN = ['received', 'reserved', 'ready', 'scheduled']
const ST = { received: ['התקבלה', ''], reserved: ['שוריינה', ''], ready: ['מוכנה', 'ok'], scheduled: ['שובצה למשלוח', 'ok'], delivered: ['נמסרה', 'ok'], cancelled: ['בוטלה', 'bad'] }
const stPill = s => `<span class="pill ${ST[s] ? ST[s][1] : ''}">${ST[s] ? ST[s][0] : esc(s)}</span>`
const prodName = p => p ? (p.beer + (p.pack ? ' · ' + p.pack : '')) : '—'
const orderTotal = o => sum(o.lines || [], l => l.qty * l.price)
function stockRows() {
  const P = S.products || {}, res = {}, hand = {}
  for (const m of S.stock || []) hand[m.productId] = (hand[m.productId] || 0) + (+m.qty || 0)
  for (const o of Object.values(S.orders || {})) if (OPEN.includes(o.status)) for (const l of o.lines || []) if (l.productId) res[l.productId] = (res[l.productId] || 0) + (+l.qty || 0)
  return Object.entries(P).map(([id, p]) => ({ id, p, hand: hand[id] || 0, res: res[id] || 0, free: (hand[id] || 0) - (res[id] || 0) })).sort((a, b) => (b.p.active !== false) - (a.p.active !== false) || String(a.p.beer).localeCompare(String(b.p.beer)))
}
const custName = id => (S.customers[id] && S.customers[id].name) || 'לקוח שנמחק'

/* ---------- deliveries: areas with fixed days, a run per day and area, kegs out and back ---------- */
const DOW = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳']
const dow = ds => new Date(ds + 'T12:00:00Z').getUTCDay()
const addDays = (ds, n) => { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const dayLbl = ds => ds === S.today ? 'היום' : ds === addDays(S.today, 1) ? 'מחר' : 'יום ' + DOW[dow(ds)] + ' ' + (+ds.slice(8)) + '.' + (+ds.slice(5, 7))
const DL = () => (S && S.delivery) || { areas: {}, truckKegs: 40, holdDays: 30, driver: '' }
const AREAS = () => DL().areas || {}
const areaList = () => Object.entries(AREAS()).sort((a, b) => (a[1].ord || 0) - (b[1].ord || 0))
const areaName = id => (id && AREAS()[id] ? AREAS()[id].name : '')
const custArea = c => (c && c.areaId && AREAS()[c.areaId] ? c.areaId : '')
const areaDays = a => (a && a.days && a.days.length ? a.days.map(d => DOW[d]).join(', ') : 'בלי ימים קבועים')
// The first delivery day of an area on or after a date (orders need a day to be prepared, so "from" is usually tomorrow).
function nextDelivery(areaId, from) { const a = AREAS()[areaId]; if (!a || !(a.days || []).length) return ''; for (let i = 0; i < 21; i++) { const d = addDays(from, i); if (a.days.includes(dow(d))) return d } return '' }
const isKeg = l => { const p = l.productId && S.products[l.productId]; return p ? /חבית/.test(p.pack || '') : /חבית/.test(l.desc || '') }
const kegUnits = o => sum(o.lines || [], l => (isKeg(l) ? l.qty : 0))
const packUnits = o => sum(o.lines || [], l => (l.productId && !isKeg(l) ? l.qty : 0))
const linesTxt = o => (o.lines || []).map(l => (S.products[l.productId] ? S.products[l.productId].beer : l.desc) + ' ×' + nf0.format(l.qty)).join(', ')
// Kegs at each customer, and since when the oldest of them is there (first in, first out).
function kegLedger() {
  const ev = {}, add = (c, at, n) => (ev[c] = ev[c] || []).push({ at, n })
  for (const o of Object.values(S.orders || {})) {
    if (o.status === 'cancelled') continue
    const at = o.deliveredAt || o.due || o.date || S.today
    if (o.status === 'delivered' && +o.kegsOut) add(o.customerId, at, +o.kegsOut)
    if (+o.kegsBack) add(o.customerId, at, -o.kegsBack)
  }
  for (const m of S.kegs || []) add(m.customerId, m.at, -m.back)
  const out = {}
  for (const [c, list] of Object.entries(ev)) {
    list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : b.n - a.n))
    const q = []; let n = 0
    for (const e of list) {
      if (e.n > 0) { q.push({ at: e.at, n: e.n }); n += e.n; continue }
      let r = -e.n; n -= r
      while (r > 0 && q.length) { const t = Math.min(r, q[0].n); q[0].n -= t; r -= t; if (!q[0].n) q.shift() }
    }
    out[c] = { n, since: q.length ? q[0].at : '' }
  }
  return out
}
function kegsAt() { const k = {}; for (const [c, v] of Object.entries(kegLedger())) k[c] = v.n; return k }
// Runs come from the orders: the delivery date of each open order and its customer's area.
// What people chose about a run (driver, stop order, pickup-only stops, note) is kept apart, in S.runs.
function buildRuns() {
  const R = {}, un = [], from = addDays(S.today, -21)
  for (const [id, o] of Object.entries(S.orders || {})) {
    const open = OPEN.includes(o.status)
    if (!open && !(o.status === 'delivered' && o.due && o.due >= from)) continue
    if (!o.due) { if (open) un.push([id, o]); continue }
    const a = custArea(S.customers[o.customerId]), key = o.due + '|' + a
    ;(R[key] || (R[key] = { key, date: o.due, areaId: a, orders: [] })).orders.push([id, o])
  }
  for (const [key, rd] of Object.entries(S.runs || {})) if ((rd.pickups || []).length && !R[key] && key.slice(0, 10) >= from) R[key] = { key, date: key.slice(0, 10), areaId: key.slice(11), orders: [] }
  const L = kegLedger(), truck = DL().truckKegs || 40
  for (const r of Object.values(R)) {
    const rd = (S.runs || {})[r.key] || {}, byC = {}
    for (const x of r.orders) (byC[x[1].customerId] = byC[x[1].customerId] || []).push(x)
    for (const c of rd.pickups || []) if (!byC[c]) byC[c] = []
    const saved = (rd.stops || []).filter(c => byC[c])
    const order = saved.concat(Object.keys(byC).filter(c => !saved.includes(c)).sort((x, y) => String(custName(x)).localeCompare(String(custName(y)), 'he')))
    r.stops = order.map(c => {
      const os = byC[c], open = os.filter(([, o]) => OPEN.includes(o.status)), moves = (S.kegs || []).filter(m => m.runKey === r.key && m.customerId === c)
      const pickup = !os.length, done = pickup ? moves.length > 0 : !open.length
      return {
        c, orders: os, open, pickup, done,
        out: done ? sum(os, ([, o]) => +o.kegsOut || 0) : sum(open, ([, o]) => kegUnits(o)),
        packs: sum(os, ([, o]) => packUnits(o)),
        back: done ? sum(os, ([, o]) => +o.kegsBack || 0) + sum(moves, m => m.back) : Math.max(0, (L[c] || {}).n || 0),
        at: done ? ((os.find(([, o]) => o.deliveredAt) || [])[1] || {}).deliveredAt || (moves[0] || {}).at || '' : '',
      }
    })
    r.driver = rd.driver || DL().driver || ''; r.note = rd.note || ''
    r.out = sum(r.stops, s => s.out); r.back = sum(r.stops, s => s.back); r.packs = sum(r.stops, s => s.packs)
    // the truck leaves full and swaps full kegs for empties at each stop: its heaviest moment is the peak
    let load = r.out; r.peak = load
    for (const s of r.stops) { load = load - s.out + s.back; r.peak = Math.max(r.peak, load) }
    r.truck = truck; r.over = r.peak > truck
    r.done = r.stops.length > 0 && r.stops.every(s => s.done); r.late = !r.done && r.date < S.today
  }
  const ord = a => (AREAS()[a] ? AREAS()[a].ord || 0 : 999)
  return { runs: Object.values(R).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : ord(a.areaId) - ord(b.areaId))), un, L }
}
const runTitle = r => dayLbl(r.date) + ' · ' + (areaName(r.areaId) || 'בלי אזור')
const capBar = r => `<div class="cap${r.over ? ' over' : ''}" title="עומס שיא ${r.peak} מתוך ${r.truck}"><i style="width:${Math.min(100, Math.max(3, r.peak / r.truck * 100))}%"></i></div>`
const waze = a => 'https://waze.com/ul?q=' + encodeURIComponent(a) + '&navigate=yes'
const intlPhone = p => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '972' + d.slice(1); return d.length >= 11 ? d : '' }

function vDelivery() {
  const { runs, un, L } = buildRuns(), today = S.today, end = addDays(today, 13), hold = DL().holdDays || 30
  const shown = runs.filter(r => (r.date >= today && r.date <= end) || r.late)
  const week = runs.filter(r => r.date >= today && r.date <= addDays(today, 6) && !r.done)
  const held = Object.entries(L).filter(([, v]) => v.n > 0).sort((a, b) => (a[1].since < b[1].since ? -1 : 1))
  const old = held.filter(([, v]) => v.since && days(v.since, today) > hold)
  const noArea = Object.entries(S.customers || {}).filter(([, c]) => c.active !== false && !custArea(c))
  const areas = areaList()
  // two weeks ahead: which areas get a delivery each day, and how full each run is
  const strip = Array.from({ length: 14 }, (_, i) => addDays(today, i)).map(d => {
    const fixed = areas.filter(([, a]) => (a.days || []).includes(dow(d))), rs = runs.filter(r => r.date === d)
    const ids = [...new Set([...fixed.map(([id]) => id), ...rs.map(r => r.areaId)])]
    const ce = CAL ? evOn(calEvents(), d).filter(e => e.kind === 'delivery') : []
    return `<div class="dcell${dow(d) === 6 ? ' off' : ''}${d === today ? ' now' : ''}"><b>${DOW[dow(d)]}</b><span class="t small">${+d.slice(8)}.${+d.slice(5, 7)}</span>${ce.map(e => `<button class="dchip cal" data-act="calev" data-id="${esc(e.id)}">ביומן: ${esc(e.title.replace(/^משלוח\s*[-–:]?\s*/, ''))}</button>`).join('')}${ids.map(a => { const r = rs.find(x => x.areaId === a); return r ? `<button class="dchip on${r.over ? ' over' : ''}${r.done ? ' done' : ''}" data-act="run" data-id="${esc(r.key)}">${esc(areaName(a) || 'בלי אזור')}<small>${r.out} חב׳</small></button>` : `<span class="dchip">${esc(areaName(a))}</span>` }).join('')}</div>`
  }).join('')
  const card = r => `<div class="card run click${r.late ? ' late' : ''}" data-act="run" data-id="${esc(r.key)}">
    <div class="hd" style="margin-bottom:6px"><h2 style="font-size:19px">${esc(areaName(r.areaId) || 'בלי אזור')}</h2>${r.done ? '<span class="pill ok">נמסר</span>' : r.late ? '<span class="pill bad">לא נסגר</span>' : ''}${r.over ? '<span class="pill bad">חורג מהרכב</span>' : ''}<span class="sp"></span><span class="small mute">${r.driver ? 'נהג: ' + esc(r.driver) : ''}</span></div>
    <div class="small">${r.stops.length} תחנות · <b>${r.out}</b> חביות יוצאות${r.back ? ` · ${r.back} ריקות לאיסוף` : ''}${r.packs ? ` · ${nf0.format(r.packs)} בקבוקים ופחיות` : ''}</div>
    ${capBar(r)}<div class="small mute">עומס שיא ${r.peak} מתוך ${r.truck} חביות</div>
    <div class="stopsmini">${r.stops.map(s => `<span class="pill${s.done ? ' ok' : ''}">${esc(custName(s.c))}${s.pickup ? ' · איסוף' : ''}</span>`).join('')}</div></div>`
  const byDay = {}; for (const r of shown) (byDay[r.late ? 'late' : r.date] = byDay[r.late ? 'late' : r.date] || []).push(r)
  return `<div class="hd"><h1>משלוחים</h1><span class="sp"></span><button class="btn" data-act="areas">אזורים וימים</button><button class="btn y" data-act="order">הזמנה חדשה</button></div>
  ${areas.length ? '' : `<div class="note"><span><b>עוד לא הוגדרו אזורי משלוח.</b> מגדירים אזורים, ימי משלוח לכל אזור, ומשייכים כל לקוח לאזור. מאז כל הזמנה מקבלת לבד את יום המשלוח הקרוב שלה.</span><span class="sp"></span><button class="btn sm y" data-act="areas">הגדרת אזורים</button></div>`}
  ${areas.length && noArea.length ? `<div class="note"><span>${noArea.length === 1 ? 'לקוח אחד בלי אזור' : noArea.length + ' לקוחות בלי אזור'}: ${esc(noArea.slice(0, 4).map(([, c]) => c.name).join(', '))}${noArea.length > 4 ? '…' : ''}</span><span class="sp"></span><button class="btn sm" data-act="areas">שיוך לאזורים</button></div>` : ''}
  <div class="kpis">${kpi('סבבים השבוע', int(week.length), week.length ? `${sum(week, r => r.out)} חביות יוצאות` : 'אין סבבים ב־7 הימים הקרובים')}${kpi('הזמנות לשיבוץ', int(un.length), 'פתוחות, בלי תאריך אספקה', un.length ? 'neg' : '')}${kpi('חביות אצל לקוחות', int(sum(held, ([, v]) => v.n)), `אצל ${held.length} לקוחות`)}${kpi('מחכות לאיסוף', int(sum(old, ([, v]) => v.n)), `אצל הלקוח יותר מ־${hold} ימים`, old.length ? 'neg' : '')}</div>
  <div class="card scroll" style="margin-bottom:16px;padding:12px"><div class="strip">${strip}</div><p class="small mute" style="margin:8px 2px 0">שבועיים קדימה. מסגרת: יום משלוח קבוע של האזור. צבוע: יש הזמנות, עם מספר החביות. אדום: חורג מהרכב (${DL().truckKegs} חביות).</p></div>
  <div class="g2"><div>
   <h2 style="margin-bottom:10px">הסבבים הקרובים</h2>
   ${Object.keys(byDay).length ? Object.entries(byDay).map(([d, rs]) => `<div class="dayh">${d === 'late' ? '<span class="neg">סבבים שעברו ולא נסגרו</span>' : esc(dayLbl(d))}</div><div class="stack-f" style="margin-bottom:14px">${rs.map(card).join('')}</div>`).join('') : `<div class="empty">אין סבבים בשבועיים הקרובים. הזמנה עם תאריך אספקה מצטרפת לבד לסבב של האזור שלה.</div>`}
  </div><div class="stack-f">
   ${CAL ? (() => { const cm = calMissing(); return cm.length ? `<div class="card"><h2 style="margin-bottom:8px">משלוחים ביומן בלי הזמנה</h2><div class="list">${cm.map(({ e }) => `<div class="li"><div class="grow click" data-act="calev" data-id="${esc(e.id)}"><b>${esc(e.title)}</b><div class="small mute">${esc(dayLbl(e.date))}${e.cid ? ' · ' + esc(custName(e.cid)) : ' · לא זוהה לקוח'}</div></div>${e.cid ? `<button class="btn sm" data-act="calorder" data-id="${esc(e.cid)}" data-d="${e.date}">הזמנה</button>` : ''}</div>`).join('')}</div><p class="small mute" style="margin:8px 0 0">מהיומן המשותף. כשנרשמת הזמנה ללקוח לאותו יום, השורה יורדת.</p></div>` : '' })() : ''}
   <div class="card"><h2 style="margin-bottom:8px">הזמנות לשיבוץ</h2>${un.length ? `<div class="list">${un.map(([id, o]) => { const a = custArea(S.customers[o.customerId]), nd = nextDelivery(a, addDays(today, 1)); return `<div class="li"><div class="grow click" data-act="order" data-id="${esc(id)}"><b>${esc(custName(o.customerId))}</b> · הזמנה ${o.no}<div class="small mute">${esc(linesTxt(o))}</div></div>${nd ? `<button class="btn sm" data-act="setrun" data-id="${esc(id)}" data-d="${nd}">ל${esc(dayLbl(nd))}</button>` : `<button class="btn sm" data-act="cust" data-id="${esc(o.customerId)}">${a ? 'לאזור אין ימים' : 'אין אזור'}</button>`}</div>` }).join('')}</div>` : '<p class="mute" style="margin:0">כל ההזמנות הפתוחות משובצות.</p>'}</div>
   <div class="card"><h2 style="margin-bottom:8px">חביות אצל לקוחות</h2>${held.length ? `<div class="list">${held.map(([c, v]) => { const dd = v.since ? days(v.since, today) : 0; return `<div class="li"><div class="grow"><b>${esc(custName(c))}</b> <span class="small mute">${esc(areaName(custArea(S.customers[c])))}</span><div class="small ${dd > hold ? 'neg' : 'mute'}">${v.since ? `הוותיקה שם ${dd} ימים, מ־${dHe(v.since)}` : ''}</div></div><b class="t">${nf0.format(v.n)}</b><button class="btn sm" data-act="kegret" data-id="${esc(c)}">איסוף</button></div>` }).join('')}</div>` : '<p class="mute" style="margin:0">אין חביות אצל לקוחות.</p>'}</div>
  </div></div>
  <p class="small mute">חבית = מוצר שהאריזה שלו חבית. העומס מחושב לפי סדר התחנות: הרכב יוצא עם החביות המלאות ואוסף ריקות בדרך. "לאיסוף" הוא מה שנמצא אצל הלקוח היום.</p>`
}

function runModal(key) {
  openM(() => {
    const { runs, L } = buildRuns(), r = runs.find(x => x.key === key)
    if (!r) return `<h2>הסבב לא נמצא</h2><p class="mute">אולי ההזמנות שלו הועברו ליום אחר.</p>`
    const inRun = new Set(r.stops.map(s => s.c)), cand = Object.entries(L).filter(([c, v]) => v.n > 0 && !inRun.has(c)).sort((a, b) => (custArea(S.customers[a[0]]) === r.areaId ? 0 : 1) - (custArea(S.customers[b[0]]) === r.areaId ? 0 : 1))
    const addrs = r.stops.map(s => (S.customers[s.c] || {}).address).filter(Boolean)
    const route = addrs.length ? 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent('ערד') + '&destination=' + encodeURIComponent(addrs[addrs.length - 1]) + (addrs.length > 1 ? '&waypoints=' + encodeURIComponent(addrs.slice(0, -1).join('|')) : '') + '&travelmode=driving' : ''
    return `<h2>סבב · ${esc(runTitle(r))}</h2><p class="mute" style="margin:4px 0 12px">${r.stops.length} תחנות${r.done ? ' · <span class="pill ok">נמסר</span>' : r.late ? ' · <span class="pill bad">התאריך עבר ויש תחנות שלא נסגרו</span>' : ''}</p>
    <div class="kpis">${kpi('חביות יוצאות', int(r.out))}${kpi('ריקות לאיסוף', int(r.back))}${kpi('עומס שיא', `${r.peak}<small style="display:inline;font-size:15px"> / ${r.truck}</small>`, r.over ? 'יותר ממה שהרכב לוקח' : 'הרכב מספיק', r.over ? 'neg' : '')}${r.packs ? kpi('בקבוקים ופחיות', int(r.packs)) : ''}</div>
    ${capBar(r)}
    <div class="list stops" style="margin-top:12px">${r.stops.map((s, i) => { const c = S.customers[s.c] || {}; return `<div class="li stop${s.done ? ' done' : ''}"><span class="num">${i + 1}</span><div class="grow"><b class="click" data-act="cust" data-id="${esc(s.c)}">${esc(c.name || 'לקוח שנמחק')}</b>${s.pickup ? ' <span class="pill">איסוף חביות בלבד</span>' : ''}
      <div class="small mute">${c.address ? `<a href="${waze(c.address)}" target="_blank" rel="noopener">${esc(c.address)}</a>` : 'אין כתובת'}${c.phone ? ` · <a href="tel:${esc(c.phone)}" class="t">${esc(c.phone)}</a>` : ''}${c.days ? ' · ' + esc(c.days) : ''}</div>
      ${s.orders.map(([oid, o]) => `<div class="small click" data-act="order" data-id="${esc(oid)}">הזמנה ${o.no}: ${esc(linesTxt(o))} ${stPill(o.status)}</div>`).join('')}
      <div class="small">${s.done ? `${s.pickup ? 'נאספו' : 'נמסרה'}${s.at ? ' ב־' + dHe(s.at) : ''}: ${s.out ? s.out + ' חביות יצאו, ' : ''}${s.back} ריקות חזרו` : `${s.out ? `<b>${s.out}</b> חביות יוצאות` : ''}${s.out && s.back ? ' · ' : ''}${s.back ? `${s.back} ריקות לאסוף` : ''}`}</div></div>
      <div class="stopbtns"><button class="btn sm" data-act="mv" data-id="${i}" data-k="${esc(key)}" data-d="-1" aria-label="למעלה"${i ? '' : ' disabled'}>↑</button><button class="btn sm" data-act="mv" data-id="${i}" data-k="${esc(key)}" data-d="1" aria-label="למטה"${i < r.stops.length - 1 ? '' : ' disabled'}>↓</button>${s.done ? '' : s.pickup ? `<button class="btn sm g" data-act="kegret" data-id="${esc(s.c)}" data-k="${esc(key)}">נאסף</button><button class="btn sm" data-act="unpick" data-id="${esc(s.c)}" data-k="${esc(key)}">הסרה</button>` : `<button class="btn sm g" data-act="deliv" data-id="${esc(s.c)}" data-k="${esc(key)}">נמסרה</button>`}</div></div>` }).join('')}</div>
    ${cand.length && !r.done ? `<div class="hd" style="margin-top:12px"><select id="pickc" style="width:auto;flex:1 1 220px">${cand.map(([c, v]) => `<option value="${esc(c)}">${esc(custName(c))} · ${v.n} חביות${custArea(S.customers[c]) !== r.areaId ? ' · ' + esc(areaName(custArea(S.customers[c])) || 'בלי אזור') : ''}</option>`).join('')}</select><button class="btn sm" data-act="addpick" data-k="${esc(key)}">הוספת עצירת איסוף</button></div>` : ''}
    <form class="f2" data-form="run" data-k="${esc(key)}" style="margin-top:14px;align-items:end"><label>נהג<input name="driver" value="${esc(r.driver)}" placeholder="למשל בן"></label><label>הערה לסבב<input name="note" value="${esc(r.note)}" maxlength="300"></label><button class="btn">שמירה</button></form>
    <div class="hd" style="margin-top:14px"><button class="btn" data-act="runcopy" data-k="${esc(key)}">העתקת הסבב לוואטסאפ</button>${route ? `<a class="btn" href="${route}" target="_blank" rel="noopener">המסלול בגוגל מפות</a>` : ''}</div>
    <p class="small mute" style="margin:0">הסדר כאן הוא סדר הנסיעה, והוא קובע את עומס השיא. "נמסרה" מסמנת את ההזמנות של התחנה, מורידה את הבירה מהמלאי ורושמת את החביות.</p>`
  })
}
function runText(key) {
  const { runs } = buildRuns(), r = runs.find(x => x.key === key); if (!r) return ''
  const L = [`סבב ${runTitle(r)}${r.driver ? ' · נהג: ' + r.driver : ''}`, `${r.out} חביות יוצאות${r.back ? ', ' + r.back + ' ריקות לאיסוף' : ''}${r.packs ? ', ' + r.packs + ' בקבוקים ופחיות' : ''}`, '']
  r.stops.forEach((s, i) => { const c = S.customers[s.c] || {}; L.push(`${i + 1}. ${c.name || ''}${c.address ? ' · ' + c.address : ''}${c.phone ? ' · ' + c.phone : ''}`); for (const [, o] of s.orders) L.push('   ' + linesTxt(o)); if (s.back) L.push(`   לאסוף ${s.back} חביות ריקות`) })
  if (r.note) L.push('', r.note)
  return L.join('\n')
}
function delivModal(key, cid) {
  openM(() => {
    const { runs } = buildRuns(), r = runs.find(x => x.key === key), s = r && r.stops.find(x => x.c === cid)
    if (!s) return '<h2>התחנה לא נמצאה</h2>'
    const when = r.date <= S.today ? r.date : S.today
    return `<h2>מסירה · ${esc(custName(cid))}</h2><form class="stack-f" data-form="deliv" data-k="${esc(key)}" data-c="${esc(cid)}" style="margin-top:14px">
    ${s.open.map(([oid, o]) => `<div class="card sand" style="padding:12px"><b>הזמנה ${o.no}</b><div class="small">${esc(linesTxt(o))}</div><label style="margin-top:8px">חביות שיצאו<input type="number" name="ko_${esc(oid)}" min="0" step="1" value="${kegUnits(o)}" inputmode="numeric"></label></div>`).join('')}
    <div class="f2"><label>חביות ריקות שחזרו<input type="number" name="back" min="0" step="1" value="${s.back}" inputmode="numeric"></label><label>תאריך מסירה<input type="date" name="date" value="${when}" max="${S.today}"></label></div>
    <button class="btn y big">סימון נמסרה</button><p class="small mute" style="margin:0">הבירה יורדת מהמלאי וההזמנה עוברת לגבייה: מפיקים לה חשבונית במורנינג ורושמים את המספר בהזמנה.</p></form>`
  })
}
function kegModal(cid, key) {
  const L = kegLedger(), v = L[cid] || { n: 0 }
  openM(() => `<h2>איסוף חביות · ${esc(custName(cid))}</h2><p class="mute">אצלו עכשיו ${nf0.format(v.n)} חביות.</p><form class="stack-f" data-form="keg" data-c="${esc(cid)}" data-k="${esc(key || '')}"><div class="f2"><label>כמה חביות ריקות חזרו<input type="number" name="back" min="1" step="1" value="${Math.max(0, v.n) || ''}" required inputmode="numeric"></label><label>תאריך<input type="date" name="at" value="${key && key.slice(0, 10) <= S.today ? key.slice(0, 10) : S.today}" max="${S.today}"></label></div><label>הערה<input name="note" maxlength="120" placeholder="למשל 2 חביות פגומות"></label><div><button class="btn y">שמירה</button></div></form>`)
}
let AR = null // areas being edited
function areasModal() {
  AR = areaList().map(([id, a]) => ({ id, name: a.name, days: (a.days || []).slice(), note: a.note || '' }))
  if (!AR.length) AR.push({ id: '', name: '', days: [], note: '' })
  openM(() => {
    const cs = Object.entries(S.customers || {}).filter(([, c]) => c.active !== false).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name), 'he'))
    const saved = areaList()
    return `<h2>אזורים וימי משלוח</h2><p class="mute" style="margin:4px 0 14px">לכל אזור ימים קבועים. הזמנה של לקוח מהאזור מקבלת לבד את יום המשלוח הקרוב, ומצטרפת לסבב של אותו יום.</p>
    <form class="stack-f" data-form="areas"><div class="stack-f" data-nokeep>${AR.map((a, i) => `<div class="card sand arow" style="padding:12px"><div class="hd" style="margin:0"><input name="an" data-i="${i}" value="${esc(a.name)}" placeholder="שם האזור, למשל ערד והסביבה" maxlength="40" style="flex:1 1 200px;width:auto"><button type="button" class="linkbtn" data-act="ardel" data-id="${i}">הסרה</button></div>
      <div class="days" role="group" aria-label="ימי משלוח">${DOW.map((d, k) => `<label class="day"><input type="checkbox" name="ad" data-i="${i}" data-d="${k}"${a.days.includes(k) ? ' checked' : ''}><span>${d}</span></label>`).join('')}</div>
      <input name="ao" data-i="${i}" value="${esc(a.note)}" placeholder="הערה, למשל ישובים או שעות" maxlength="120"></div>`).join('')}</div>
    <div><button type="button" class="linkbtn" data-act="aradd">+ אזור</button></div>
    <div class="f2"><label>כמה חביות הרכב לוקח<input name="truckKegs" type="number" min="1" value="${esc(DL().truckKegs)}"></label><label>התראה על חביות אצל לקוח אחרי (ימים)<input name="holdDays" type="number" min="1" value="${esc(DL().holdDays)}"></label><label>נהג קבוע<input name="driver" value="${esc(DL().driver)}" placeholder="למשל בן"></label></div>
    <div><button class="btn y">שמירת האזורים</button></div></form>
    <div class="sec"><h2 style="margin-bottom:6px">שיוך לקוחות</h2><p class="small mute" style="margin:0 0 8px">${saved.length ? 'כל שינוי נשמר מיד. הכתובת משמשת לניווט ולמסלול בגוגל מפות.' : 'שומרים קודם את האזורים, ואז משייכים כאן כל לקוח.'}</p>
    <div class="scroll"><table class="t2"><thead><tr><th>לקוח</th><th>אזור</th><th>כתובת</th></tr></thead><tbody data-nokeep>${cs.map(([id, c]) => `<tr><td>${esc(c.name)}</td><td><select data-ca="${esc(id)}"${saved.length ? '' : ' disabled'}><option value="">בלי אזור</option>${saved.map(([aid, a]) => `<option value="${esc(aid)}"${c.areaId === aid ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></td><td><input data-cad="${esc(id)}" value="${esc(c.address || '')}" placeholder="רחוב ויישוב"></td></tr>`).join('')}</tbody></table></div></div>`
  })
}
function readAreas() { const b = $('#mbody'); b.querySelectorAll('[name=an]').forEach(el => { AR[+el.dataset.i].name = el.value }); b.querySelectorAll('[name=ao]').forEach(el => { AR[+el.dataset.i].note = el.value }); AR.forEach(a => { a.days = [] }); b.querySelectorAll('[name=ad]').forEach(el => { if (el.checked) AR[+el.dataset.i].days.push(+el.dataset.d) }) }
function confirmText(o) { const d = o.due ? dayLbl(o.due) : ''; return `שלום ${custName(o.customerId)}, ההזמנה שלך התקבלה: ${linesTxt(o)}.${d ? ' היא תגיע אליך ' + (d === 'היום' || d === 'מחר' ? d : 'ב' + d) + '.' : ''} תודה, מבשלת שיטה` }
function confirmModal(id) {
  const o = S.orders[id], c = S.customers[o.customerId] || {}, txt = confirmText(o), ph = intlPhone(c.phone)
  openM(() => `<h2>אישור ללקוח</h2><p class="mute">הודעה מוכנה ל${esc(c.name || '')}. אפשר לערוך לפני השליחה.</p><textarea id="cftxt" style="min-height:120px">${esc(txt)}</textarea><div class="hd" style="margin-top:12px">${ph ? `<button class="btn y" data-act="wa" data-id="${ph}">פתיחה בוואטסאפ</button>` : ''}<button class="btn" data-act="cfcopy">העתקה</button></div>${ph ? '' : '<p class="small mute">ללקוח אין מספר טלפון, אז אין קישור ישיר לוואטסאפ.</p>'}`)
}
function copyText(t, okMsg) { const manual = () => openM(() => `<h2>העתקה</h2><p class="mute">מסמנים הכול ומעתיקים.</p><textarea readonly style="min-height:240px">${esc(t)}</textarea>`); try { navigator.clipboard.writeText(t).then(() => toast(okMsg || 'הועתק'), manual) } catch (e) { manual() } }


/* ---------- money: the same rules as the Claude dashboard ---------- */
let FIN = null
function rateFor(m) { const rs = Object.entries(F.rates || {}).filter(([k, v]) => /^\d{4}-\d{2}$/.test(k) && v > 0).sort((a, b) => (a[0] < b[0] ? 1 : -1)); const r = rs.find(([k]) => k <= m); return r ? +r[1] : 2.76 }
const ACQ_TXT = /רכישת\s*(?:ה)?מבשל/, ACQ_SUP = /טורגובסקי|ז['׳`]?אן|בירה שיטה/
const isAcqE = e => ACQ_SUP.test(e.supplier || '') && Math.abs(+e.exVat || 0) >= 20000
const isAcqB = r => ACQ_TXT.test((r.desc || '') + ' ' + (r.name || ''))
// The loan repayment (Ben, 21.12.2026): a fixed sum every month from the first payment, a running cost. A bank transfer
// "עבור הלוואה" is that same payment, so it is shown beside it and not counted again. "הלוואת בעלים" is not this.
const LOAN_TXT = /הלוואה|הלואה/, LOAN_CAT = 'החזר הלוואה'
const isLoanB = r => LOAN_TXT.test((r.desc || '') + ' ' + (r.name || ''))
const mDiff = (a, b) => { const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + m2 - m1 }
function calcFin() {
  const inc = F.income || [], exp = F.expenses || [], bo = F.bankOut || [], pay = F.payroll || [], man = Object.entries(F.manual || {}).map(([id, r]) => ({ id, ...r }))
  // Buying the brewery from Jean is an investment, not a running cost (Ben, 21.12.2026): his invoices in Morning (20,000 ₪
  // or more before VAT) and bank transfers that say "רכישת מבשלת" stay out of the costs and the result, on a line of their own.
  // Their VAT still counts in the VAT report. A transfer without an invoice in Morning counts in full until the invoice is approved.
  const acq = [...exp.filter(isAcqE).map(e => ({ key: 'e:' + e.id, date: e.date, amount: +e.exVat || 0, vat: +e.vat || 0, total: +e.total || 0, doc: true, number: e.number, who: e.supplier, paid: e.paid !== false })),
    ...(F.bankAcq || bo.filter(isAcqB)).map(r => ({ key: 'b:' + r.id, date: r.date, amount: +r.amount || 0, vat: 0, total: +r.amount || 0, doc: false, draft: !!r.draft, who: r.name, desc: r.desc }))].sort((a, b) => (a.date < b.date ? -1 : 1))
  const L = F.loan && +F.loan.amount > 0 ? F.loan : null, curM = S.today.slice(0, 7)
  const loanM = m => (!L || m < L.from || m > curM || (+L.n > 0 && mDiff(L.from, m) >= +L.n) ? 0 : +L.amount)
  const expOp = exp.filter(e => !isAcqE(e)), boOp = bo.filter(r => !isAcqB(r) && !(L && isLoanB(r)))
  const live = d => ![3, 4].includes(+d.status), isInc = d => [305, 320, 330].includes(+d.type) && live(d), sg = d => (+d.type === 330 ? -1 : 1)
  // purchase tax on beer, per tax invoice
  const fix = F.liters || {}
  const tax = inc.filter(isInc).map(d => {
    const f = fix[d.id], auto = +d.liters || 0
    if (!(auto > 0) && !d.beerUnknown && !f) return null
    const liters = sg(d) * (f ? +f.liters : auto), rate = rateFor(d.month), parts = []
    if (+d.kegLiters > 0) parts.push('לפי ליטר'); if (+d.packLiters > 0) parts.push('בקבוקים/פחיות'); if (+d.barrelLiters > 0) parts.push('חביות')
    return { id: d.id, month: d.month, date: d.date, number: d.number, client: d.client, typeName: d.typeName, liters: r2(liters), fixed: !!f, how: f ? 'הוזן ידנית' : (parts.join(' + ') || 'חסרה כמות'), open: !f && !!d.beerUnknown, unknown: d.beerUnknown || '', note: f ? (f.note || '') : (d.beerNote || ''), rate, tax: r2(liters * rate) }
  }).filter(Boolean).sort((a, b) => (a.date < b.date ? -1 : 1))
  // income only when a receipt pays a tax invoice, in the receipt's month
  const inv = inc.filter(d => +d.type === 305 && live(d)), byNum = new Map(inv.map(d => [String(d.number), d])), left = new Map(inv.map(d => [d.id, Math.abs(+d.total) || 0]))
  const paid = []
  for (const rc of inc.filter(d => +d.type === 400 && live(d)).sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const text = (rc.remarks || '') + ' ' + (rc.description || ''), m = text.match(/חשבוני(?:ת|ות)\s+מס(?!\s*\/)\s*:?\s*([0-9][0-9\s,ו־-]*)/)
    let targets = m ? (m[1].match(/\d{3,}/g) || []).map(n => byNum.get(n)).filter(Boolean) : []
    const toDeal = /חשבון עסקה/.test(text)
    if (!targets.length && !toDeal) { const t = inv.find(d => d.client === rc.client && Math.abs((left.get(d.id) || 0) - Math.abs(+rc.total)) < 1); if (t) targets = [t] }
    let amt = Math.abs(+rc.total) || 0
    if (!targets.length) { paid.push({ month: rc.month, date: rc.date, receipt: rc.number, invoice: '', client: rc.client, clientId: rc.clientId, paid: amt, exVat: 0, counted: false, why: toDeal ? 'קבלה על חשבון עסקה, בלי חשבונית מס' : 'לא נמצאה חשבונית מס לקבלה' }); continue }
    for (const t of targets) { const l = left.get(t.id) || 0, a = Math.min(amt, l); if (a <= 0) continue; left.set(t.id, l - a); amt -= a; paid.push({ month: rc.month, date: rc.date, receipt: rc.number, invoice: t.number, invoiceId: t.id, client: t.client, clientId: t.clientId, paid: r2(a), exVat: r2(a / (Math.abs(+t.total) || 1) * Math.abs(+t.exVat)), counted: true }) }
  }
  for (const d of inc) { if (!live(d)) continue
    if (+d.type === 320) paid.push({ month: d.month, date: d.date, receipt: d.number, invoice: d.number, invoiceId: d.id, client: d.client, clientId: d.clientId, paid: Math.abs(+d.total), exVat: Math.abs(+d.exVat), counted: true })
    if (+d.type === 330) paid.push({ month: d.month, date: d.date, receipt: '', invoice: d.number, invoiceId: d.id, client: d.client, clientId: d.clientId, paid: -Math.abs(+d.total), exVat: -Math.abs(+d.exVat), counted: true }) }
  // income is the money that reached the bank (deposits matched to our invoices, card clearing, and what Ben approved).
  // Receipts stay beside it for comparison. Without the bank data the app falls back to the receipts.
  const bi = F.bankInc && Array.isArray(F.bankInc.rows) ? F.bankInc.rows : null
  // months
  const cur = S.today.slice(0, 7), months = []
  for (let m = '2026-10'; m <= cur; m = nextM(m)) months.push(m)
  // one row of money for any stretch of days: by date where Morning has one, by month for payroll and manual costs
  const agg = (from, to) => {
    const inD = ds => !!ds && ds >= from && ds <= to, inM = m => !!m && m >= from.slice(0, 7) && m <= to.slice(0, 7)
    const ii = inc.filter(d => inD(d.date) && isInc(d)), pp = paid.filter(r => inD(r.date) && r.counted), bt = tax.filter(r => inD(r.date))
    const rcpt = sum(pp, r => r.exVat), bb = bi ? bi.filter(r => r.counted && inD(r.date)) : [], income = bi ? sum(bb, r => r.exVat) : rcpt, invoiced = sum(ii, d => sg(d) * Math.abs(+d.exVat))
    const kegL = sum(ii, d => sg(d) * (+d.kegLiters || 0)), beer = sum(ii, d => sg(d) * (+d.beerExVat || 0))
    const cm = sum(expOp.filter(e => inD(e.date) && e.category !== 'פקדון'), e => e.exVat), cx = sum(man.filter(r => inM(r.month)), r => r.amount)
    const nd = sum(boOp.filter(r => inD(r.date)), r => r.amount), aq = acq.filter(a => inD(a.date))
    const tx = sum(bt, r => r.tax), py = sum(pay.filter(r => inM(r.month)), r => r.total)
    let ln = 0; if (L) for (let mm = from.slice(0, 7); mm <= to.slice(0, 7) && mm <= curM; mm = nextM(mm)) ln += loanM(mm)
    const costs = cm + nd + cx + tx + py + ln
    const ppl = kegL ? r2(beer / kegL) : null, rate = rateFor(to.slice(0, 7))
    return { from, to, income: r2(income), incomeRcpt: r2(rcpt), incN: bb.length, incIn: r2(sum(bb, r => r.amount)), fromBank: !!bi, invoiced: r2(invoiced), docs: new Set(pp.filter(r => r.invoiceId && r.exVat > 0).map(r => r.invoiceId)).size, costsMorning: r2(cm), costsNoDoc: r2(nd), noDocN: boOp.filter(r => inD(r.date)).length, invest: r2(sum(aq, a => a.amount)), investN: aq.length, costsManual: r2(cx), loan: r2(ln), beerTax: r2(tx), payroll: r2(py), costs: r2(costs), profit: r2(income - costs), liters: r2(sum(bt, r => r.liters)), kegLiters: r2(kegL), ppl, pplNet: ppl != null ? r2(ppl - rate) : null, rate, beerOpen: bt.filter(r => r.open).length }
  }
  const monthly = months.map(month => ({ month, ...agg(month + '-01', month + '-31') }))
  // categories
  const cat = {}; const addc = (m, c, a) => { const k = m + '|' + c; cat[k] = (cat[k] || 0) + a }
  for (const e of expOp) if (e.category !== 'פקדון') addc(e.month, e.category, +e.exVat || 0)
  for (const r of boOp) addc(r.date.slice(0, 7), r.draft ? 'חיובים שהמסמך שלהם עוד טיוטה במורנינג' : 'חיובים בבנק ובכרטיס בלי מסמך במורנינג', +r.amount || 0)
  for (const r of tax) addc(r.month, 'מס קנייה על בירה (מחושב)', r.tax)
  for (const r of pay) addc(r.month, 'שכר עובדי מבשלה (מהאפליקציה)', +r.total || 0)
  for (const r of man) addc(r.month, (r.item || 'אחר') + ' (ידני)', +r.amount || 0)
  for (const m of months) if (loanM(m)) addc(m, LOAN_CAT, loanM(m))
  // open invoices and transaction accounts
  const ar = inc.filter(d => [300, 305, 320].includes(+d.type) && +d.status === 0 && +d.opened > 0).map(d => ({ ...d, days: days(d.date, S.today), billed: +d.type !== 300 })).sort((a, b) => b.days - a.days)
  // VAT by two-month period, by tax invoice date
  const per = m => { const [y, mm] = m.split('-').map(Number); return y + '-' + String(mm - ((mm - 1) % 2)).padStart(2, '0') }, vat = {}
  const gv = p => vat[p] || (vat[p] = { period: p, out: 0, inn: 0 })
  for (const d of inc) if (isInc(d) && d.month) gv(per(d.month)).out += sg(d) * Math.abs(+d.vat || 0)
  for (const e of exp) { const m = e.reportMonth || e.month; if (m) gv(per(m)).inn += +e.deductibleVat || 0 }
  // fixed monthly costs that should appear
  const EXPECTED = [['שכר', ['שכר', 'משכורת']], ['מאלט, כשות ושמרים', ['נפתלי', 'מאלט', 'לתת', 'כשות', 'שמרים']], ['חשמל', ['חשמל']], ['ביטוח', ['ביטוח']], ['רכב ודלק', ['דלק', 'רכב', 'ליסינג']]]
  const missing = m => EXPECTED.filter(([item, w]) => { const hit = t => w.some(x => String(t).includes(x)); return !(exp.some(e => e.month === m && hit(e.supplier + ' ' + e.category)) || man.some(r => r.month === m && hit((r.item || '') + ' ' + (r.note || ''))) || (item === 'שכר' && pay.some(r => r.month === m && r.total > 0))) }).map(x => x[0])
  FIN = { acq, monthly, agg, cat, tax, paid, ar, bank: bi, asks: bi ? bi.filter(r => r.st === 'ask') : [], vat: Object.values(vat).sort((a, b) => (a.period < b.period ? -1 : 1)), missing, man, months, loan: L, loanM }
}
const finMonth = () => { if (!FIN) return null; const ms = FIN.months; let m = SEL.m; if (!ms.includes(m)) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); const prev = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); m = ms.includes(prev) ? prev : ms[ms.length - 1] } return m }
const docFor = no => F && no ? (F.income || []).find(d => String(d.number) === String(no) && [300, 305, 320].includes(+d.type)) : null
function invStatus(no) {
  if (!no) return '<span class="mute">אין חשבונית</span>'
  if (!F) return esc(no)
  const d = docFor(no); if (!d) return `${esc(no)} <span class="pill warn">לא נמצאה במורנינג</span>`
  if (+d.type === 320 || +d.status !== 0 || !(+d.opened > 0)) return `${esc(no)} <span class="pill ok">שולמה</span>`
  return `${esc(no)} <span class="pill ${days(d.date, S.today) > 45 ? 'bad' : 'warn'}">פתוחה ${money(+d.opened)}</span>`
}

/* ---------- the shared calendar (MEZEG+Shitta): read only, from its secret iCal address ---------- */
let CAL = null, CALERR = '', CALBUSY = false
async function loadCal(force) {
  if (CALBUSY) return; CALBUSY = true; CALERR = ''
  try { CAL = await api('calendar' + (force ? '?force=1' : '')); if (force) toast('היומן עודכן') }
  catch (e) { if (!e.quiet) CALERR = e.msg || 'היומן לא נטען' }
  finally { CALBUSY = false; draw(); paintM() }
}
// The kind of an event comes from its title, in this order (a delivery that mentions kegs is still a delivery).
const CK = [['delivery', 'משלוח', /משלוח|הובלה|אספקה/], ['brew', 'בישול', /בישול/], ['pack', 'ביקבוק ואריזה', /בי?קבוק|אריזה|מילוי|כבישה/], ['ferment', 'בתסיסה', /קולד|קראש|דריי|העברה|dry hop|cold crash/i], ['kegs', 'שטיפת חביות', /שטיפ/], ['event', 'אירוע', /אירוע|מזג|חתונה|יום הולדת|סדנ/], ['pub', 'פאב', /פאב|הופעה/]]
const CKN = Object.fromEntries([...CK.map(([k, l]) => [k, l]), ['other', 'אחר']])
const calKind = t => (CK.find(([, , re]) => re.test(t)) || ['other'])[0]
// A customer is found in a title by the names written in the customer card ("איך כתוב ביומן"), or else by the words of its name.
const CSTOP = new Set(['בעמ', 'בע״מ', 'בע"מ', 'בית', 'בירה', 'קיבוץ', 'עמותת', 'עמותה', 'חברת', 'מסעדת', 'בר', 'פאב', 'ltd'])
const nrm = s => String(s || '').replace(/[׳״"'`.,:;!?()\-–]/g, ' ').replace(/[אוי]/g, '').replace(/\s+/g, ' ').trim()
function calTokens() {
  return Object.entries(S.customers || {}).map(([id, c]) => {
    let t = String(c.calNames || '').split(/[,،]/).map(x => x.trim()).filter(Boolean)
    if (!t.length) t = String(c.name || '').split(/\s+/).filter(w => w.length >= 3 && !CSTOP.has(w) && !/^\d+$/.test(w))
    return [id, t.map(nrm).filter(x => x.length >= 2)]
  })
}
function calEvents() {
  if (!CAL || !CAL.events) return []
  const toks = calTokens()
  return CAL.events.map(e => { const T = ' ' + nrm(e.title) + ' ', hit = toks.find(([, ts]) => ts.some(t => T.includes(' ' + t + ' '))); return { ...e, kind: calKind(e.title), cid: hit ? hit[0] : '' } })
}
const evOn = (evs, d) => evs.filter(e => e.date <= d && e.end >= d)
const evTime = e => (e.allDay ? 'כל היום' : e.time + (e.endTime && e.endTime !== e.time ? '–' + e.endTime : ''))
const evChip = e => `<button class="ev k-${e.kind}" data-act="calev" data-id="${esc(e.id)}"><span class="t small">${e.allDay ? '' : esc(e.time)}</span> ${esc(e.title)}</button>`
const calNote = () => {
  if (!S.calendar || !S.calendar.configured) return ''
  if (CALERR) return `<div class="note"><span><b>היומן לא נטען:</b> ${esc(CALERR)}</span><span class="sp"></span><button class="btn sm" data-act="calreload">שוב</button></div>`
  return ''
}
// Deliveries written in the calendar for a customer who has no open order for that day.
function calMissing() {
  const today = S.today, end = addDays(today, 14), orders = Object.values(S.orders || {})
  return calEvents().filter(e => e.kind === 'delivery' && e.date >= today && e.date <= end).map(e => ({ e, has: e.cid && orders.some(o => o.customerId === e.cid && o.status !== 'cancelled' && o.due === e.date) })).filter(x => !x.has)
}
function vCalendar() {
  if (!S.calendar || !S.calendar.configured) return `<div class="hd"><h1>יומן</h1></div><div class="card" style="max-width:720px"><h2 style="margin-bottom:8px">היומן עוד לא מחובר</h2><p>כשמחברים את היומן המשותף (MEZEG+Shitta), האפליקציה קוראת ממנו את הבישולים, הביקבוקים, המשלוחים, האירועים וערבי הפאב, ומציגה אותם כאן, בדף הבית ובמשלוחים.</p>${ME().role === 'owner' ? '<a class="btn y" href="#settings">לחיבור בהגדרות</a>' : '<p class="mute" style="margin:0">את החיבור עושה בן בהגדרות.</p>'}</div>`
  const off = +SEL.cw || 0, start = addDays(addDays(S.today, -dow(S.today)), 14 * off), evsAll = calEvents(), hide = SEL.ckh || {}
  const evs = evsAll.filter(e => !hide[e.kind]), days = Array.from({ length: 14 }, (_, i) => addDays(start, i)), end = days[13]
  const inRange = evsAll.filter(e => e.end >= start && e.date <= end), cnt = k => inRange.filter(e => e.kind === k).length
  const when = CAL && CAL.at ? new Date(CAL.at) : null
  const cell = d => { const es = evOn(evs, d); return `<div class="cday${d === S.today ? ' today' : ''}${d < S.today ? ' past' : ''}${dow(d) === 6 ? ' sat' : ''}${es.length ? '' : ' empty'}"><h3><span>${DOW[dow(d)]}</span><span class="t mute">${+d.slice(8)}.${+d.slice(5, 7)}</span>${d === S.today ? '<span class="pill ok" style="font-size:11px;padding:0 6px">היום</span>' : ''}</h3>${es.map(evChip).join('')}</div>` }
  return `<div class="hd"><h1>יומן</h1><span class="sp"></span><div class="mnav"><button class="btn sm" data-act="cwk" data-id="-1" aria-label="השבועיים הקודמים">→</button><b>${+start.slice(8)}.${+start.slice(5, 7)}–${+end.slice(8)}.${+end.slice(5, 7)}</b><button class="btn sm" data-act="cwk" data-id="1" aria-label="השבועיים הבאים">←</button></div>${off ? '<button class="btn sm" data-act="cwk" data-id="0">היום</button>' : ''}<button class="btn sm" data-act="calreload">רענון מהיומן</button></div>
  ${calNote()}<p class="small mute" style="margin-top:-6px">מהיומן ${esc((CAL && CAL.name) || S.calendar.name || '')}${when ? ` · עודכן ב־${when.getHours()}:${String(when.getMinutes()).padStart(2, '0')}` : ''}. האפליקציה רק קוראת: משנים ומוסיפים אירועים ביומן עצמו.</p>
  <div class="tabs">${[...CK.map(([k]) => k), 'other'].map(k => `<button class="btn sm kbtn k-${k}${hide[k] ? '' : ' on'}" data-act="ckt" data-id="${k}"><i></i>${esc(CKN[k])} <span class="small">${cnt(k)}</span></button>`).join('')}</div>
  ${!CAL ? `<div class="note">${CALBUSY ? 'טוען את היומן…' : ''}</div>` : `<div class="calgrid">${days.slice(0, 7).map(cell).join('')}</div><div class="calgrid" style="margin-top:6px">${days.slice(7).map(cell).join('')}</div>`}
  <p class="small mute">הסוג נקבע לפי המילים בכותרת: בישול, בקבוק או ביקבוק, קולד קראש או דריי הופ, שטיפה, משלוח, אירוע או מזג, פאב או הופעה. לקוח מזוהה לפי השם שלו בכותרת. אפשר לכתוב בכרטיס הלקוח איך הוא מופיע ביומן.</p>`
}
function calEvModal(id) {
  openM(() => {
    const e = calEvents().find(x => x.id === id); if (!e) return '<h2>האירוע לא נמצא</h2><p class="mute">אולי הוא נמחק או זז ביומן.</p>'
    const c = e.cid && S.customers[e.cid], ords = e.cid ? Object.entries(S.orders || {}).filter(([, o]) => o.customerId === e.cid && o.due === e.date && o.status !== 'cancelled') : []
    return `<h2>${esc(e.title)}</h2><p class="mute" style="margin:4px 0 12px">${esc(dayLbl(e.date))}${e.end !== e.date ? ' עד ' + esc(dayLbl(e.end)) : ''} · ${esc(evTime(e))}</p>
    <div class="hd" style="margin-bottom:10px"><span class="pill kpill k-${e.kind}">${esc(CKN[e.kind])}</span>${c ? `<button class="btn sm" data-act="cust" data-id="${esc(e.cid)}">${esc(c.name)}</button>` : '<span class="small mute">לא זוהה לקוח בכותרת</span>'}</div>
    ${e.loc ? `<p style="margin:0 0 8px"><a href="${waze(e.loc)}" target="_blank" rel="noopener">${esc(e.loc)}</a></p>` : ''}${e.desc ? `<div class="card sand txt" style="padding:10px 12px;margin-bottom:10px">${esc(e.desc)}</div>` : ''}
    ${e.kind === 'delivery' && c ? (ords.length ? `<p style="margin:0">יש הזמנה לאותו יום: ${ords.map(([oid, o]) => `<button class="linkbtn" data-act="order" data-id="${esc(oid)}">הזמנה ${o.no}</button>`).join(', ')}</p>` : `<p style="margin:0 0 8px">אין הזמנה של ${esc(c.name)} ליום הזה.</p><button class="btn y" data-act="calorder" data-id="${esc(e.cid)}" data-d="${e.date}">הזמנה חדשה ליום הזה</button>`) : ''}`
  })
}

/* ---------- deposit (חוק הפיקדון) with Makor Yarok: cans and bottles per quarter, the ministry report ---------- */
async function loadDep(force, quiet) {
  if (DEPBUSY) return; DEPBUSY = true; DEPERR = ''; if (!quiet || !DEP) draw()
  try { DEP = await api('deposit' + (force ? '?force=1' : '')); if (force) toast('עודכן') }
  catch (e) { if (!e.quiet) DEPERR = e.msg || 'הנתונים לא נטענו' }
  finally { DEPBUSY = false; draw(); paintM() }
}
async function dlFile(path, btn) {
  if (btn) btn.setAttribute('aria-busy', 'true')
  try {
    const r = await fetch('/manage/api/' + path, { headers: { authorization: 'Bearer ' + TOK } })
    if (!r.ok) { let j = {}; try { j = await r.json() } catch (e) {} throw { msg: j.error || 'שגיאה ' + r.status } }
    const cd = r.headers.get('content-disposition') || '', m = cd.match(/filename\*=UTF-8''([^;]+)/), name = m ? decodeURIComponent(m[1]) : 'דוח פיקדון.xlsx'
    const url = URL.createObjectURL(await r.blob()), a = document.createElement('a')
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000)
    toast('הקובץ ירד: ' + name)
  } catch (e) { toast(e.msg || 'ההורדה נכשלה') }
  finally { if (btn && btn.isConnected) btn.removeAttribute('aria-busy') }
}
const DMAT = { metal: 'פחיות (מתכת)', glass: 'בקבוקים (זכוכית)', plastic: 'פלסטיק' }
const QL = q => ['ינואר–מרץ', 'אפריל–יוני', 'יולי–ספטמבר', 'אוקטובר–דצמבר'][+q.slice(-1) - 1] + ' ' + q.slice(0, 4)
const dFull = s => s ? (+s.slice(8, 10)) + '.' + (+s.slice(5, 7)) + '.' + s.slice(0, 4) : '—'
const depPill = (st, due, sent, end) => st === 'sent' ? `<span class="pill ok">נשלח ב־${dFull(sent)}</span>` : st === 'late' ? `<span class="pill bad">באיחור: היה צריך עד ${dFull(due)}</span>` : st === 'due' ? `<span class="pill warn">לשלוח עד ${dFull(due)}</span>` : `<span class="pill">עוד רץ, נגמר ב־${dFull(end)}</span>`
const depQ = () => { if (!DEP) return null; const qs = DEP.quarters; let R = qs.find(x => x.q === SEL.dq); if (!R) R = qs.find(x => x.state === 'late' || x.state === 'due') || qs[qs.length - 1]; return R }
function depMail(R) {
  const c = DEP.cfg, vr = +(S.settings.vatRate || 18) / 100
  const body = `שלום,\n\nמצורף הדוח הרבעוני לפי חוק הפיקדון של ${c.co.name} (ח.פ. ${c.co.hp}) לרבעון ${R.q} (${QL(R.q)}).\nסה״כ נמכרו ${nf0.format(R.n)} מכלי משקה: ${Object.keys(DMAT).filter(m => R.tot[m].s + R.tot[m].l).map(m => DMAT[m] + ' ' + nf0.format(R.tot[m].s + R.tot[m].l)).join(', ') || 'אין'}.\nלתשלום לפי ההסכם: ${nf2.format(R.pay.total)} ₪ + מע״מ (${nf2.format(R.pay.total * (1 + vr))} ₪ כולל מע״מ).\n\nתודה,\n${c.co.contact}\n${c.co.name}\n${c.co.phone}`
  return 'mailto:' + encodeURIComponent(c.email || '') + '?subject=' + encodeURIComponent(`דוח פיקדון רבעוני ${R.q} - ${c.co.name}`) + '&body=' + encodeURIComponent(body)
}
function vDeposit() {
  const hd = `<div class="hd"><h1>פיקדון</h1><span class="small mute">דיווח למקור ירוק לפי חוק הפיקדון</span><span class="sp"></span>${DEP ? `<select id="dqsel" style="width:auto">${DEP.quarters.slice().reverse().map(x => `<option value="${x.q}"${depQ() && x.q === depQ().q ? ' selected' : ''}>${QL(x.q)}</option>`).join('')}</select>` : ''}<button class="btn sm" data-act="depreload">רענון</button></div>`
  if (!DEP) return hd + `<div class="note">${DEPERR ? esc(DEPERR) + ' <button class="btn sm" data-act="depreload">שוב</button>' : 'טוען…'}</div>`
  const R = depQ(), c = DEP.cfg, vr = +(S.settings.vatRate || 18) / 100, own = ME().role === 'owner'
  if (!R) return hd + `<div class="note">השירות של מקור ירוק מתחיל ב־${dFull(DEP.cfg.start)}. הרבעון הראשון יופיע כאן מאז.</div>`
  const Y = DEP.years.find(y => y.y === R.q.slice(0, 4))
  const by = m => R.tot[m].s + R.tot[m].l
  const src = R.src.map(x => `<tr class="${x.skipped ? 'mute' : ''}"><td class="t">${dHe(x.date)}</td><td>${x.kind === 'order' ? `<button class="linkbtn" data-act="order" data-id="${esc(x.id)}" style="min-height:0">${esc(x.ref)}</button>` : esc(x.ref)}<div class="small mute">${esc(x.customer)}</div></td><td>${esc(x.text)}${x.big ? ' <span class="pill">1.5–5 ל׳</span>' : ''}</td><td>${esc(DMAT[x.mat])}</td><td class="n">${x.skipped ? '<s>' + int(x.n) + '</s>' : int(x.n)}</td><td><button class="linkbtn" data-act="depskip" data-id="${esc(x.key)}" data-s="${x.skipped ? '0' : '1'}" style="min-height:0">${x.skipped ? 'להחזיר' : 'לא לספור'}</button></td></tr>`).join('')
  return hd + `${DEP.morningError ? `<div class="note"><span><b>מורנינג:</b> ${esc(DEP.morningError)}</span></div>` : ''}
  <div class="card" style="margin-bottom:16px"><div class="hd" style="margin-bottom:6px"><h2>${QL(R.q)}</h2>${depPill(R.state, R.due, R.sent, R.to)}</div>
   <div class="kpis" style="margin:10px 0">${kpi('פחיות', int(by('metal')), 'מתכת')}${kpi('בקבוקים', int(by('glass')), 'זכוכית')}${by('plastic') ? kpi('פלסטיק', int(by('plastic'))) : ''}${kpi('סה״כ מכלים', int(R.n), R.pending.length ? 'ועוד ' + nf0.format(R.pending.reduce((a, p) => a + p.n, 0)) + ' בהזמנות שלא נמסרו' : '')}${kpi('לתשלום למקור ירוק', money(R.pay.total * (1 + vr)), `כולל מע״מ · ${nf0.format(R.n)} × ${c.price} ₪${R.pay.fee ? ' + דמי טיפול ' + nf0.format(R.pay.fee) + ' ₪' : ''}`)}${kpi('פיקדון לגבות מהלקוחות', money(R.pay.deposit), nf0.format(R.n) + ' × ' + nf0.format(c.deposit * 100) + ' אג׳')}</div>
   <div class="hd" style="margin:0"><button class="btn y" data-act="depdl" data-id="${R.q}">הורדת הדוח הרבעוני (אקסל)</button>${c.email ? `<a class="btn" href="${esc(depMail(R))}">מייל למקור ירוק</a>` : ''}${R.sent ? `<button class="btn" data-act="depunsent" data-id="${R.q}">ביטול הסימון "נשלח"</button>` : `<button class="btn g" data-act="depsent" data-id="${R.q}">סימנתי: נשלח למקור ירוק</button>`}</div>
   <p class="small mute" style="margin:10px 0 0">${R.state === 'open' ? `הרבעון עוד רץ, והמספרים יגדלו עד ${dFull(R.to)}. את הדוח שולחים אחרי סוף הרבעון ועד ${dFull(R.due)}.` : `מורידים את הדוח (בתבנית של המשרד, עם הפרטים והכמויות), שולחים אותו במייל${c.email ? ' ל־' + esc(c.email) : ''} יחד עם התשלום, ומסמנים כאן שנשלח. עד שמסמנים, תגיע תזכורת לטלפון.`}</p></div>
  <div class="sec"><h2>מה נספר ברבעון</h2><div class="card scroll">${R.src.length ? `<table class="t2"><thead><tr><th>תאריך</th><th>מאיפה</th><th>שורה</th><th>סוג</th><th class="n">מכלים</th><th></th></tr></thead><tbody>${src}</tbody></table>` : '<p class="mute" style="margin:0">עוד אין ברבעון הזה הזמנות שנמסרו או חשבוניות עם פחיות או בקבוקים.</p>'}</div>
   <p class="small mute">נספרות הזמנות שנמסרו עם מוצר בפחית, בבקבוק או בארגז (או שורה שכתוב בה פחית או בקבוק), לפי תאריך המסירה, וחשבוניות מס במורנינג עם שורות כאלה. הזמנה שהחשבונית שלה כבר נספרת לא נספרת פעמיים. חביות לא נכנסות לחוק. שורה שנקראה בטעות: "לא לספור".</p></div>
  ${R.pending.length ? `<div class="sec"><h2>עוד לא נמסרו</h2><div class="card"><div class="list">${R.pending.map(p => `<div class="li click" data-act="order" data-id="${esc(p.id)}"><span class="grow">הזמנה ${p.no} · ${esc(p.customer)}${p.due ? ' · אספקה ' + dHe(p.due) : ''}</span><b class="t">${nf0.format(p.n)}</b></div>`).join('')}</div></div><p class="small mute">ייספרו כשיסומנו "נמסרה".</p></div>` : ''}
  <div class="sec"><h2>מכירות שלא עוברות בהזמנות או במורנינג</h2><form class="card f2" data-form="depextra" data-q="${R.q}" style="align-items:end"><label>מה${sel('mat', [['metal', 'פחיות'], ['glass', 'בקבוקים'], ['plastic', 'פלסטיק']], 'metal')}</label><label>גודל${sel('big', [['0', '100 מ״ל עד 1.5 ל׳'], ['1', '1.5 עד 5 ל׳']], '0')}</label><label>כמה מכלים<input name="n" type="number" step="1" inputmode="numeric" required></label><label>הערה<input name="note" maxlength="80" placeholder="למשל מכירות בפאב"></label><button class="btn">הוספה</button></form>
   ${R.extra.length ? `<div class="card scroll" style="margin-top:10px"><table class="t2"><tbody>${R.extra.map(e => `<tr><td>${esc(DMAT[e.mat])}${e.big ? ' · 1.5–5 ל׳' : ''}</td><td class="n">${int(e.n)}</td><td>${esc(e.note || '')}</td><td class="small mute">${esc(e.by || '')}</td><td><button class="linkbtn" data-act="depextradel" data-id="${esc(e.id)}" data-q="${R.q}">מחיקה</button></td></tr>`).join('')}</tbody></table></div>` : ''}
   <p class="small mute">למשל פחיות ובקבוקים שנמכרו בפאב, או מכירות מלפני 18.10.2026 שלא נרשמו במורנינג. אפשר גם מספר במינוס, לתיקון.</p></div>
  ${Y ? `<div class="sec"><h2>הדוח השנתי ${Y.y}</h2><div class="card"><div class="hd" style="margin-bottom:6px">${depPill(Y.state, Y.due, Y.sent, Y.y + '-12-31')}<span class="small mute">${nf0.format(Y.n)} מכלים ${Y.quarters.length === 1 ? 'ברבעון אחד' : 'ב־' + Y.quarters.length + ' רבעונים'}</span></div>
   <p style="margin:6px 0 12px">בסוף השנה: מורידים את הדוח השנתי, שולחים אותו לרואה החשבון יחד עם חוות הדעת (נספח ד׳) לחתימה, ואת שניהם שולחים למקור ירוק עד ${dFull(Y.due)}.</p>
   <div class="hd" style="margin:0"><button class="btn${Y.state === 'open' ? '' : ' y'}" data-act="depdly" data-id="${Y.y}">הורדת הדוח השנתי (אקסל)</button>${Y.sent ? `<button class="btn" data-act="depunsenty" data-id="${Y.y}">ביטול הסימון "נשלח"</button>` : (Y.state !== 'open' ? `<button class="btn g" data-act="depsenty" data-id="${Y.y}">סימנתי: נשלח למקור ירוק</button>` : '')}</div></div></div>` : ''}
  ${own ? `<div class="sec"><h2>הגדרות ההסכם</h2><form class="card stack-f" data-form="depcfg">
   <div class="f2"><label>תחילת השירות<input name="start" type="date" value="${esc(c.start)}"></label><label>מחיר למכל, בלי מע״מ (₪)<input name="price" type="number" step="0.001" value="${esc(c.price)}"></label><label>דמי טיפול לרבעון (₪)<input name="fee" type="number" step="1" value="${esc(c.fee)}"></label><label>דמי הטיפול מתחת ל… מכלים<input name="feeUnder" type="number" step="1" value="${esc(c.feeUnder)}"></label></div>
   <div class="f2"><label>הדוח הרבעוני עד היום ה… בחודש<input name="dueDay" type="number" min="1" max="28" value="${esc(c.dueDay)}"></label><label>הדוח השנתי עד (חודש-יום)<input name="annualDue" dir="ltr" value="${esc(c.annualDue)}" placeholder="01-10"></label><label>פיקדון למכל (₪)<input name="deposit" type="number" step="0.01" value="${esc(c.deposit)}"></label><label>בקבוקים בארגז<input name="crate" type="number" value="${esc(c.crate)}"></label></div>
   <label>המייל של מקור ירוק לדיווחים<input name="email" type="email" dir="ltr" value="${esc(c.email)}"></label>
   <fieldset><legend>הפרטים שנכנסים לראש הדוח</legend><div class="f2">${[['name', 'שם החברה'], ['hp', 'ח.פ.'], ['addr', 'כתובת'], ['contact', 'איש קשר'], ['mail', 'מייל'], ['phone', 'טלפון'], ['signer', 'מורשה החתימה']].map(([k, l]) => `<label>${l}<input name="co_${k}" value="${esc(c.co[k] || '')}"${['hp', 'mail', 'phone'].includes(k) ? ' dir="ltr"' : ''}></label>`).join('')}</div></fieldset>
   <div><button class="btn">שמירה</button></div><p class="small mute" style="margin:0">לפי ההסכם: ${c.price} ₪ + מע״מ לכל מכל, ועוד ${nf0.format(c.fee)} ₪ לרבעון מתחת ל־${nf0.format(c.feeUnder)} מכלים. אם מקור ירוק יסכימו ל־90 יום לדוח השנתי, משנים כאן ל־03-31.</p></form></div>` : ''}`
}

/* ---------- the report for the accountant: every income and expense, and nothing left out on the way ---------- */
// The loop: a supplier mail reaches office.mezeg → Morning (a draft, then approved) → the accountant. Every step is checked here.
let BK = null, BKERR = '', BKBUSY = false, BKSEND = null
async function loadBooks(force, quiet) {
  if (BKBUSY) return; BKBUSY = true; BKERR = ''; if (!quiet) draw()
  try { BK = await api('books' + (force ? '?force=1' : '')); BK.loadedAt = Date.now(); if (force) toast('עודכן ממורנינג ומהתיבה') }
  catch (e) { if (!e.quiet) BKERR = e.msg || 'הדוח לא נטען' }
  finally { BKBUSY = false; draw(); paintM() }
}
const ACCT_T = [305, 320, 330, 400]
const liveDoc = d => ![3, 4].includes(+d.status)
const perOf = m => { const [y, mm] = m.split('-').map(Number); return y + '-' + String(mm - ((mm - 1) % 2)).padStart(2, '0') }
const perLbl = p => HM[+p.slice(5) - 1] + '–' + HM[+p.slice(5)] + ' ' + p.slice(0, 4)
const ilDay = ms => ms ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)) : ''
const ilTime = ms => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' }).format(new Date(ms))
function bkPeriods() {
  const cur = S.today.slice(0, 7), ms = []; for (let m = '2026-10'; m <= cur; m = nextM(m)) ms.push(m)
  const ps = [...new Set(ms.map(perOf))].reverse()
  return [...ps.map(p => ['p:' + p, 'תקופת מע״מ ' + perLbl(p)]), ...ms.slice().reverse().map(m => ['m:' + m, mLabel(m)]), ['all', 'הכול, מ־18.10.2026']]
}
const bkSel = () => { const v = SEL.bp; return bkPeriods().some(([k]) => k === v) ? v : 'p:' + perOf(S.today.slice(0, 7)) }
const inPer = (P, m) => P === 'all' || (!!m && (P[0] === 'p' ? perOf(m) === P.slice(2) : m === P.slice(2)))
const BANKW = { nodoc: 'לא צריך מסמך', personal: 'פרטי, לא של העסק', owner: 'הלוואת בעלים או העברה בין חשבונות', other: 'אחר' }
const SKIPW = { not: 'לא חשבונית', dup: 'כפילות, או נמחק במכוון', manual: 'הוזן במורנינג ידנית', other: 'אחר' }
// where each document stands with the accountant
// ok: sent (and, once the hourly check found it in Sent with no bounce, verified). bad: the mail bounced or never left.
// old: from before the check began, left to Ben. queue: new, the check sends it within the hour.
function acctOf(key, d) {
  const s = BK.sent[key], A = BK.auto || {}
  if (s) {
    const v = s.ver && s.ver.st, day = dHe(ilDay(s.at))
    if (s.how === 'manual') return { st: 'ok', txt: 'סומן כנשלח ' + day, by: s.by }
    if (v === 'bounce') return { st: 'bad', txt: 'המייל חזר, לא נמסר', by: s.by }
    if (v === 'missing') return { st: 'bad', txt: 'לא נמצא בדואר היוצא', by: s.by }
    if (v === 'ok') return { st: 'ok', txt: 'נשלח ואומת ' + day, by: s.by }
    return { st: 'ok', txt: 'נשלח ' + day + (A.on ? ', יאומת בבדיקה הבאה' : ''), by: s.by }
  }
  if (key[0] === 'd' && BK.cfg.autoFrom && ilDay(d.created) >= BK.cfg.autoFrom) return { st: 'auto', txt: 'מורנינג שולח לבד' }
  if (key[0] === 'e' && !d.file) return { st: 'nofile', txt: 'אין קובץ במורנינג' }
  if (A.on && (A.base || {})[key]) return { st: 'old', txt: 'לא נשלח, מלפני השליחה האוטומטית' }
  if (A.on && BK.cfg.autoSend && Date.now() - (d.created || 0) < 3 * 3600e3) return { st: 'queue', txt: 'יישלח אוטומטית' }
  return { st: 'no', txt: 'לא נשלח' }
}
const acctPill = (key, d) => {
  const a = acctOf(key, d), cls = { ok: 'ok', nofile: 'warn', bad: 'bad', no: 'bad' }[a.st] || ''
  const tip = a.st === 'auto' ? 'לפי ההגדרה במורנינג: העתק מכל מסמך לרואה החשבון' : a.st === 'queue' ? 'הבדיקה האוטומטית שולחת מסמך חדש 20 דקות אחרי שנוצר במורנינג' : (a.by || '')
  return `<span class="pill ${cls}" title="${esc(tip)}">${a.txt}</span>`
}
// everything the report needs, computed once per draw
function bkCalc() {
  const P = bkSel(), docs = BK.docs || [], exps = BK.expenses || [], drafts = BK.drafts || [], mails = BK.mails || []
  const itemName = k => { const [t, id] = [k[0], k.slice(2)]; if (t === 'r') { const d = drafts.find(x => x.id === id); return d ? { kind: 'טיוטה', d } : null } const e = exps.find(x => x.id === id); return e ? { kind: 'אושרה', d: e } : null }
  const acctAllDocs = [...docs.filter(d => ACCT_T.includes(+d.type)).map(d => ['d:' + d.id, d]), ...exps.map(e => ['e:' + e.id, e])]
  const byAcct = st => acctAllDocs.filter(([k, d]) => acctOf(k, d).st === st)
  const unsent = byAcct('no'), old = byAcct('old'), bad = byAcct('bad')
  const A = BK.auto || {}, stale = !!(A.on && A.run && Date.now() - A.run.at > 3 * 3600e3)
  const tillMiss = (BK.pub && BK.pub.missing) || []
  const noFile = exps.filter(e => acctOf('e:' + e.id, e).st === 'nofile')
  const now = Date.now()
  const mailSt = m => m.items.length ? 'in' : m.skip ? 'skip' : m.appFwd && now - m.appFwd.at < 60 * 60e3 ? 'wait' : m.appFwd || (m.forwardedAt || []).length ? 'sent' : m.invoice ? 'missing' : m.maybe ? 'maybe' : 'other'
  const missing = mails.filter(m => mailSt(m) === 'missing'), waiting = mails.filter(m => mailSt(m) === 'wait'), lost = mails.filter(m => mailSt(m) === 'sent' && m.invoice), maybe = mails.filter(m => mailSt(m) === 'maybe' && BK.auto && BK.auto.since && m.at >= BK.auto.since)
  const items = Object.entries(BK.items || {}).map(([id, x]) => ({ id, ...x }))
  // bank and card lines with no document in Morning: new ones one by one, older ones as one line
  const bFrom = BK.bankSince ? addDays(ilDay(BK.bankSince), -3) : S.today
  const rcpts = BK.receipts || [], rcIds = new Set(rcpts.map(x => x.id))
  const bOpen = ((BK.bank && BK.bank.rows) || []).filter(r => r.st === 'open' && !rcIds.has(r.id)), bNew = bOpen.filter(r => r.date >= bFrom), bOld = bOpen.filter(r => r.date < bFrom)
  const issues = rcpts.length + bNew.length + (bOld.length ? 1 : 0) + (BK.bankError ? 1 : 0) + (!BK.gmail.configured ? 1 : 0) + (BK.gmail.error ? 1 : 0) + drafts.length + missing.length + lost.length + maybe.length + (BK.deals || []).length + (unsent.length ? 1 : 0) + noFile.length + items.length + (BK.draftsError ? 1 : 0) + bad.length + tillMiss.length + (stale ? 1 : 0) + (BK.pubError ? 1 : 0)
  const pd = docs.filter(d => inPer(P, d.date.slice(0, 7))).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (+a.number) - (+b.number)))
  const pe = exps.filter(e => inPer(P, e.reportMonth || e.month)).sort((a, b) => (a.date < b.date ? -1 : 1))
  const pr = drafts.filter(d => inPer(P, d.reportMonth || d.date.slice(0, 7)))
  const pm = mails.filter(m => inPer(P, ilDay(m.at).slice(0, 7)))
  const sg = d => (+d.type === 330 ? -1 : 1), inv = pd.filter(d => [305, 320, 330].includes(+d.type) && liveDoc(d))
  const tot = {
    inc: sum(inv, d => sg(d) * Math.abs(+d.exVat)), incVat: sum(inv, d => sg(d) * Math.abs(+d.vat)),
    paid: sum(pd.filter(d => [400, 320].includes(+d.type) && liveDoc(d)), d => Math.abs(+d.total)),
    exp: sum(pe.filter(e => e.category !== 'פקדון'), e => +e.exVat), expVat: sum(pe, e => +e.deductibleVat), dep: sum(pe.filter(e => e.category === 'פקדון'), e => +e.exVat),
    drafts: sum(pr, d => +d.total),
  }
  const acctDocs = [...pd.filter(d => ACCT_T.includes(+d.type)).map(d => ['d:' + d.id, d]), ...pe.map(e => ['e:' + e.id, e])]
  tot.sentN = acctDocs.filter(([k, d]) => ['ok', 'auto'].includes(acctOf(k, d).st)).length; tot.allN = acctDocs.length
  const pp = ((BK.pub && BK.pub.days) || []).filter(x => inPer(P, x.date.slice(0, 7))), ppm = tillMiss.filter(ds => inPer(P, ds.slice(0, 7)))
  tot.pub = sum(pp, x => x.total); tot.pubDays = pp.length
  const pb = ((BK.bank && BK.bank.rows) || []).filter(r => inPer(P, r.date.slice(0, 7)))
  return { P, rcpts, itemName, unsent, old, bad, stale, tillMiss, noFile, mailSt, missing, lost, maybe, waiting, items, issues, bOpen, bNew, bOld, bFrom, pb, pd, pe, pr, pm, pp, ppm, tot }
}
function vBooks() {
  const note = finNote()
  if (!S.morning.configured) return `<div class="hd"><h1>דוח לרו״ח</h1></div>${note}`
  if (!BK) return `<div class="hd"><h1>דוח לרו״ח</h1></div>${BKERR ? `<div class="note"><span><b>הדוח לא נטען:</b> ${esc(BKERR)}</span><span class="sp"></span><button class="btn sm" data-act="bkreload">שוב</button></div>` : '<div class="note">בודק את מורנינג ואת תיבת המייל…</div>'}`
  const C = bkCalc(), own = ME().role === 'owner', G = BK.gmail
  const exp = (e, draft) => `<tr><td class="t" data-l="תאריך">${dHe(e.date)}</td><td data-l="ספק">${esc(e.supplier || '—')}${draft ? ' <span class="pill warn">טיוטה, לא אושרה</span>' : ''}</td><td class="t" data-l="מס׳">${esc(e.number || '')}</td><td data-l="סוג">${esc(e.category || '')}</td><td class="n" data-l="בלי מע״מ">${draft ? '—' : money(e.exVat)}</td><td class="n" data-l="מע״מ">${draft ? money(e.vat) : money(e.deductibleVat)}</td><td class="n" data-l="סה״כ">${money(e.total)}</td><td data-l="רואה חשבון">${draft ? '<span class="small mute">אחרי אישור</span>' : acctPill('e:' + e.id, e)}</td><td data-l="">${e.file ? `<a class="small" href="${esc(e.file)}" target="_blank" rel="noopener">קובץ</a>` : ''}</td></tr>`
  const payOf = d => +d.type === 305 ? (+d.opened > 0 && +d.status === 0 ? `<span class="pill ${days(d.date, S.today) > 45 ? 'bad' : 'warn'}">פתוחה ${money(+d.opened)}</span>` : '<span class="pill ok">שולמה</span>') : +d.type === 300 ? (+d.status === 0 ? '<span class="pill">פתוח</span>' : '<span class="pill">נסגר</span>') : ''
  const docRow = d => { const k = 'd:' + d.id, sg = +d.type === 330 ? -1 : 1; return `<tr><td class="t" data-l="תאריך">${dHe(d.date)}</td><td data-l="מסמך">${esc(d.typeName)} <span class="t">${esc(d.number)}</span>${!liveDoc(d) ? ' <span class="pill">בוטל</span>' : ''}</td><td data-l="לקוח">${esc(d.client)}</td><td class="n" data-l="בלי מע״מ">${+d.type === 400 ? '—' : money(sg * Math.abs(+d.exVat))}</td><td class="n" data-l="מע״מ">${+d.type === 400 ? '—' : money(sg * Math.abs(+d.vat))}</td><td class="n" data-l="סה״כ">${money(sg * Math.abs(+d.total))}</td><td data-l="תשלום">${payOf(d)}</td><td data-l="רואה חשבון">${ACCT_T.includes(+d.type) ? acctPill(k, d) : '<span class="small mute">לא נשלח לרו״ח</span>'}</td><td data-l="">${d.pdf ? `<a class="small" href="${esc(d.pdf)}" target="_blank" rel="noopener">PDF</a>` : ''}</td></tr>` }
  const mailRow = m => {
    const st = C.mailSt(m), it = m.items.map(C.itemName).filter(Boolean)
    const stTxt = st === 'in' ? it.map(x => `<span class="pill ${x.kind === 'אושרה' ? 'ok' : 'warn'}">${x.kind}: ${esc(x.d.supplier || 'בלי ספק')}${x.d.total ? ' ' + nf0.format(Math.abs(x.d.total)) + ' ₪' : ''}</span>`).join(' ') || '<span class="pill ok">במורנינג</span>'
      : st === 'skip' ? `<span class="pill">סומן: ${esc(SKIPW[m.skip.why] || m.skip.why)}</span> <button class="linkbtn" data-act="mailunskip" data-id="${esc(m.id)}">ביטול</button>`
      : st === 'wait' ? `<span class="pill">הועבר ב־${ilTime(m.appFwd.at)}, מחכה למורנינג</span>`
      : st === 'sent' ? `<span class="pill">כבר הועבר למורנינג</span>`
      : st === 'maybe' ? `<span class="pill warn">לבדוק אם זו חשבונית</span>`
      : st === 'missing' ? `<span class="pill bad">לא הגיע למורנינג</span>` : '<span class="small mute">לא נראה כמו חשבונית</span>'
    const acts = st === 'sent' ? `<div class="small" style="margin-top:4px"><button class="linkbtn" data-act="mailfwd" data-id="${esc(m.id)}" data-again="1">להעביר שוב</button></div>` : st === 'missing' || st === 'maybe' || st === 'other' ? `<div class="small" style="margin-top:4px"><button class="linkbtn" data-act="mailfwd" data-id="${esc(m.id)}">להעביר למורנינג</button> · <button class="linkbtn" data-act="mailskipm" data-id="${esc(m.id)}">${st === 'other' ? 'סימון כטופל' : 'זו לא חשבונית / טופל'}</button></div>` : ''
    return `<tr><td class="t" data-l="התקבל">${dHe(ilDay(m.at))} <span class="small mute">${ilTime(m.at)}</span></td><td data-l="מאת">${esc(m.fromName || m.from)}<div class="small mute" dir="ltr" style="text-align:start">${esc(m.from)}</div></td><td data-l="נושא">${esc(m.subject || '(בלי נושא)')}<div class="small mute">${m.files.map(f => esc(f.name)).join(' · ')}</div></td><td data-l="במורנינג">${stTxt}${acts}</td></tr>`
  }
  // what is open, across all months since 18.10
  const al = []
  if (!G.configured) al.push(`<div class="alert"><span class="pill bad">תיבה</span><div class="grow">תיבת המייל office.mezeg עוד לא מחוברת לאפליקציה, ולכן אי אפשר לבדוק שכל חשבונית שהגיעה במייל נכנסה למורנינג, ואי אפשר לשלוח לרו״ח. ${own ? '<a href="#settings">חיבור בהגדרות</a>' : 'בן מחבר אותה בהגדרות.'}</div></div>`)
  if (G.error) al.push(`<div class="alert"><span class="pill bad">תיבה</span><div class="grow">התיבה לא נבדקה: ${esc(G.error)}</div></div>`)
  if (BK.draftsError) al.push(`<div class="alert"><span class="pill bad">מורנינג</span><div class="grow">הטיוטות לא נטענו: ${esc(BK.draftsError)}</div></div>`)
  for (const d of (BK.drafts || []).slice().sort((a, b) => a.created - b.created)) al.push(`<div class="alert"><span class="pill warn">טיוטה</span><div class="grow">במורנינג מחכה לאישור${d.empty ? ' (מורנינג לא זיהה את הפרטים)' : d.defaults ? ' (לבדוק ספק וסיווג)' : ''}: <b>${esc(d.supplier || 'בלי ספק')}</b>${d.number ? ' ' + esc(d.number) : ''}${d.total ? ', ' + money(d.total) : ''} · נכנסה ${dHe(ilDay(d.created))}${d.file ? ` · <a href="${esc(d.file)}" target="_blank" rel="noopener">הקובץ</a>` : ''}<div class="small mute">מאשרים או מוחקים במורנינג, בהוצאות ← טיוטות.</div></div></div>`)
  for (const m of C.missing) al.push(`<div class="alert"><span class="pill bad">מייל</span><div class="grow">חשבונית במייל שלא הגיעה למורנינג: <b>${esc(m.fromName || m.from)}</b>, "${esc(m.subject)}" · ${dHe(ilDay(m.at))}<div class="small" style="margin-top:2px"><button class="linkbtn" data-act="mailfwd" data-id="${esc(m.id)}">להעביר למורנינג</button> · <button class="linkbtn" data-act="mailskipm" data-id="${esc(m.id)}">זו לא חשבונית / טופל</button></div></div></div>`)
  for (const m of C.lost) al.push(`<div class="alert"><span class="pill warn">מייל</span><div class="grow">חשבונית שהועברה למורנינג, ולא נמצאו לה שם טיוטה או הוצאה: <b>${esc(m.fromName || m.from)}</b>, "${esc(m.subject)}" · ${dHe(ilDay(m.at))}. לחפש אותה קודם במורנינג, כדי לא ליצור כפילות.<div class="small" style="margin-top:2px"><button class="linkbtn" data-act="mailfwd" data-id="${esc(m.id)}" data-again="1">להעביר שוב</button> · <button class="linkbtn" data-act="mailskipm" data-id="${esc(m.id)}">טופל</button></div></div></div>`)
  for (const m of C.maybe) al.push(`<div class="alert"><span class="pill warn">מייל</span><div class="grow">לא ברור אם יש כאן חשבונית, ולכן לא הועבר למורנינג: <b>${esc(m.fromName || m.from)}</b>, "${esc(m.subject)}" · ${dHe(ilDay(m.at))}<div class="small" style="margin-top:2px"><button class="linkbtn" data-act="mailfwd" data-id="${esc(m.id)}">זו חשבונית, להעביר למורנינג</button> · <button class="linkbtn" data-act="mailskipm" data-id="${esc(m.id)}">זו לא חשבונית / טופל</button></div></div></div>`)
  for (const m of C.waiting) al.push(`<div class="alert"><span class="pill">מייל</span><div class="grow">הועבר למורנינג ב־${ilTime(m.appFwd.at)}: "${esc(m.subject)}". הטיוטה מופיעה בדרך כלל תוך כמה דקות.</div></div>`)
  for (const x of C.rcpts) al.push(`<div class="alert"><span class="pill bad">קבלה</span><div class="grow"><b>${esc(x.client)}</b> העביר ${money(x.amount)} ב־${dHe(x.date)} על ${esc(x.description.replace('תשלום על ', ''))}${x.withheld ? ` (ועוד ${money(x.withheld)} ניכוי במקור)` : ''}, והחשבונית עדיין פתוחה במורנינג. מומלץ להפיק קבלה.<div style="margin-top:6px"><button class="btn sm y" data-act="rcptm" data-id="${esc(x.id)}">טיוטת הקבלה</button> <button class="linkbtn" data-act="bankskipm" data-id="${esc(x.id)}">כבר טופל / לא צריך</button></div></div></div>`)
  for (const x of BK.deals || []) al.push(`<div class="alert"><span class="pill bad">חשבונית מס</span><div class="grow"><b>${esc(x.client)}</b> שילם על חשבון עסקה ${esc(x.number)} (${money(Math.abs(x.total))}, קבלה ${esc(x.receipts.map(r => r.number).join(', '))}), ועוד לא הופקה חשבונית מס. מפיקים אותה במורנינג מתוך חשבון העסקה.</div></div>`)
  for (const e of C.noFile) al.push(`<div class="alert"><span class="pill warn">קובץ</span><div class="grow">הוצאה בלי קובץ במורנינג, אי אפשר לשלוח אותה: ${esc(e.supplier)} ${esc(e.number)} · ${dHe(e.date)} · ${money(e.total)} <button class="linkbtn" data-act="acctmark" data-id="${esc('e:' + e.id)}">סימון כנשלח</button></div></div>`)
  if (C.unsent.length) al.push(`<div class="alert"><span class="pill bad">רו״ח</span><div class="grow"><b>${C.unsent.length === 1 ? 'מסמך אחד' : C.unsent.length + ' מסמכים'}</b> עוד לא נשלחו לרואה החשבון (${C.unsent.filter(([k]) => k[0] === 'd').length} הכנסות, ${C.unsent.filter(([k]) => k[0] === 'e').length} הוצאות).${BK.cfg.to ? '' : ' צריך קודם להזין את כתובת המייל של רואה החשבון בהגדרות.'}<div style="margin-top:6px"><button class="btn sm y" data-act="acctall"${!G.configured || !BK.cfg.to || BKSEND ? ' disabled' : ''}>${BKSEND ? `שולח… ${BKSEND.done} מתוך ${BKSEND.total}` : 'שליחת כולם לרו״ח'}</button></div></div></div>`)
  for (const [k, d] of C.bad) al.push(`<div class="alert"><span class="pill bad">רו״ח</span><div class="grow">${acctOf(k, d).txt}: ${esc(k[0] === 'd' ? d.typeName + ' ' + d.number + ' · ' + d.client : 'הוצאה ' + d.supplier + (d.number ? ' ' + d.number : ''))} · ${money(Math.abs(+d.total))}<div class="small" style="margin-top:2px"><button class="linkbtn" data-act="acctresend" data-id="${esc(k)}">לשלוח שוב</button> · <button class="linkbtn" data-act="acctmark" data-id="${esc(k)}">הגיע אליו בדרך אחרת</button></div></div></div>`)
  if (C.stale) al.push(`<div class="alert"><span class="pill bad">בדיקה</span><div class="grow">הבדיקה האוטומטית לא רצה מאז ${dHe(ilDay(BK.auto.run.at))} ${ilTime(BK.auto.run.at)}. עד שהיא חוזרת, שום דבר לא נשלח לבד ואין התראות.</div></div>`)
  if (BK.pubError) al.push(`<div class="alert"><span class="pill bad">פאב</span><div class="grow">${esc(BK.pubError)}</div></div>`)
  for (const ds of C.tillMiss) al.push(`<div class="alert"><span class="pill warn">קופה</span><div class="grow">אין סגירת קופה בפאב ל־${dHe(ds)}, ובאותו יום עבדו בפאב. מזינים אותה באפליקציית הפאב, במסך סגירת קופה.</div></div>`)
  if (BK.bankError) al.push(`<div class="alert"><span class="pill bad">בנק</span><div class="grow">הבנק והכרטיס לא נבדקו: ${esc(BK.bankError)}</div></div>`)
  for (const r of C.bNew) al.push(`<div class="alert"><span class="pill bad">${r.dir === 'in' ? 'נכנס' : r.src === 'bank' ? 'בנק' : 'כרטיס'}</span><div class="grow">${r.dir === 'in' ? 'כסף נכנס לבנק בלי קבלה במורנינג' : 'חיוב בלי מסמך במורנינג'}: <b>${esc(r.name)}</b> ${money(r.amount)} · ${dHe(r.date)}${r.desc ? ' · ' + esc(r.desc) : ''}<div class="small" style="margin-top:2px">${r.dir === 'in' ? 'מפיקים קבלה במורנינג' : 'מעלים את החשבונית למורנינג (או שולחים אותה לתיבה)'}, והשורה נסגרת לבד. · <button class="linkbtn" data-act="bankskipm" data-id="${esc(r.id)}">לא צריך מסמך</button></div></div></div>`)
  if (C.bOld.length) al.push(`<div class="alert"><span class="pill warn">בנק</span><div class="grow">${C.bOld.length} חיובים והפקדות מלפני ${dHe(C.bFrom)} בלי מסמך במורנינג, ${money(sum(C.bOld, r => r.amount))}. הרשימה המלאה למטה, ב"בנק וכרטיס מול מורנינג".</div></div>`)
  for (const x of C.items) al.push(`<div class="alert"><span class="pill warn">חסר</span><div class="grow">${esc(x.text)}${x.amount ? ' · ' + money(x.amount) : ''} <span class="small mute">(נרשם ${dHe(x.at)})</span> <button class="linkbtn" data-act="acctitemdel" data-id="${esc(x.id)}">טופל</button></div></div>`)
  const T = C.tot, A = BK.auto || {}
  const oldNote = C.old.length ? `<div class="note" style="margin-top:10px"><span>${C.old.length} מסמכים מלפני ${dHe(ilDay(A.since))} לא נשלחו מהאפליקציה, ולפי מה שביקשת הם לא נשלחים לבד. אם רואה החשבון לא קיבל אותם בדרך אחרת, אפשר לשלוח את כולם מכאן.</span><span class="sp"></span><button class="btn sm" data-act="acctallold"${!G.configured || !BK.cfg.to || BKSEND ? ' disabled' : ''}>שליחת הישנים</button></div>` : ''
  const LV = { receipt: 'bad', new: 'warn', sent: 'ok', fail: 'bad', mail: 'warn', deal: 'bad', till: 'warn', err: 'bad', bank: 'bad', bankin: 'bad', debt: 'bad' }
  const KT = { receipt: 'קבלה', start: 'התחילה', new: 'טיוטה', sent: 'נשלח', fail: 'בעיה', fwd: 'הועבר', mail: 'מייל', deal: 'חשבונית', till: 'קופה', err: 'תקלה', day: 'סיכום', bank: 'חיוב', bankin: 'נכנס', debt: 'שולם?' }
  const run = A.run, when = ms => (ilDay(ms) === S.today ? 'היום ' : dHe(ilDay(ms)) + ' ') + ilTime(ms), log = (A.log || []).slice(0, 40)
  const autoCard = `<div class="card" style="margin-bottom:16px"><div class="hd" style="margin-bottom:6px"><h2>בדיקה אוטומטית</h2>${!A.on ? '<span class="pill">עוד לא רצה</span>' : C.stale ? '<span class="pill bad">לא רצה</span>' : '<span class="pill ok">פועלת</span>'}</div>
   <p style="margin:0">${!A.on ? 'הבדיקה רצה כל שעה, ומתחילה בדקה ה־7 של השעה הקרובה. בפעם הראשונה היא רק רושמת מה כבר קיים. מאותו רגע כל מסמך חדש נשלח לבד.' : `כל שעה: מסמך חדש במורנינג נשלח לרו״ח ונבדק שהמייל יצא ולא חזר. חשבונית שהגיעה במייל ולא הגיעה למורנינג תוך שעה וחצי מועברת אליו. כל דבר חדש מגיע כהתראה לטלפון, ובין 23:00 ל־07:00 ההתראות מחכות לבוקר. פועלת מ־${dHe(ilDay(A.since))}, בדיקה אחרונה ${run ? when(run.at) : '—'}.`}${!BK.cfg.autoSend ? ' <b>השליחה האוטומטית לרו״ח כבויה בהגדרות.</b>' : ''}${!BK.cfg.autoFwd ? ' <b>ההעברה האוטומטית למורנינג כבויה בהגדרות.</b>' : ''}</p>
   ${run && run.err ? `<p class="small neg" style="margin:6px 0 0">בבדיקה האחרונה: ${esc(run.err)}</p>` : ''}
   ${A.push && !A.push.sent ? `<div class="alert" style="margin-top:8px"><span class="pill bad">התראות</span><div class="grow">ההתראה האחרונה (${when(A.push.at)}) לא הגיעה לאף טלפון. בטלפון שלך פותחים את אפליקציית הפאב כמנהל ומאשרים קבלת התראות.</div></div>` : ''}
   ${log.length ? `<details style="margin-top:8px"><summary class="small">יומן הבדיקה, ${log.length} אחרונים</summary><div class="list" style="margin-top:6px">${log.map(e => `<div class="li"><span class="small mute t" style="white-space:nowrap">${dHe(ilDay(e.at)).slice(0, 5)} ${ilTime(e.at)}</span><span class="pill ${LV[e.kind] || ''}">${KT[e.kind] || esc(e.kind)}</span><span class="grow small">${esc(e.text)}</span></div>`).join('')}</div></details>` : ''}</div>`
  const pubRows = [...C.pp.map(x => [x.date, x]), ...C.ppm.map(ds => [ds, null])].sort((a, b) => (a[0] < b[0] ? 1 : -1))
  return `<div class="hd"><h1>דוח לרו״ח</h1><span class="sp"></span><select id="bpsel" style="width:auto">${bkPeriods().map(([k, l]) => `<option value="${k}"${k === C.P ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select><button class="btn sm" data-act="bkcopy">העתקה לאקסל</button><button class="btn sm" data-act="bkreload"${BKBUSY ? ' aria-busy="true"' : ''}>רענון</button></div>
  ${note}<p class="small mute" style="margin-top:-6px">כל מסמך עובר שלוש תחנות: המייל ← מורנינג ← רואה החשבון. מורנינג עודכן ב־${ilTime(BK.at)}${G.at ? ', התיבה ב־' + ilTime(G.at) : ''}.</p>
  ${C.issues ? `<div class="warnbox"><b>${C.issues === 1 ? 'דבר אחד פתוח' : C.issues + ' דברים פתוחים'}</b>, מכל החודשים מ־18.10.2026. עד שהם נסגרים, הדוח לא שלם.</div>` : `<div class="note" style="border:1px solid var(--ok)"><span class="pill ok">הכול סגור</span><span>כל חשבונית שהגיעה במייל נמצאת במורנינג ואושרה, וכל מסמך נשלח לרואה החשבון.</span></div>`}
  ${autoCard}<div class="card"><div class="hd" style="margin-bottom:6px"><h2>מה פתוח</h2><span class="sp"></span><button class="btn sm" data-act="acctitemadd">רישום משהו שחסר</button></div>${al.join('') || '<p class="mute" style="margin:0">אין כלום פתוח.</p>'}${oldNote}</div>
  <div class="kpis" style="margin-top:16px">${kpi('הכנסות (חשבוניות מס)', money(T.inc), 'מע״מ עסקאות ' + money(T.incVat))}${kpi('תקבולים', money(T.paid), 'קבלות וחשבוניות מס/קבלה')}${kpi('הוצאות שאושרו', money(T.exp), 'מע״מ תשומות ' + money(T.expVat) + (T.dep ? ' · ועוד פיקדון ' + money(T.dep) : ''))}${kpi('טיוטות שלא אושרו', int(C.pr.length), C.pr.length ? money(T.drafts) + ' כולל מע״מ' : 'אין', C.pr.length ? 'neg' : '')}${kpi('נשלח לרו״ח', `${T.sentN}/${T.allN}`, 'מסמכים בתקופה', T.sentN < T.allN ? 'neg' : '')}${kpi('מכירות בפאב', money(T.pub), T.pubDays ? `${T.pubDays === 1 ? 'יום אחד' : T.pubDays + ' ימים'}, כולל מע״מ` + (C.ppm.length ? ` · חסרים ${C.ppm.length}` : '') : 'אין סגירות קופה', C.ppm.length ? 'neg' : '')}</div>
  <div class="sec"><h2>הכנסות</h2><div class="card scroll"><table class="t2 stack"><thead><tr><th>תאריך</th><th>מסמך</th><th>לקוח</th><th class="n">בלי מע״מ</th><th class="n">מע״מ</th><th class="n">סה״כ</th><th>תשלום</th><th>רואה חשבון</th><th></th></tr></thead><tbody>${C.pd.map(docRow).join('') || '<tr><td colspan="9" class="mute">אין מסמכי הכנסה בתקופה הזו.</td></tr>'}</tbody></table></div>
   <p class="small mute">מכל המסמכים שהופקו במורנינג. לרואה החשבון נשלחים חשבוניות מס, חשבוניות מס/קבלה, זיכויים וקבלות. חשבון עסקה והצעת מחיר לא.</p></div>
  <div class="sec"><h2>הוצאות</h2><div class="card scroll"><table class="t2 stack"><thead><tr><th>תאריך</th><th>ספק</th><th>מס׳</th><th>סוג</th><th class="n">בלי מע״מ</th><th class="n">מע״מ</th><th class="n">סה״כ</th><th>רואה חשבון</th><th></th></tr></thead><tbody>${[...C.pe.map(e => exp(e, false)), ...C.pr.map(d => exp(d, true))].join('') || '<tr><td colspan="9" class="mute">אין הוצאות בתקופה הזו.</td></tr>'}</tbody></table></div>
   <p class="small mute">לפי תקופת הדיווח במורנינג. טיוטה נכנסת לדוח רק אחרי שמאשרים אותה במורנינג.</p></div>
  <div class="sec" id="bankrows"><h2>בנק וכרטיס מול מורנינג</h2>${bankSec(C)}</div>
  <div class="sec"><h2>מכירות בפאב</h2><div class="card scroll"><table class="t2 stack"><thead><tr><th>יום</th><th class="n">סכום הקופה</th><th class="n">אנשים</th><th class="n">ממוצע לאדם</th></tr></thead><tbody>${pubRows.map(([ds, x]) => `<tr><td class="t" data-l="יום">${dHe(ds)}</td>${x ? `<td class="n" data-l="סכום הקופה">${money(x.total)}</td><td class="n" data-l="אנשים">${x.guests ? int(x.guests) : '—'}</td><td class="n" data-l="ממוצע לאדם">${x.guests ? money(x.total / x.guests) : '—'}</td>` : '<td colspan="3" data-l="סכום הקופה"><span class="pill bad">אין סגירת קופה</span></td>'}</tr>`).join('') || '<tr><td colspan="4" class="mute">אין סגירות קופה בתקופה הזו.</td></tr>'}</tbody></table></div>
   <p class="small mute">מסגירות הקופה באפליקציית הפאב, שאחראי המשמרת מזין בסוף כל יום. הסכומים כוללים מע״מ. נרשם מ־${dHe((BK.pub && BK.pub.tillFrom) || '2026-12-06')}.</p></div>
  <div class="sec"><div class="hd" style="margin-bottom:10px"><h2>מיילים עם קבצים בתיבה</h2><span class="sp"></span>${G.configured ? `<label class="chk small"><input type="checkbox" id="bkall"${SEL.bkall ? ' checked' : ''}> להציג גם מה שלא נראה כמו חשבונית</label>` : ''}</div>
   ${G.configured ? `<div class="card scroll"><table class="t2 stack"><thead><tr><th>התקבל</th><th>מאת</th><th>נושא וקבצים</th><th>במורנינג</th></tr></thead><tbody>${C.pm.filter(m => SEL.bkall || C.mailSt(m) !== 'other').map(mailRow).join('') || '<tr><td colspan="4" class="mute">אין מיילים עם חשבונית בתקופה הזו.</td></tr>'}</tbody></table></div><p class="small mute">כל מייל ב־${esc(G.user)} עם PDF או תמונה. מייל שנראה כמו חשבונית חייב להגיע למורנינג, או לקבל סימון שהוא לא חשבונית. ההתאמה למורנינג: לפי מספר המסמך שבנושא או בשם הקובץ, לפי הזמן שבו מורנינג פתח טיוטה אחרי שהמייל הועבר אליו, או לפי שם השולח ותאריך קרוב.</p>` : '<p class="mute">כשהתיבה תחובר, כאן יופיע כל מייל עם חשבונית, ולידו אם הוא הגיע למורנינג.</p>'}</div>`
}
function bankSec(C) {
  if (BK.bankOff) return `<p class="mute">${esc(BK.bankOff)}, ולכן האפליקציה לא רואה את החיובים בכרטיס ובבנק. הבדיקה שלהם נעשית בינתיים מחוץ לאפליקציה.</p>`
  if (BK.bankError && !BK.bank) return `<p class="neg">${esc(BK.bankError)}</p>`
  if (!BK.bank) return '<p class="mute">טוען…</p>'
  const ST = { match: ['ok', 'יש מסמך'], nodoc: ['', 'לא צריך מסמך'], skip: ['', 'סומן'], open: ['bad', 'חסר מסמך'] }
  const rows = C.pb.map(r => { const [cls, t] = ST[r.st] || ['', r.st]
    const docs = r.docs.map(d => `${esc(d.supplier || '')} ${esc(d.number || '')}${d.key[0] === 'r' ? ' (טיוטה)' : ''}`).join(' + ')
    const extra = r.st === 'match' ? docs : r.st === 'nodoc' ? esc(r.why) : r.st === 'skip' ? `${esc(r.why)}${r.note ? ', ' + esc(r.note) : ''} <button class="linkbtn" data-act="bankunskip" data-id="${esc(r.id)}">ביטול</button>` : `<button class="linkbtn" data-act="bankskipm" data-id="${esc(r.id)}">לא צריך מסמך</button>`
    return `<tr><td class="t" data-l="תאריך">${dHe(r.date)}</td><td data-l="איפה">${r.dir === 'in' ? 'נכנס לבנק' : r.src === 'bank' ? 'בנק' : 'כרטיס'}</td><td data-l="שם">${esc(r.name)}${r.desc ? `<div class="small mute">${esc(r.desc)}</div>` : ''}</td><td class="n" data-l="סכום">${r.dir === 'in' ? '' : '−'}${money(r.amount)}</td><td data-l="במורנינג"><span class="pill ${cls}">${t}</span> <span class="small">${extra}</span></td></tr>` }).join('')
  const acc = (BK.bank.accounts || []).map(a => `${esc(a.name)}${a.balance != null ? ': ' + (a.kind === 'card' ? 'לחיוב הבא ' : 'יתרה ') + money(a.balance) : ''}${a.valid ? '' : ' <span class="pill bad">החיבור פג</span>'}`).join(' · ')
  return `<div class="card scroll"><table class="t2 stack"><thead><tr><th>תאריך</th><th>איפה</th><th>שם בדף</th><th class="n">סכום</th><th>במורנינג</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="mute">אין תנועות בתקופה הזו.</td></tr>'}</tbody></table></div>
   <p class="small mute">כל חיוב בכרטיס ובחשבון הבנק, וכל כסף שנכנס לבנק, מהבנקאות הפתוחה של מורנינג. חיוב מותאם להוצאה או לטיוטה לפי סכום, תאריך ושם הספק (עסקה בתשלומים לחשבונית אחת, והעברה אחת יכולה לשלם כמה חשבוניות של אותו ספק). כסף שנכנס מותאם לקבלה. משכורות, מסים, עמלות והתשלום החודשי של הכרטיס לא צריכים מסמך. מעודכן ${ilTime(BK.bank.at)}.${acc ? '<br>' + acc : ''}</p>`
}
// The receipt the app suggests when a customer paid an open tax invoice: a draft to check, then issue in Morning.
const PAYT = { 4: 'העברה בנקאית', 0: 'ניכוי במקור' }
function receiptModal(id) {
  const x = (BK.receipts || []).find(r => r.id === id); if (!x) return
  openM(() => `<h2>טיוטת קבלה</h2><p class="mute" style="margin-top:0">${esc(x.client)} · נכנס לבנק ${dHe(x.date)} · ${esc(x.name)}${x.desc ? ' · ' + esc(x.desc) : ''}</p>
   <div class="card sand" style="padding:12px;margin-bottom:12px"><div class="small mute">משלמת את</div>${x.invoices.map(d => `<div>חשבונית מס <span class="t">${esc(d.number)}</span> מ־${dHe(d.date)} · פתוח ${money(d.opened)}</div>`).join('')}
    <div class="small mute" style="margin-top:8px">התקבול</div>${x.payment.map(p => `<div>${PAYT[p.type] || 'תשלום'} · ${money(p.price)} · ${dHe(p.date)}</div>`).join('')}
    <div style="margin-top:6px"><b>סה״כ הקבלה ${money(x.payment.reduce((s, p) => s + p.price, 0))}</b>${x.withheld ? ' <span class="small mute">(הלקוח קיזז ניכוי במקור. צריך לקבל ממנו את האישור על הניכוי)</span>' : ''}</div></div>
   <form class="stack-f" data-form="receipt" data-id="${esc(id)}"><div class="f2"><label>תאריך הקבלה<input type="date" name="date" value="${S.today}" max="${S.today}" required></label><label>תיאור<input name="description" maxlength="200" value="${esc(x.description)}"></label></div>
    <label class="chk small"><input type="checkbox" name="send"> לשלוח את הקבלה ללקוח במייל</label>
    <div><button class="btn y">הפקת הקבלה במורנינג</button></div>
    <p class="small mute" style="margin:0">הקבלה תקושר לחשבונית ותסגור אותה. אחרי ההפקה אי אפשר למחוק אותה, רק לבטל במסמך נגדי, אז כדאי לעבור על הפרטים. ההתאמה: ${esc(x.why)}.</p></form>`)
}
function bankSkipModal(id) {
  const r = ((BK.bank && BK.bank.rows) || []).find(x => x.id === id) || (BK.receipts || []).find(x => x.id === id); if (!r) return
  openM(() => `<h2>לא צריך מסמך</h2><p class="mute">${esc(r.name)} · ${money(r.amount)} · ${dHe(r.date)}</p><form class="stack-f" data-form="bankskip" data-id="${esc(id)}"><label>למה${sel('why', Object.entries(BANKW))}</label><label>הערה<input name="note" maxlength="80" placeholder="למשל: הלוואה מבן לחברה"></label><div><button class="btn y">סימון</button></div><p class="small mute" style="margin:0">השורה לא תופיע יותר ב"מה פתוח". אפשר לבטל מהרשימה.</p></form>`)
}
function bkTsv() {
  const C = bkCalc(), n = v => (Math.round(v * 100) / 100).toFixed(2), rows = [['סוג', 'תאריך', 'מסמך', 'מספר', 'לקוח / ספק', 'קטגוריה', 'בלי מע״מ', 'מע״מ', 'סה״כ', 'רואה חשבון']]
  for (const d of C.pd) { const sg = +d.type === 330 ? -1 : 1; rows.push(['הכנסה', dHe(d.date), d.typeName, d.number, d.client, '', n(sg * Math.abs(+d.exVat)), n(sg * Math.abs(+d.vat)), n(sg * Math.abs(+d.total)), ACCT_T.includes(+d.type) ? acctOf('d:' + d.id, d).txt : '']) }
  for (const e of C.pe) rows.push(['הוצאה', dHe(e.date), '', e.number, e.supplier, e.category, n(e.exVat), n(e.deductibleVat), n(e.total), acctOf('e:' + e.id, e).txt])
  for (const d of C.pr) rows.push(['טיוטה', dHe(d.date), '', d.number, d.supplier, d.category, '', n(d.vat), n(d.total), 'לא אושרה'])
  for (const r of C.pb) rows.push([r.dir === 'in' ? 'נכנס לבנק' : r.src === 'bank' ? 'חיוב בנק' : 'חיוב כרטיס', dHe(r.date), r.desc, '', r.name, '', '', '', n(r.dir === 'in' ? r.amount : -r.amount), r.st === 'match' ? 'יש מסמך' : r.st === 'open' ? 'חסר מסמך' : r.why])
  for (const x of C.pp) rows.push(['פאב', dHe(x.date), 'סגירת קופה', '', '', '', '', '', n(x.total), ''])
  return rows.map(r => r.map(x => String(x ?? '').replace(/[\t\n]/g, ' ')).join('\t')).join('\n')
}
async function acctAll(btn, which) {
  if (BKSEND) return
  const C0 = bkCalc(), keys = (which === 'old' ? C0.old : which ? [[which]] : C0.unsent).map(([k]) => k)
  if (!keys.length) return
  BKSEND = { done: 0, total: keys.length, failed: [] }; draw()
  try {
    for (let i = 0; i < keys.length; i += 3) {
      let j
      try { j = await api('acctsend', { keys: keys.slice(i, i + 3) }) } catch (e) { if (e.quiet) return; BKSEND.failed.push(...keys.slice(i, i + 3).map(k => ({ k, why: e.msg || 'לא נשלח' }))); if (e.status === 412) break; continue }
      for (const k of j.sent) BK.sent[k] = { at: Date.now(), by: ME().name, how: 'app' }
      BKSEND.failed.push(...j.failed); BKSEND.done = Math.min(keys.length, i + 3); draw()
    }
  } finally {
    const f = BKSEND.failed, ok = BKSEND.total - f.length; BKSEND = null
    await loadBooks(false, true)
    if (f.length) openM(() => `<h2>${ok ? `נשלחו ${ok}, ו־${f.length} לא נשלחו` : 'לא נשלח'}</h2><div class="list" style="margin-top:10px">${f.map(x => { const d = x.k[0] === 'd' ? (BK.docs || []).find(y => 'd:' + y.id === x.k) : (BK.expenses || []).find(y => 'e:' + y.id === x.k); return `<div class="li"><span class="grow">${d ? esc(x.k[0] === 'd' ? d.typeName + ' ' + d.number + ' · ' + d.client : d.supplier + ' ' + d.number) : esc(x.k)}<div class="small neg">${esc(x.why)}</div></span></div>` }).join('')}</div><p class="small mute">אפשר לנסות שוב. מה שנשלח מסומן ולא יישלח פעמיים.</p>`)
    else toast(`נשלחו ${ok} מסמכים לרואה החשבון`)
  }
}
function skipModal(id) {
  const m = (BK.mails || []).find(x => x.id === id); if (!m) return
  openM(() => `<h2>סימון המייל כטופל</h2><p class="mute">${esc(m.fromName || m.from)} · "${esc(m.subject)}" · ${dHe(ilDay(m.at))}</p><form class="stack-f" data-form="mailskip" data-id="${esc(id)}"><label>למה${sel('why', Object.entries(SKIPW))}</label><label>הערה<input name="note" maxlength="80" placeholder="למשל: חוזה נאייקס, לא חשבונית"></label><div><button class="btn y">סימון</button></div><p class="small mute" style="margin:0">המייל לא יופיע יותר ב"מה פתוח". אפשר לבטל את הסימון מהרשימה.</p></form>`)
}
function itemModal() {
  openM(() => `<h2>רישום משהו שחסר</h2><p class="mute">למשל חשבונית שספק עוד לא שלח. היא תופיע ב"מה פתוח" עד שמסמנים "טופל".</p><form class="stack-f" data-form="acctitem"><label>מה חסר<input name="text" maxlength="200" required placeholder="למשל: זוהר דליה, חשבונית IN264007604 מ־23.11"></label><label>סכום (לא חובה)<input name="amount" type="number" min="0" step="0.01"></label><div><button class="btn y">רישום</button></div></form>`)
}

/* ---------- visits to the shop site: the same numbers as its private stats page ---------- */
let WEB = null, WEBERR = '', WEBDAYS = 7, WEBSEQ = 0
async function loadSite() {
  const my = ++WEBSEQ; WEBERR = ''; draw()
  let j = null, err = ''
  try { j = await api('site?days=' + WEBDAYS) } catch (e) { if (e.quiet) return; err = e.msg || 'נתוני האתר לא נטענו' }
  if (my !== WEBSEQ) return // a newer range was picked meanwhile
  if (j) WEB = { ...j, range: WEBDAYS }
  WEBERR = err; if (view === 'site') draw()
}
const WEBITEMS = [['pack9', 'מארז 9'], ['pack18', 'מארז 18'], ['pack36', 'מארז 36'], ['shirt', 'חולצת שיטה'], ['glass-half', 'כוס חצי'], ['glass-third', 'כוס שליש'], ['gift', 'כרטיס מתנה']]
const WEBBEERS = [['smash', 'סמאש פילזנר'], ['weiss', 'וייסביר'], ['ipa', 'אמריקן IPA'], ['stout', 'דריי סטאוט']]
const WEBPAGES = { index: 'דף הבית', beers: 'הבירות', garden: 'ביר גארדן', tours: 'סיורים וסדנאות', shop: 'חנות', business: 'שיטה לעסקים', checkout: 'דף התשלום', thanks: 'תודה על ההזמנה', terms: 'תקנון' }
const WEBSRC = [[/^direct$|meshulam|grow\./, 'כניסה ישירה או לא ידוע'], [/^(ig|instagram)(\.com)?$/, 'אינסטגרם'], [/^(fb|facebook)(\.com)?$/, 'פייסבוק'], [/^google(\.[a-z.]+)?$|googlequicksearch/, 'גוגל'], [/whatsapp|^wa$/, 'וואטסאפ'], [/^tiktok(\.com)?$/, 'טיקטוק']]
const webSrc = s => (WEBSRC.find(([r]) => r.test(s)) || [0, s])[1]
// adds up the days: numbers by name, and the inner counts (sources, pages, products) key by key
function webSum(list) {
  const t = {}
  for (const d of list) for (const [k, v] of Object.entries(d)) {
    if (typeof v === 'number') t[k] = (t[k] || 0) + v
    else if (v && typeof v === 'object') { t[k] = t[k] || {}; for (const [a, n] of Object.entries(v)) t[k][a] = (t[k][a] || 0) + n }
  }
  return t
}
function webTop(o, name, max) {
  const m = {}; for (const [k, n] of Object.entries(o || {})) m[name(k)] = (m[name(k)] || 0) + n
  const a = Object.entries(m).sort((x, y) => y[1] - x[1])
  return a.length > max ? [...a.slice(0, max - 1), ['אחר', sum(a.slice(max - 1), x => x[1])]] : a
}
function vSite() {
  const own = ME().role === 'owner', W = WEB
  const head = `<div class="hd"><h1>אתר</h1><span class="sp"></span>${W && W.configured ? [[1, 'היום'], [7, '7 ימים'], [30, '30 ימים'], [90, '90 ימים']].map(([n, l]) => `<button class="btn sm${WEBDAYS === n ? ' on' : ''}" aria-pressed="${WEBDAYS === n}" data-act="webr" data-id="${n}">${l}</button>`).join('') : ''}</div>`
  const err = WEBERR ? `<div class="note"><span>${esc(WEBERR)}</span><span class="sp"></span><button class="btn sm" data-act="webload">שוב</button></div>` : ''
  if (!W) return head + (err || '<div class="note">טוען את נתוני האתר…</div>')
  if (!W.configured) return head + err + (own ? `<form class="card stack-f" data-form="site" style="max-width:720px"><h2>חיבור לנתוני האתר</h2><p style="margin:0">מדביקים פעם אחת את הקישור לדשבורד של sheeta-beer.co.il, ומאז הנתונים מופיעים כאן.</p><label>הקישור לדשבורד<input name="url" type="url" dir="ltr" autocomplete="off" placeholder="https://sheeta-beer.co.il/stats.html#…" required></label><div><button class="btn y">חיבור ובדיקה</button></div><p class="small mute" style="margin:0">הקישור נשמר בשרת של האפליקציה ולא מוצג שוב. רואים את הנתונים רק מי שרואים כספים.</p></form>` : '<div class="card"><p style="margin:0">נתוני האתר עוד לא מחוברים. בן צריך לחבר אותם מהמסך הזה.</p></div>')
  const t = webSum(W.days), V = t.visits || 0, O = W.orders && Object.values(W.orders), on = O ? sum(O, o => o.n) : 0, os = O ? sum(O, o => o.sum) : 0
  const p1 = (a, b) => b ? `<span class="t">${nf1.format(a / b * 100)}%</span>` : '0%'
  const bars = (rows, empty) => rows.length ? `<div class="bars">${rows.map(([l, n]) => `<div class="bar2"><span style="overflow-wrap:anywhere">${esc(l)}</span><span><i style="width:${n / Math.max(...rows.map(r => r[1]), 1) * 100}%"></i></span><span>${int(n || 0)} <span class="small mute">${p1(n || 0, V)}</span></span></div>`).join('')}</div>` : `<p class="mute" style="margin:0">${empty || 'עוד אין נתונים בטווח הזה.'}</p>`
  const tbl = (hd, rows) => `<table class="t2"><thead><tr>${hd.map((h, i) => `<th scope="col"${i ? ' class="n"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td${i ? ' class="n"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
  const card = (h, sub, body) => `<div class="card"><h2>${h}</h2><p class="small mute" style="margin:2px 0 12px">${sub}</p>${body}</div>`
  const see = t.see || {}, add = t.added || {}, c = t.contact || {}, mx = Math.max(...W.days.map(d => d.visits), 1), lost = (t.pay || 0) - (t.paid || 0), D = W.days
  const ord = d => W.orders ? int((W.orders[d.day] || {}).n || 0) : '—'
  return `${head}${err}<div${W.range !== WEBDAYS ? ' style="opacity:.5"' : ''}>
  ${W.orders ? '' : '<div class="note">ההזמנות לא נקראו ממורנינג כרגע. שאר הנתונים מעודכנים.</div>'}
  <div class="kpis">${kpi('ביקורים', int(V), V ? p1(t.mobile || 0, V) + ' מהטלפון' : '')}${kpi('לחצו על תשלום', int(t.pay || 0), p1(t.pay || 0, V) + ' מהביקורים')}${kpi('הזמנות ששולמו', O ? int(on) : '—', O ? p1(on, V) + ' מהביקורים' : '')}${kpi('הכנסות מהאתר', O ? money(os) : '—', 'כולל מע״מ ומשלוח')}</div>
  ${D.length > 1 ? `<div class="card" style="margin-bottom:16px"><h2>ביקורים לפי יום</h2><p class="small mute" style="margin:2px 0 12px">ביקור הוא כניסה אחת לאתר, גם אם עברו בה בכמה דפים. היום העמוס ביותר: ${int(mx)}.</p>
   <div class="webdays" aria-hidden="true">${D.map(d => `<i style="height:${d.visits / mx * 100}%" title="${dHe(d.day)}: ${nf0.format(d.visits)} ביקורים"></i>`).join('')}</div><div class="webx small mute"><span class="t">${dHe(D[0].day)}</span><span class="t">${dHe(D[D.length - 1].day)}</span></div>
   <details style="margin-top:10px"><summary class="small mute" style="cursor:pointer">הצגה כטבלה</summary>${tbl(['יום', 'ביקורים', 'לחצו על תשלום', 'הזמנות'], [...D].reverse().map(d => [`<span class="t">${dHe(d.day)}</span>`, int(d.visits), int(d.pay), ord(d)]))}</details></div>` : ''}
  <div class="g2" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr))">
  ${card('הדרך להזמנה', 'כמה ביקורים הגיעו לכל שלב, ואיזה חלק מכל הביקורים', bars([['נכנסו לאתר', V], ['נכנסו לחנות', t.shop || 0], ['הוסיפו לסל', t.add || 0], ['פתחו את דף התשלום', t.cart || 0], ['לחצו על תשלום', t.pay || 0], ['השלימו תשלום', t.paid || 0]]) + (lost > 0 ? `<p class="small mute" style="margin:12px 0 0">${lost === 1 ? 'ביקור אחד לחץ' : nf0.format(lost) + ' ביקורים לחצו'} על תשלום ולא חזרו עם אישור, בשווי ${money(t.lostSum)}.${t.payerror ? ` ב־${nf0.format(t.payerror)} מהביקורים דף התשלום לא נפתח בגלל תקלה.` : ''}</p>` : ''))}
  ${card('מאיפה הגיעו', 'מספר ביקורים מכל מקור', bars(webTop(t.src, webSrc, 8)))}
  ${card('מוצרים בחנות', 'בכמה ביקורים ראו כל מוצר, ובכמה הוסיפו לסל', tbl(['מוצר', 'ראו', 'הוסיפו לסל'], WEBITEMS.map(([k, l]) => [l, int(see[k.startsWith('pack') ? 'pack' : k] || 0), k === 'gift' ? int(c.gift || 0) + ' לחצו' : int(add[k] || 0)])))}
  ${card('הבירות', 'צפיות בדף הבירות, ובקבוקים שנכנסו לסל במארזים', tbl(['בירה', 'ראו', 'בקבוקים בסל'], WEBBEERS.map(([k, l]) => [l, int(see[k] || 0), int((t.beers || {})[k] || 0)])))}
  ${card('דפים', 'בכמה ביקורים נכנסו לכל דף', bars(webTop(t.pages, p => WEBPAGES[p] || p, 9)))}
  ${card('פניות', 'טפסים שנשלחו ולחיצות באתר', tbl(['מה', 'כמה'], [['טפסי פנייה', int(c.lead || 0)], ['לחיצות על הטלפון', int(c.tel || 0)], ['לחיצות על המייל', int(c.mail || 0)], ['לחיצות על אינסטגרם', int(c.ig || 0)]]))}
  </div><p class="small mute">המדידה התחילה ב־<span class="t">${dHe(W.start)}</span>. הזמנות והכנסות מגיעות מהחשבוניות במורנינג, בלי הזמנות ניסיון.${own ? ' <button class="linkbtn small" data-act="weboff" style="min-height:0;font-size:13px">ניתוק נתוני האתר</button>' : ''}</p></div>`
}

/* ---------- drawing ---------- */
const TABS = [['home', 'בית'], ['orders', 'הזמנות'], ['delivery', 'משלוחים'], ['calendar', 'יומן'], ['customers', 'לקוחות'], ['suppliers', 'ספקים'], ['stock', 'מוצרים ומלאי'], ['bottling', 'ביקבוק'], ['money', 'כספים'], ['books', 'דוח לרו״ח'], ['deposit', 'פיקדון'], ['site', 'אתר'], ['settings', 'הגדרות']]
function draw() {
  const app = $('#app')
  if (NEED === 'login' || NEED === 'setup') { $('#nav').innerHTML = ''; $('#who').innerHTML = ''; app.innerHTML = `<div class="wrap">${NEED === 'setup' ? vSetup() : vLogin()}</div>`; return }
  if (!S) return
  // a brewer has one screen: bottling
  const tabs = isBrewer() ? [['bottling', 'ביקבוק']] : TABS.filter(([k]) => !['money', 'deposit', 'books', 'site'].includes(k) || ME().finance)
  if (!tabs.some(([k]) => k === view)) view = isBrewer() ? 'bottling' : 'home'
  $('#nav').innerHTML = tabs.map(([k, l]) => `<a href="#${k}"${k === view ? ' aria-current="page"' : ''}>${l}</a>`).join('')
  $('#who').innerHTML = `<span class="who-n">${esc(ME().name || '')}</span><button data-act="logout">יציאה</button>`
  const V = isBrewer() ? vBrewer : { home: vHome, orders: vOrders, delivery: vDelivery, calendar: vCalendar, customers: vCustomers, suppliers: vSuppliers, stock: vStock, bottling: vBottling, money: vMoney, books: vBooks, deposit: vDeposit, site: vSite, settings: vSettings }[view]
  app.innerHTML = `<div class="wrap">${V()}</div>`
}
function vLogin() { return `<div class="auth"><form class="card authcard stack-f" data-form="login"><h1>כניסה</h1><p class="mute" style="margin:0">ניהול מבשלת שיטה: הזמנות, לקוחות, מלאי וכספים.</p><label>מספר טלפון<input name="phone" type="tel" inputmode="tel" autocomplete="tel" dir="ltr" required></label><label>סיסמה<input name="password" type="password" autocomplete="current-password" dir="ltr" required></label><button class="btn y big">כניסה</button></form></div>` }
function vSetup() { return `<div class="auth"><form class="card authcard stack-f" data-form="setup"><h1>הגדרה ראשונה</h1><p class="mute" style="margin:0">יוצרים את חשבון הבעלים. עם הטלפון והסיסמה האלה תיכנס בכל פעם. את עידו מוסיפים אחר כך בהגדרות.</p><label>השם שלך<input name="name" required maxlength="60"></label><label>מספר טלפון<input name="phone" type="tel" inputmode="tel" dir="ltr" required></label><label>סיסמה, לפחות 6 תווים<input name="password" type="password" autocomplete="new-password" dir="ltr" required minlength="6"></label><button class="btn y big">יצירת החשבון</button></form></div>` }
const finNote = () => {
  if (!ME().finance) return ''
  if (!S.morning.configured) return `<div class="note"><span><b>הכספים עוד לא מחוברים למורנינג.</b> ${ME().role === 'owner' ? 'מזינים מפתח API של מורנינג בהגדרות.' : 'בן צריך להזין מפתח API של מורנינג בהגדרות.'}</span>${ME().role === 'owner' ? '<span class="sp"></span><a class="btn sm y" href="#settings">להגדרות</a>' : ''}</div>`
  if (FERR) return `<div class="note"><span><b>הכספים לא נטענו:</b> ${esc(FERR)}</span><span class="sp"></span><button class="btn sm" data-act="finreload">שוב</button></div>`
  if (FBUSY && !F) return `<div class="note">טוען את הכספים ממורנינג…</div>`
  return ''
}
function vHome() {
  const st = stockRows(), today = S.today, orders = Object.entries(S.orders || {}).filter(([, o]) => OPEN.includes(o.status))
  const late = orders.filter(([, o]) => o.due && o.due < today), soon = orders.filter(([, o]) => o.due && o.due >= today && days(today, o.due) <= 3)
  const low = st.filter(r => r.p.active !== false && r.p.floor > 0 && r.free < r.p.floor), short = st.filter(r => r.free < 0)
  const kegs = sum(Object.values(kegsAt()), v => v)
  const al = []
  for (const [id, o] of late) al.push(`<div class="alert"><span class="pill bad">באיחור</span><div class="grow click" data-act="order" data-id="${esc(id)}">הזמנה ${o.no} של <b>${esc(custName(o.customerId))}</b>, הייתה אמורה לצאת ב־${dHe(o.due)}</div></div>`)
  for (const [id, o] of soon) al.push(`<div class="alert"><span class="pill warn">בקרוב</span><div class="grow click" data-act="order" data-id="${esc(id)}">הזמנה ${o.no} של <b>${esc(custName(o.customerId))}</b> יוצאת ב־${dHe(o.due)} ${stPill(o.status)}</div></div>`)
  for (const r of short) al.push(`<div class="alert"><span class="pill bad">חסר</span><div class="grow">${esc(prodName(r.p))}: ההזמנות הפתוחות צריכות ${int(r.res)}, ובמלאי ${int(r.hand)}</div></div>`)
  for (const r of low) if (r.free >= 0) al.push(`<div class="alert"><span class="pill warn">מתחת לרצפה</span><div class="grow">${esc(prodName(r.p))}: פנוי ${int(r.free)}, הרצפה ${int(r.p.floor)}</div></div>`)
  const RB = buildRuns(), hold = DL().holdDays || 30, wk = RB.runs.filter(r => !r.done && r.date >= today && r.date <= addDays(today, 6))
  for (const r of RB.runs.filter(x => x.over && !x.done && x.date >= today && x.date <= addDays(today, 7))) al.push(`<div class="alert"><span class="pill bad">רכב</span><div class="grow click" data-act="run" data-id="${esc(r.key)}">הסבב של ${esc(runTitle(r))} חורג מהרכב: ${r.peak} חביות בשיא, והרכב לוקח ${r.truck}</div></div>`)
  for (const r of RB.runs.filter(x => x.late)) al.push(`<div class="alert"><span class="pill bad">סבב</span><div class="grow click" data-act="run" data-id="${esc(r.key)}">הסבב של ${esc(runTitle(r))} עבר ויש בו תחנות שלא סומנו "נמסרה"</div></div>`)
  if (CAL) { const cm = calMissing().filter(x => x.e.date <= addDays(today, 7)); if (cm.length) al.push(`<div class="alert"><span class="pill warn">יומן</span><div class="grow">${cm.length === 1 ? 'משלוח אחד ביומן' : cm.length + ' משלוחים ביומן'} בשבוע הקרוב בלי הזמנה באפליקציה: ${esc(cm.slice(0, 3).map(x => x.e.title).join(', '))}. <a href="#delivery">למשלוחים</a></div></div>`) }
  if (RB.un.length) al.push(`<div class="alert"><span class="pill warn">שיבוץ</span><div class="grow">${RB.un.length === 1 ? 'הזמנה פתוחה אחת' : RB.un.length + ' הזמנות פתוחות'} בלי תאריך אספקה. <a href="#delivery">למשלוחים</a></div></div>`)
  for (const [c, v] of Object.entries(RB.L)) if (v.n > 0 && v.since && days(v.since, today) > hold) al.push(`<div class="alert"><span class="pill warn">חביות</span><div class="grow">${nf0.format(v.n)} חביות אצל <b>${esc(custName(c))}</b>, הוותיקה שם ${days(v.since, today)} ימים <button class="linkbtn" data-act="kegret" data-id="${esc(c)}">איסוף</button></div></div>`)
  for (const it of (S.deposit && S.deposit.due) || []) al.push(`<div class="alert"><span class="pill ${it.late ? 'bad' : 'warn'}">פיקדון</span><div class="grow click" data-act="go" data-id="deposit">${esc(it.title)}: ${it.late ? 'באיחור, היה צריך לשלוח' : 'לשלוח'} ${it.kind === 'year' ? 'לרו״ח ולמקור ירוק' : 'למקור ירוק'} עד ${dFull(it.due)}</div></div>`)
  { const bw = Object.values(S.bottling || {}).filter(r => r.st === 'new' && r.customerId); if (bw.length) al.unshift(`<div class="alert"><span class="pill warn">ביקבוק</span><div class="grow click" data-act="go" data-id="bottling">${bw.length === 1 ? 'ביקבוק אחד מחכה' : bw.length + ' ביקבוקים מחכים'} לחשבונית: <b>${esc([...new Set(bw.map(r => custName(r.customerId)))].join(', '))}</b>.${ME().finance ? ' <a href="#bottling">לבדיקה ולהפקה</a>' : ''}</div></div>`) }
  if (ME().finance && BK) { const n = bkCalc().issues; if (n) al.unshift(`<div class="alert"><span class="pill bad">רו״ח</span><div class="grow click" data-act="go" data-id="books">${n === 1 ? 'דבר אחד פתוח' : n + ' דברים פתוחים'} בדוח לרו״ח: טיוטות במורנינג, מיילים שלא הגיעו למורנינג או מסמכים שלא נשלחו. <a href="#books">לדוח</a></div></div>`) }
  let money = ''
  if (ME().finance && FIN) {
    const m = finMonth(), r = FIN.monthly.find(x => x.month === m) || {}, arT = sum(FIN.ar.filter(d => d.billed), d => d.opened), old = FIN.ar.filter(d => d.billed && d.days > 45)
    for (const x of FIN.asks) al.unshift(incAlert(x))
    money = `<div class="kpis">${r.fromBank ? kpiAct('inclist', 'כל כסף שנכנס, שורה שורה', 'הכנסות ב' + mLabel(m), money_(r.income), 'כסף שנכנס לבנק, בלי מע״מ') : kpi('הכנסות ב' + mLabel(m), money_(r.income), 'לפי קבלות')}${kpi('הוצאות', money_(r.costs))}${kpi('תוצאה', money_(r.profit), '', r.profit < 0 ? 'neg' : '')}${kpiAct('arlist', 'כל מה שממתין לתשלום, מסמך מסמך', 'ממתין לתשלום', money_(arT), 'על חשבוניות מס')}</div>`
    money += posKpis()
    { const q = oweParts().ask; if (q.length) al.unshift(`<div class="alert"><span class="pill bad">שולם?</span><div class="grow click" data-act="owelist">${q.length === 1 ? `החשבונית של <b>${esc(q[0].supplier)}</b> רשומה` : q.length + ' חשבוניות ספקים רשומות'} במורנינג כשולמ${q.length === 1 ? 'ה' : 'ו'}, ולא נמצא תשלום בבנק או בכרטיס: ${money_(sum(q, d => d.total))}. <button class="linkbtn" data-act="owelist">לבדיקה</button></div></div>`) }
    for (const d of old) al.push(`<div class="alert"><span class="pill bad">גבייה</span><div class="grow">${esc(d.client)}: חשבונית ${esc(d.number)} פתוחה ${d.days} ימים, ${money_(d.opened)}</div></div>`)
    if (r.beerOpen) al.push(`<div class="alert"><span class="pill warn">מס קנייה</span><div class="grow">ב־${r.beerOpen} חשבוניות ב${mLabel(m)} חסרה כמות ליטרים. <a href="#money">לכספים</a></div></div>`)
  }
  return `<div class="hd"><h1>שלום${ME().name ? ', ' + esc(String(ME().name).split(' ')[0]) : ''}</h1><span class="sp"></span><button class="btn y" data-act="order">הזמנה חדשה</button></div>${finNote()}${money}
  <div class="g2"><div class="card"><h2 style="margin-bottom:8px">מה דורש תשומת לב</h2>${al.join('') || '<p class="mute" style="margin:0">הכול בסדר. אין הזמנות באיחור ואין מוצר שחסר.</p>'}</div>
  <div class="stack-f">${S.calendar && S.calendar.configured ? (() => { const evs = calEvents(), t = evOn(evs, today), m = evOn(evs, addDays(today, 1)); return `<div class="card"><div class="hd" style="margin-bottom:6px"><h2>ביומן</h2><span class="sp"></span><a class="small" href="#calendar">לכל היומן</a></div>${!CAL ? `<p class="mute" style="margin:0">${CALERR ? esc(CALERR) : 'טוען…'}</p>` : `<div class="small mute" style="margin-bottom:4px">היום</div><div class="stack-f" style="gap:4px">${t.map(evChip).join('') || '<span class="small mute">אין אירועים</span>'}</div><div class="small mute" style="margin:10px 0 4px">מחר</div><div class="stack-f" style="gap:4px">${m.map(evChip).join('') || '<span class="small mute">אין אירועים</span>'}</div>`}</div>` })() : ''}
  <div class="card"><h2 style="margin-bottom:8px">בקצרה</h2><div class="list">
   <div class="li"><span class="grow">הזמנות פתוחות</span><b>${orders.length}</b></div>
   <div class="li"><span class="grow">יוצאות ב־3 הימים הקרובים</span><b>${soon.length}</b></div>
   <div class="li click" data-act="go" data-id="delivery"><span class="grow">סבבי משלוח השבוע</span><b>${wk.length}</b></div>
   <div class="li"><span class="grow">חביות אצל לקוחות</span><b>${nf0.format(kegs)}</b></div>
   <div class="li"><span class="grow">לקוחות</span><b>${Object.keys(S.customers || {}).length}</b></div></div></div></div></div>`
}
const money_ = v => money(v)
// Where the money stands, always: what is owed to us, what we owe, and VAT for the last report and the next one.
function posKpis() {
  const P = moneyPos(); if (!P) return ''
  const V = p => p ? `על הכנסות ${money(p.out)} · על הוצאות ${money(p.inn)}` : 'אין נתונים'
  return `<div class="kpis" style="margin-top:10px">${kpiAct('arlist', 'כל מה שממתין לתשלום, מסמך מסמך', 'חייבים לי', money(P.owedToMe), `${P.arN === 1 ? 'חשבונית אחת פתוחה' : P.arN + ' חשבוניות פתוחות'}${P.late ? ', ' + P.late + ' מעל 45 יום' : ''}`, P.late ? 'neg' : '')}${kpiAct('owelist', 'מה אני חייב, שורה שורה', 'אני חייב', money(P.iOwe), P.oweTxt)}${kpi('מע״מ ' + P.lastName, money(P.last ? P.last.out - P.last.inn : 0), (P.last ? V(P.last) : '') + ' · הדיווח האחרון, מחושב')}${kpi('מע״מ ' + P.nextName + ' עד היום', money(P.next ? P.next.out - P.next.inn : 0), (P.next ? V(P.next) : '') + ' · צפוי בדיווח הבא, עד ' + P.due)}</div>`
}
function arModal() {
  if (!FIN) return
  const ar = FIN.ar, bill = ar.filter(d => d.billed), deal = ar.filter(d => !d.billed)
  const row = d => `<tr><td>${esc(d.client)}</td><td>${esc(d.typeName)} <span class="t">${esc(d.number)}</span></td><td class="t">${dHe(d.date)}</td><td class="n${d.days > 45 ? ' neg' : ''}">${d.days}</td><td class="n">${money(d.opened)}</td><td>${d.pdf ? `<a class="small" href="${esc(d.pdf)}" target="_blank" rel="noopener">PDF</a>` : ''}</td></tr>`
  const tbl = (xs, empty) => `<div class="card scroll"><table class="t2"><thead><tr><th>לקוח</th><th>מסמך</th><th>תאריך</th><th class="n">ימים</th><th class="n">פתוח</th><th></th></tr></thead><tbody>${xs.map(row).join('') || `<tr><td colspan="6" class="mute">${empty}</td></tr>`}</tbody></table></div>`
  openM(() => `<h2>ממתין לתשלום: ${money(sum(bill, d => d.opened))}</h2><p class="mute">חשבוניות מס שלא נסגרו בקבלה, מהוותיקה לחדשה. כולל מע״מ. מעל 45 יום באדום.</p>${tbl(bill, 'אין חשבוניות פתוחות.')}
   ${deal.length ? `<h2 style="margin-top:14px">ועוד בחשבונות עסקה: ${money(sum(deal, d => d.opened))}</h2><p class="mute">דרישות תשלום שעוד לא הופקה להן חשבונית מס.</p>${tbl(deal, '')}` : ''}<p class="small mute">לקוח ששילם: מפיקים לו קבלה במורנינג מתוך החשבונית, והיא יורדת מכאן.</p>`)
}
// Each deposit and how the app counted it. Ben can flip any of them.
const INC_ST = { doc: ['מחשבונית', 'ok'], card: ['סליקת אשראי', 'ok'], yes: ['אישרת כהכנסה', 'ok'], own: ['כסף של הבעלים', ''], state: ['החזר מהמדינה', ''], no: ['סימנת: לא הכנסה', ''], ask: ['לאישור שלך', 'bad'] }
const incWhy = r => r.st === 'doc' || (r.docs || []).length ? (r.docs || []).map(d => (+d.type === 300 ? 'ח. עסקה ' : 'חשבונית ') + d.number).join(', ') + (r.withheld ? ` · ניכוי במקור ${money(r.withheld)}` : '') : r.st === 'yes' || r.st === 'no' ? esc(r.note || '') : r.st === 'card' ? esc(r.desc || '') : ''
const incBtns = r => r.st === 'ask' ? `<button class="linkbtn" data-act="incyes" data-id="${esc(r.id)}">הכנסה</button> · <button class="linkbtn" data-act="incno" data-id="${esc(r.id)}">לא הכנסה</button>` : r.st === 'yes' || r.st === 'no' ? `<button class="linkbtn" data-act="incundo" data-id="${esc(r.id)}">ביטול ההחלטה</button>` : `<button class="linkbtn" data-act="${r.counted ? 'incno' : 'incyes'}" data-id="${esc(r.id)}">${r.counted ? 'זו לא הכנסה' : 'זו כן הכנסה'}</button>`
const incAlert = r => `<div class="alert"><span class="pill bad">הכנסה?</span><div class="grow">נכנסו לבנק <b>${money(r.amount)}</b> מ<b>${esc(r.name)}</b> · ${dHe(r.date)}${r.desc ? ' · ' + esc(r.desc) : ''}. לא נמצאה חשבונית שמתאימה.<div class="small" style="margin-top:2px">${incBtns(r)}</div></div></div>`
function incModal() {
  if (!FIN || !FIN.bank) return
  openM(() => { const P = finPer(), xs = (FIN.bank || []).filter(r => r.date >= P.from && r.date <= P.to), inc = xs.filter(r => r.counted); return `<h2>הכנסות ${esc(P.label)}: ${money(sum(inc, r => r.exVat))} בלי מע״מ</h2><p class="mute">כל כסף שנכנס לבנק בתקופה (${money(sum(inc, r => r.amount))} מהם נספרו כהכנסה, כולל מע״מ). הפקדה של לקוח מותאמת לחשבונית שלו במורנינג. מה שלא זוהה מחכה לאישור שלך.</p>
   <div class="card scroll"><table class="t2"><thead><tr><th>תאריך</th><th>ממי</th><th class="n">נכנס</th><th>מה זה</th><th class="n">הכנסה בלי מע״מ</th><th></th></tr></thead><tbody>${xs.map(r => `<tr><td class="t">${dHe(r.date)}</td><td>${esc(r.name)}${r.desc ? `<div class="small mute">${esc(r.desc)}</div>` : ''}</td><td class="n">${money(r.amount)}</td><td><span class="pill ${INC_ST[r.st][1]}">${INC_ST[r.st][0]}</span> <span class="small">${incWhy(r)}</span></td><td class="n">${r.counted ? money(r.exVat) : '—'}</td><td>${incBtns(r)}</td></tr>`).join('') || '<tr><td colspan="6" class="mute">לא נכנס כסף לבנק בתקופה הזו.</td></tr>'}</tbody></table></div>
   <p class="small mute">הכנסה מחשבונית נספרת לפי החשבונית בלי מע״מ, ואם הלקוח ניכה מס במקור, לפי החשבונית המלאה. סליקת אשראי והפקדה שאישרת: הסכום חלקי ${1 + (+(F.settings.vatRate || 18)) / 100}. לפי קבלות במורנינג יוצא ${money(FIN.agg(P.from, P.to).incomeRcpt)}.</p>` })
}
function acqModal() {
  if (!FIN) return
  const A = FIN.acq, noDoc = A.filter(a => !a.doc)
  openM(() => `<h2>רכישת המבשלה</h2><p class="mute" style="margin-top:4px">השקעה ולא הוצאה שוטפת, ולכן לא נספרת בהוצאות ובתוצאה של החודש. מע״מ מחשבוניות של ז'אן נכנס לקיזוז בדיווח המע״מ.</p>
   <div class="kpis two">${kpi("שולם לז'אן עד היום", money(sum(A, a => a.total)), (A.length === 1 ? 'תשלום אחד' : A.length + ' תשלומים') + ', כולל מע״מ')}${kpi('נספר כהשקעה', money(sum(A, a => a.amount)), A.some(a => !a.doc) ? 'בלי מע״מ כשיש חשבונית, ובסכום המלא כשאין' : 'בלי מע״מ')}</div>
   <div class="card scroll"><table class="t2"><thead><tr><th>תאריך</th><th>מה</th><th class="n">בלי מע״מ</th><th class="n">מע״מ</th><th class="n">סה״כ</th></tr></thead><tbody>${A.map(a => `<tr><td class="t">${dHe(a.date)}</td><td>${a.doc ? `חשבונית ${esc(a.number)} במורנינג · ${esc(a.who)}${a.paid ? '' : ' <span class="pill warn">לא סומנה ששולמה</span>'}` : `העברה בבנק · ${esc(a.desc || a.who)} <span class="pill warn">${a.draft ? 'החשבונית עוד טיוטה במורנינג' : 'אין חשבונית במורנינג'}</span>`}</td><td class="n">${a.doc ? money(a.amount) : '—'}</td><td class="n">${a.doc ? money(a.vat) : '—'}</td><td class="n">${money(a.total)}</td></tr>`).join('')}</tbody>
   <tfoot><tr><td></td><td>סה״כ</td><td class="n">${A.some(a => a.doc) ? money(sum(A.filter(a => a.doc), a => a.amount)) : '—'}</td><td class="n">${A.some(a => a.doc) ? money(sum(A, a => a.vat)) : '—'}</td><td class="n">${money(sum(A, a => a.total))}</td></tr></tfoot></table></div>
   ${noDoc.length ? `<p class="small" style="margin:10px 0 0">${noDoc.length === 1 ? 'להעברה אחת' : 'ל־' + noDoc.length + ' העברות'} אין עדיין חשבונית במורנינג, אז ${noDoc.length === 1 ? 'היא נספרת' : 'הן נספרות'} כאן בסכום המלא, כולל מע״מ. כשמעלים את החשבונית של ז'אן למורנינג, מאשרים ומסמנים ששולמה בהעברה בנקאית, השורה מתחלפת בחשבונית: הסכום בלי מע״מ, והמע״מ נכנס לקיזוז.</p>` : ''}`)
}
function loanLine() {
  const L = FIN.loan
  if (!L) return `<div class="li click" data-act="loan" style="margin-bottom:10px"><span class="grow">החזר הלוואה חודשי <span class="small mute">(הספירה מופסקת)</span></span><span class="linkbtn">הפעלה</span></div>`
  const paid = FIN.months.filter(m => FIN.loanM(m)).length
  return `<div class="card li click" data-act="loan" style="margin-bottom:10px"><span class="grow"><b>${LOAN_CAT}:</b> ${money(L.amount)} בחודש, מ${mLabel(L.from)}${+L.n > 0 ? `, ${L.n} תשלומים` : ''} <span class="small mute">· נספר לבד בכל חודש${paid ? ` · עד היום ${money(paid * L.amount)}` : ''}</span></span><span class="linkbtn">פרטים ועריכה</span></div>`
}
function loanModal() {
  if (!FIN || !F) return
  const L = FIN.loan, ms = FIN.months.filter(m => FIN.loanM(m)), tr = (F.bankLoan || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1))
  const end = L && +L.n > 0 ? (() => { let m = L.from; for (let i = 1; i < +L.n; i++) m = nextM(m); return m })() : ''
  openM(() => `<h2>${LOAN_CAT}</h2><p class="mute" style="margin-top:4px">סכום קבוע שנספר בהוצאות השוטפות בכל חודש, מהתשלום הראשון${end ? ' ועד ' + mLabel(end) : ''}. לא צריך להזין אותו כל חודש מחדש.</p>
   ${L ? `<div class="kpis two">${kpi('בכל חודש', money(L.amount), L.principal ? 'הלוואה של ' + money(L.principal) : '')}${kpi('נספר עד היום', money(ms.length * L.amount), ms.length ? `${ms.length === 1 ? 'חודש אחד' : ms.length + ' חודשים'}, מ${mLabel(ms[0])}` : 'עוד לא התחיל')}</div>` : '<p>הספירה של ההלוואה מופסקת. אפשר להפעיל אותה שוב כאן.</p>'}
   <form class="stack-f" data-form="loan"><div class="f2"><label>סכום לחודש (₪)<input name="amount" type="number" min="1" step="0.01" inputmode="decimal" value="${L ? L.amount : 7950}" required></label><label>החודש של התשלום הראשון<input name="from" type="month" value="${L ? L.from : '2026-12'}" required></label><label>מספר תשלומים <span class="small mute">(ריק: עד שמפסיקים)</span><input name="n" type="number" min="0" step="1" inputmode="numeric" value="${L && +L.n > 0 ? L.n : ''}"></label><label>סכום ההלוואה (₪)<input name="principal" type="number" min="0" step="1" inputmode="numeric" value="${L && L.principal ? L.principal : 250000}"></label></div><div class="hd" style="margin:0"><button class="btn y">שמירה</button>${L ? '<span class="sp"></span><button type="button" class="btn sm" data-act="loanoff">הפסקת הספירה</button>' : ''}</div></form>
   ${tr.length ? `<h3 style="margin:14px 0 6px">העברות מהבנק על ההלוואה</h3><div class="card scroll"><table class="t2"><tbody>${tr.map(t => `<tr><td class="t">${dHe(t.date)}</td><td>${esc(t.name)}<div class="small mute">${esc(t.desc)}</div></td><td class="n">${money(t.amount)}</td></tr>`).join('')}</tbody></table></div><p class="small mute">${L ? 'אלה התשלומים עצמם, ולכן הם לא נספרים שוב בהוצאות. בהוצאות נספר הסכום הקבוע של החודש.' : 'כשהספירה מופסקת, ההעברות האלה נספרות כחיוב בבנק בלי מסמך, כמו קודם.'}</p>` : ''}
   <p class="small mute" style="margin-top:10px">לרואה החשבון: מהתשלום החודשי רק הריבית היא הוצאה. הקרן היא החזר של ההלוואה. כאן נספר התשלום המלא, כדי לראות כמה כסף יוצא מהעסק בכל חודש.</p>`)
}
// What we owe: the card's next bill, and supplier invoices as the server matched them to the bank and the card (F.debts).
function oweParts() {
  const D = F.debts || (F.expenses || []).filter(e => e.paid === false && e.total > 0).map(e => ({ ...e, st: 'owe', why: 'רשום במורנינג כלא שולם' }))
  const by = st => D.filter(d => d.st === st), cards = (F.accounts || []).filter(a => a.kind === 'card' && a.balance > 0)
  return { cards, owe: by('owe'), ask: by('ask'), found: by('found'), said: by('said'), total: sum(cards, a => a.balance) + sum(by('owe'), d => d.total) }
}
const debtName = d => `${esc(d.supplier || 'בלי ספק')} ${esc(d.number)}`
const debtHint = d => d.hint ? ` יש מהספק קבלה ${esc(d.hint.number)} מ־${dHe(d.hint.date)} על ${money(d.hint.total)}, ואולי היא כוללת גם את זו.` : ''
const autoBtn = d => d.supplier && d.supplier !== 'כללי' ? `<button class="linkbtn" data-act="autopay" data-id="${esc(d.id)}">הספק בהוראת קבע</button>` : ''
const debtPaid = d => `<button class="linkbtn" data-act="debtpaid" data-id="${esc(d.id)}">שולם</button>`
const debtBtns = d => `<button class="linkbtn" data-act="debtowe" data-id="${esc(d.id)}">לא שולם</button> · ${debtPaid(d)}${autoBtn(d) ? ' · ' + autoBtn(d) : ''}`
const debtUndo = d => `<button class="linkbtn" data-act="debtundo" data-id="${esc(d.id)}">ביטול הסימון</button>`
function oweModal() {
  if (!F) return
  openM(() => {
    const O = oweParts(), row = (d, note, btns) => `<div class="li"><span class="grow">${debtName(d)} · ${dHe(d.date)}${d.file ? ` · <a class="small" href="${esc(d.file)}" target="_blank" rel="noopener">החשבונית</a>` : ''}<div class="small mute">${note}${btns ? ' ' + btns : ''}</div></span>${money(d.total)}</div>`
    return `<h2>אני חייב: ${money(O.total)}</h2><div class="list" style="margin-top:8px">${O.cards.map(a => `<div class="li"><span class="grow">${esc(a.name)}, יורד ב־${a.chargeDay || 20} לחודש</span>${money(a.balance)}</div>`).join('')}${O.owe.map(d => row(d, d.why + '.', [debtPaid(d), d.why === 'סימנת שלא שולם' ? debtUndo(d) : '', autoBtn(d)].filter(Boolean).join(' · '))).join('')}${!O.cards.length && !O.owe.length ? '<p class="mute">אין חובות פתוחים שהאפליקציה רואה.</p>' : ''}</div>
     ${O.ask.length ? `<h3 style="margin:16px 0 4px">לבדיקה: ${money(sum(O.ask, d => d.total))}</h3><p class="small mute" style="margin:0 0 6px">רשומות במורנינג כשולמו, אבל לא נמצא להן תשלום בבנק או בכרטיס. עוד לא נספרות בחוב. "לא שולם" מוסיף אותן.</p><div class="list">${O.ask.map(d => row(d, debtHint(d), debtBtns(d))).join('')}</div>` : ''}
     ${O.found.length ? `<h3 style="margin:16px 0 4px">שולמו, ועוד לא סומנו במורנינג</h3><div class="list">${O.found.map(d => row(d, `${d.pay.src === 'bank' ? 'תשלום בבנק' : 'חיוב בכרטיס'} ב־${dHe(d.pay.date)}, ${money(d.pay.amount)}. לא נספרת בחוב.`, autoBtn(d))).join('')}</div>` : ''}
     ${O.said.length ? `<h3 style="margin:16px 0 4px">סימנת ששולמו</h3><div class="list">${O.said.map(d => row(d, 'לא נמצא תשלום בבנק או בכרטיס.', debtUndo(d))).join('')}</div>` : ''}
     ${Object.keys(F.autopay || {}).length ? `<h3 style="margin:16px 0 4px">בהוראת קבע</h3><p class="small mute" style="margin:0 0 6px">החשבוניות של הספקים האלה לא מופיעות כחוב ולא שולחות התראה.</p><div class="list">${Object.entries(F.autopay).map(([k, a]) => `<div class="li"><span class="grow">${esc(a.name)}</span><button class="linkbtn" data-act="autoundo" data-id="${esc(k)}">ביטול</button></div>`).join('')}</div>` : ''}
     <p class="small mute">הכרטיס: היתרה לחיוב הבא${F.accounts ? '' : ' (לא נטענה ממורנינג)'}. ${F.bankIncError ? 'הבנק לא נטען, ולכן החשבוניות מוצגות רק לפי הסימון במורנינג. ' : 'חשבונית יורדת מהחוב לבד כשהתשלום שלה מופיע בבנק או בכרטיס. '}טיוטות שעוד לא אושרו לא נספרות.</p>`
  })
}
function moneyPos() {
  if (!FIN || !F) return null
  const ar = FIN.ar.filter(d => d.billed), owedToMe = sum(ar, d => d.opened)
  const O = oweParts(), { cards, owe: unpaid } = O, unpT = sum(unpaid, e => e.total)
  const oweTxt = [cards.length ? cards.map(a => `${esc(a.name)} ${money(a.balance)} ב־${a.chargeDay || 20} לחודש`).join(', ') : F.accounts ? 'אין חיוב פתוח בכרטיס' : 'הכרטיס לא נטען', unpaid.length ? `${unpaid.length === 1 ? 'הוצאה אחת' : unpaid.length + ' הוצאות'} שלא שולמו ${money(unpT)}` : '', O.ask.length ? `ועוד ${money(sum(O.ask, d => d.total))} לבדיקה` : ''].filter(Boolean).join(' · ')
  const per = m => { const [y, mm] = m.split('-').map(Number); return y + '-' + String(mm - ((mm - 1) % 2)).padStart(2, '0') }
  const cur = per(S.today.slice(0, 7)), [cy, cm] = cur.split('-').map(Number), prev = cm === 1 ? (cy - 1) + '-11' : cy + '-' + String(cm - 2).padStart(2, '0')
  const name = p => { const [y, s] = p.split('-').map(Number); return `${HM[s - 1]}–${HM[s]} ${y}` }
  const dueM = cm === 11 ? (cy + 1) + '-01' : cy + '-' + String(cm + 2).padStart(2, '0')
  return { owedToMe, arN: ar.length, late: ar.filter(d => d.days > 45).length, iOwe: O.total, oweTxt, last: FIN.vat.find(v => v.period === prev), next: FIN.vat.find(v => v.period === cur), lastName: name(prev), nextName: name(cur), due: '15.' + dueM.slice(5) + '.' + dueM.slice(0, 4) }
}

function vOrders() {
  const f = SEL.of || 'open', all = Object.entries(S.orders || {})
  const key = o => OPEN.includes(o.status) ? '0' + (o.due || '9999') : '1' + String(99999999 - Number(String(o.date || '').replace(/-/g, '')))
  const list = all.filter(([, o]) => f === 'all' || (f === 'open' ? OPEN.includes(o.status) : o.status === f)).sort((a, b) => (key(a[1]) < key(b[1]) ? -1 : 1))
  const chip = (k, l, n) => `<button class="btn sm${f === k ? ' on' : ''}" data-act="of" data-id="${k}">${l}${n != null ? ' (' + n + ')' : ''}</button>`
  return `<div class="hd"><h1>הזמנות</h1><span class="sp"></span><button class="btn y" data-act="order">הזמנה חדשה</button></div>
  <div class="tabs">${chip('open', 'פתוחות', all.filter(([, o]) => OPEN.includes(o.status)).length)}${chip('delivered', 'נמסרו')}${chip('cancelled', 'בוטלו')}${chip('all', 'הכול')}</div>
  <div class="card scroll">${list.length ? `<table class="t2"><thead><tr><th>מס׳</th><th>לקוח</th><th>אספקה</th><th>מצב</th><th class="n">סכום</th><th>חשבונית</th></tr></thead><tbody>${list.map(([id, o]) => `<tr class="click" data-act="order" data-id="${esc(id)}"><td class="t">${o.no}</td><td>${esc(custName(o.customerId))}<div class="small mute">${esc((o.lines || []).map(l => (S.products[l.productId] ? S.products[l.productId].beer : l.desc) + ' ×' + l.qty).join(', '))}</div></td><td class="t">${o.due ? dHe(o.due) : '—'}${OPEN.includes(o.status) && o.due && o.due < S.today ? ' <span class="pill bad">באיחור</span>' : ''}</td><td>${stPill(o.status)}</td><td class="n">${money(orderTotal(o))}</td><td>${invStatus(o.invoiceNo)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">אין הזמנות כאן עדיין. מוסיפים עם "הזמנה חדשה".</div>'}</div>
  <p class="small mute">הסכומים בלי מע״מ. מצב התשלום של כל הזמנה מגיע ממורנינג, לפי מספר החשבונית שרשום בה.</p>`
}

function custDebt(c) { if (!F || !c) return 0; return sum((F.income || []).filter(d => [300, 305].includes(+d.type) && +d.status === 0 && +d.opened > 0 && (c.morningId ? d.clientId === c.morningId : d.client === c.name)), d => d.opened) }
function vCustomers() {
  const q = (SEL.cq || '').trim(), k = kegsAt()
  const list = Object.entries(S.customers || {}).filter(([, c]) => !q || String(c.name).includes(q) || String(areaName(c.areaId) || c.area || '').includes(q)).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name), 'he'))
  const last = id => Object.values(S.orders || {}).filter(o => o.customerId === id).sort((a, b) => (a.date < b.date ? 1 : -1))[0]
  return `<div class="hd"><h1>לקוחות</h1><span class="sp"></span>${S.morning.configured ? '<button class="btn" data-act="sync">סנכרון ממורנינג</button>' : ''}<button class="btn y" data-act="cust">לקוח חדש</button></div>${finNote()}
  <div style="margin-bottom:12px;max-width:360px"><input id="cq" placeholder="חיפוש לפי שם או אזור" value="${esc(q)}"></div>
  <div class="card scroll">${list.length ? `<table class="t2"><thead><tr><th>לקוח</th><th>סוג</th><th>אזור וימים</th><th class="n">חביות אצלו</th><th class="n">חוב פתוח</th><th>הזמנה אחרונה</th></tr></thead><tbody>${list.map(([id, c]) => { const lo = last(id); return `<tr class="click" data-act="cust" data-id="${esc(id)}"><td>${esc(c.name)}${c.morningId ? '' : ' <span class="pill">לא במורנינג</span>'}<div class="small mute">${esc([c.contact, c.phone].filter(Boolean).join(' · '))}</div></td><td>${esc(c.type || '')}</td><td>${esc([areaName(c.areaId) || c.area, c.days].filter(Boolean).join(' · ')) || '—'}</td><td class="n">${k[id] ? int(k[id]) : '—'}</td><td class="n">${F ? (custDebt(c) ? money(custDebt(c)) : '—') : '…'}</td><td class="t">${lo ? dHe(lo.date) : '—'}</td></tr>` }).join('')}</tbody></table>` : `<div class="empty">${S.morning.configured ? 'עוד אין לקוחות. "סנכרון ממורנינג" מביא את כל הלקוחות שכבר יש לך במורנינג.' : 'עוד אין לקוחות. כשמורנינג יחובר, הלקוחות שלך יגיעו משם בלחיצה.'}</div>`}</div>`
}

function supSpend(s) { if (!F || !s) return null; const since = (() => { const d = new Date(); d.setMonth(d.getMonth() - 3); return d.toISOString().slice(0, 7) })(); return sum((F.expenses || []).filter(e => e.month >= since && (s.morningId ? e.supplierId === s.morningId : (e.supplier || '').includes(s.name))), e => e.exVat) }
function vSuppliers() {
  const list = Object.entries(S.suppliers || {}).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name), 'he'))
  return `<div class="hd"><h1>ספקים</h1><span class="sp"></span>${S.morning.configured ? '<button class="btn" data-act="sync">סנכרון ממורנינג</button>' : ''}<button class="btn y" data-act="sup">ספק חדש</button></div>${finNote()}
  <div class="card scroll">${list.length ? `<table class="t2"><thead><tr><th>ספק</th><th>תחום</th><th>תנאי תשלום</th><th class="n">הוצאות ב־3 חודשים</th></tr></thead><tbody>${list.map(([id, s]) => `<tr class="click" data-act="sup" data-id="${esc(id)}"><td>${esc(s.name)}<div class="small mute">${esc([s.contact, s.phone].filter(Boolean).join(' · '))}</div></td><td>${esc(s.kind || '')}</td><td>${esc([s.terms, s.method].filter(Boolean).join(' · ')) || '—'}</td><td class="n">${F ? money(supSpend(s)) : '…'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">עוד אין ספקים.</div>'}</div>
  <p class="small mute">ההוצאות בלי מע״מ, לפי חשבוניות הספקים שאושרו במורנינג.</p>`
}

function vStock() {
  const rows = stockRows(), moves = (S.stock || []).slice().sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 25)
  return `<div class="hd"><h1>מוצרים ומלאי</h1><span class="sp"></span><button class="btn" data-act="move" data-id="packaging">אריזה</button><button class="btn" data-act="move" data-id="adjust">תיקון מלאי</button><button class="btn y" data-act="prod">מוצר חדש</button></div>
  <div class="card scroll"><table class="t2"><thead><tr><th>מוצר</th><th>קו</th><th class="n">מחיר</th><th class="n">במלאי</th><th class="n">שמור להזמנות</th><th class="n">פנוי</th><th class="n">רצפה</th></tr></thead><tbody>${rows.map(r => `<tr class="click" data-act="prod" data-id="${esc(r.id)}"><td>${esc(prodName(r.p))}${r.p.active === false ? ' <span class="pill">לא פעיל</span>' : ''}<div class="small mute">${esc(r.p.style || '')}</div></td><td>${esc(r.p.line || '')}</td><td class="n">${money(r.p.price)}${r.p.liters ? `<div class="small mute">${money1(r.p.price / r.p.liters)} לליטר</div>` : ''}</td><td class="n">${int(r.hand)}</td><td class="n">${int(r.res)}</td><td class="n"><b class="${r.free < 0 || (r.p.floor > 0 && r.free < r.p.floor) ? 'neg' : ''}">${int(r.free)}</b></td><td class="n">${r.p.floor ? int(r.p.floor) : '—'}</td></tr>`).join('') || '<tr><td colspan="7" class="mute">אין מוצרים</td></tr>'}</tbody></table></div>
  <p class="small mute">"שמור להזמנות" הוא מה שבהזמנות שעוד לא נמסרו. כשמסמנים הזמנה "נמסרה", הכמות יורדת מהמלאי לבד. "אריזה" מוסיפה למלאי את מה שמולא בפועל.</p>
  <div class="sec"><h2>תנועות אחרונות</h2><div class="card scroll">${moves.length ? `<table class="t2"><thead><tr><th>תאריך</th><th>מוצר</th><th>סוג</th><th class="n">כמות</th><th></th></tr></thead><tbody>${moves.map(m => `<tr><td class="t">${dHe(m.at)}</td><td>${esc(prodName(S.products[m.productId]))}</td><td>${{ packaging: 'אריזה', adjust: 'תיקון', delivery: 'מסירה' }[m.kind] || ''}${m.orderId && S.orders[m.orderId] ? ' · הזמנה ' + S.orders[m.orderId].no : ''}${m.note ? ' · ' + esc(m.note) : ''}</td><td class="n">${int(m.qty)}</td><td>${m.bottleId ? '<a class="small" href="#bottling">בביקבוק</a>' : m.kind !== 'delivery' ? `<button class="linkbtn" data-act="movedel" data-id="${esc(m.id)}">מחיקה</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="mute" style="margin:0">עוד אין תנועות. מתחילים עם "אריזה" או "תיקון מלאי" כדי להזין את מה שיש היום.</p>'}</div></div>`
}

// The period on the money tab: a month, a quarter, a year, since the start, or dates of one's own.
const FIN_START = '2026-10-01'
function finPer() {
  const k = SEL.mp || 'm:' + finMonth(), today = S.today, end = (y, mm) => new Date(Date.UTC(y, mm, 0)).toISOString().slice(0, 10)
  if (k.startsWith('m:')) { const mo = k.slice(2), [y, mm] = mo.split('-').map(Number); return { k, month: mo, from: mo + '-01', to: end(y, mm), label: mLabel(mo) + (mo === today.slice(0, 7) ? ' עד היום' : '') } }
  if (k.startsWith('q:')) { const [y, q] = k.slice(2).split('-').map(Number), a = (q - 1) * 3 + 1; return { k, from: `${y}-${String(a).padStart(2, '0')}-01`, to: end(y, a + 2), label: `רבעון ${q} ${y} (${HM[a - 1]}–${HM[a + 1]})` } }
  if (k.startsWith('y:')) { const y = +k.slice(2); return { k, from: `${y}-01-01`, to: `${y}-12-31`, label: `שנת ${y}` } }
  if (k === 'all') return { k, from: FIN_START, to: today, label: 'מאז ההקמה' }
  const f = dOk(SEL.cf) ? SEL.cf : today.slice(0, 7) + '-01', t = dOk(SEL.ct) ? SEL.ct : today
  return { k: 'c', from: f <= t ? f : t, to: f <= t ? t : f, label: 'תאריכים לבחירה', custom: true }
}
const dOk = x => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ''))
function perSel(P) {
  const ms = FIN.monthly.map(x => x.month).reverse(), qs = [...new Set(ms.map(m => m.slice(0, 4) + '-' + Math.ceil(+m.slice(5) / 3)))], ys = [...new Set(ms.map(m => m.slice(0, 4)))]
  const o = (v, l) => `<option value="${v}"${v === P.k ? ' selected' : ''}>${esc(l)}</option>`
  return `<select id="mpsel" style="width:auto"><optgroup label="חודש">${ms.map(m => o('m:' + m, mLabel(m))).join('')}</optgroup><optgroup label="רבעון">${qs.map(q => o('q:' + q, `רבעון ${q.slice(5)} ${q.slice(0, 4)}`)).join('')}</optgroup><optgroup label="שנה">${ys.map(y => o('y:' + y, 'שנת ' + y)).join('')}</optgroup><optgroup label="עוד">${o('all', 'מאז ההקמה')}${o('c', 'תאריכים לבחירה…')}</optgroup></select>${P.custom ? `<input type="date" id="mpfrom" value="${P.from}" style="width:auto"><input type="date" id="mpto" value="${P.to}" style="width:auto">` : ''}`
}
function vMoney() {
  const note = finNote()
  if (!FIN) return `<div class="hd"><h1>כספים</h1></div>${note || '<div class="note">טוען…</div>'}`
  const P = finPer(), m = P.month || finMonth(), r = FIN.agg(P.from, P.to), ms = FIN.monthly
  const inD = ds => !!ds && ds >= P.from && ds <= P.to, inM = x => !!x && x >= P.from.slice(0, 7) && x <= P.to.slice(0, 7)
  const mx = Math.max(1, ...ms.map(x => Math.max(x.income, x.costs)))
  const tax = FIN.tax.filter(t => inD(t.date)), pay = (F.payroll || []).filter(p => inM(p.month)), exp = (F.expenses || []).filter(e => inD(e.date)).sort((a, b) => (a.date < b.date ? -1 : 1))
  const cm = {}; const addc = (c, a) => { cm[c] = (cm[c] || 0) + a }
  for (const e of exp) if (e.category !== 'פקדון' && !isAcqE(e)) addc(e.category, +e.exVat || 0)
  for (const t of tax) addc('מס קנייה על בירה (מחושב)', t.tax)
  for (const p of pay) addc('שכר עובדי מבשלה (מהאפליקציה)', +p.total || 0)
  for (const x of FIN.man.filter(x => inM(x.month))) addc((x.item || 'אחר') + ' (ידני)', +x.amount || 0)
  for (const x of ms.filter(x => inM(x.month))) if (FIN.loanM(x.month)) addc(LOAN_CAT, FIN.loanM(x.month))
  const cats = Object.entries(cm).filter(([, v]) => v).sort((a, b) => b[1] - a[1]), cmx = Math.max(1, ...cats.map(c => c[1]))
  const arT = sum(FIN.ar.filter(d => d.billed), d => d.opened), unb = sum(FIN.ar.filter(d => !d.billed), d => d.opened), miss = P.month ? FIN.missing(P.month) : []
  const curRate = rateFor(S.today.slice(0, 7)), when = new Date(F.at)
  return `<div class="hd"><h1>כספים</h1><span class="sp"></span>${perSel(P)}<button class="btn sm" data-act="finreload">רענון ממורנינג</button></div>
  ${note}<p style="margin:-6px 0 8px"><b>${esc(P.label)}</b> <span class="small mute">${dHe(P.from)} עד ${dHe(P.to > S.today ? S.today : P.to)}</span></p><p class="small mute" style="margin-top:-6px">הכול בלי מע״מ. ${r.fromBank ? 'הכנסה היא כסף שנכנס לבנק: תשלום של לקוח (לפי החשבונית שלו) וסליקת אשראי. כסף של הבעלים והחזרי מע״מ לא נספרים' : 'הכנסה נרשמת רק כשיש קבלה על חשבונית מס, בחודש הקבלה' + (F.bankIncError ? ' (נתוני הבנק לא נטענו: ' + esc(F.bankIncError) + ')' : '')}. עודכן ממורנינג ב־${when.getHours()}:${String(when.getMinutes()).padStart(2, '0')}.</p>
  ${miss.length ? `<div class="warnbox"><b>עוד לא נרשמו לחודש הזה:</b> ${esc(miss.join(', '))}. עד שיירשמו, התוצאה כאן גבוהה מהאמת.</div>` : ''}
  ${F.payrollError ? `<div class="warnbox">${esc(F.payrollError)}</div>` : ''}
  ${FIN.asks.length ? `<div class="card" style="margin-bottom:10px"><h2 style="margin-bottom:8px">${FIN.asks.length === 1 ? 'הפקדה אחת מחכה' : FIN.asks.length + ' הפקדות מחכות'} לאישור שלך</h2>${FIN.asks.map(incAlert).join('')}</div>` : ''}
  <div class="kpis">${r.fromBank ? kpiAct('inclist', 'כל כסף שנכנס, שורה שורה', 'הכנסות (נכנס לבנק)', money(r.income), `${r.incN} הפקדות · לפי קבלות ${money(r.incomeRcpt)} · חויבו ${money(r.invoiced)}`) : kpiGo('הכנסות (קבלות)', money(r.income), `${r.docs || 0} חשבוניות שולמו · חויבו ${P.month ? 'החודש' : 'בתקופה'} ${money(r.invoiced)}`)}${kpiGo('הוצאות', money(r.costs), `מורנינג ${money(r.costsMorning)}${r.costsNoDoc ? ` · בלי מסמך ${money(r.costsNoDoc)} (${r.noDocN})` : ''} · מס קנייה ${money(r.beerTax)} · שכר מבשלה ${money(r.payroll)}${r.loan ? ` · הלוואה ${money(r.loan)}` : ''} · ידני ${money(r.costsManual)}`)}${kpi('תוצאה', money(r.profit), r.income ? 'שיעור ' + pct(r.profit / r.income) : '', r.profit < 0 ? 'neg' : '')}${FIN.acq.length ? kpiAct('acqlist', 'כל התשלומים על רכישת המבשלה', 'רכישת המבשלה', money(r.invest), `השקעה, לא בהוצאות ובתוצאה · עד היום ${money(sum(FIN.acq, a => a.amount))}`) : ''}${kpi('ליטרי בירה', int(r.liters), `מחיר ממוצע בחביות ${money1(r.ppl)} · אחרי מס ${money1(r.pplNet)}`)}${kpiAct('arlist', 'כל מה שממתין לתשלום, מסמך מסמך', 'ממתין לתשלום', money(arT), `ועוד ${money(unb)} בחשבונות עסקה`)}</div>
  <div class="g2"><div class="card"><h2>הכנסות מול הוצאות</h2><div class="trend">${ms.map(x => `<div class="mo${inM(x.month) ? ' sel' : ''}" data-act="msel" data-id="${x.month}"><b class="${x.profit < 0 ? 'neg' : ''}">${x.income || x.costs ? nf0.format(Math.round(x.profit / 1000)) + 'K' : ''}</b><div class="pair"><i style="height:${x.income / mx * 100}%" title="הכנסות"></i><i class="c" style="height:${x.costs / mx * 100}%" title="הוצאות"></i></div><small>${HM[+x.month.slice(5) - 1]}</small></div>`).join('')}</div><p class="small mute">ירוק: הכנסות. אפור: הוצאות. המספר מעל: התוצאה באלפי ₪.</p></div>
  <div class="card"><h2>לאן הלך הכסף</h2><div class="bars">${cats.map(([c, v]) => `<div class="bar2${c === LOAN_CAT ? ' click" data-act="loan' : ''}"><span>${esc(c)}</span><i class="${/\(ידני\)$/.test(c) ? 'm' : ''}" style="width:${Math.max(2, v / cmx * 100)}%"></i>${money(v)}</div>`).join('') || '<p class="mute">אין הוצאות בתקופה הזו.</p>'}</div>${r.invest ? `<div class="li click" data-act="acqlist" style="margin-top:10px"><span class="grow">ובנפרד, השקעה: <b>רכישת המבשלה</b> <span class="small mute">(${r.investN === 1 ? 'תשלום אחד' : r.investN + ' תשלומים'})</span></span>${money(r.invest)}</div>` : ''}</div></div>
  <div class="sec"><h2>מס קנייה על בירה</h2><p>ב${P.month ? mLabel(m) : 'תקופה'} נמכרו <b>${int(r.liters)}</b> ליטר. לפי <span class="t">${nf2.format(r.rate || curRate)} ₪</span> לליטר, המס הוא <b>${money(r.beerTax)}</b>.</p>
   <div class="card scroll"><table class="t2"><thead><tr><th>תאריך</th><th>חשבונית</th><th>לקוח</th><th class="n">ליטרים</th><th>איך חושב</th><th class="n">מס</th><th></th></tr></thead><tbody>${tax.map(t => `<tr><td class="t">${dHe(t.date)}</td><td class="t">${esc(t.number)}</td><td>${esc(t.client)}</td><td class="n">${t.open && !t.liters ? '—' : int(t.liters)}</td><td class="${t.open ? 'neg' : ''}">${t.open ? 'חסרה כמות: ' + esc(t.unknown) : esc(t.how) + (t.note ? ' · ' + esc(t.note) : '')}</td><td class="n">${money(t.tax)}</td><td>${t.fixed ? `<button class="linkbtn" data-act="litclear" data-id="${esc(t.id)}">ביטול התיקון</button>` : `<button class="linkbtn" data-act="lit" data-id="${esc(t.id)}">${t.open ? 'הזנת כמות' : 'תיקון'}</button>`}</td></tr>`).join('') || '<tr><td colspan="7" class="mute">אין בתקופה הזו חשבוניות מס שנמכרה בהן בירה.</td></tr>'}</tbody></table></div>
   <p class="small mute">בירה לפי ליטר לפי הכמות, בקבוקים ופחיות לפי 330 מ״ל, חבית לפי ${F.settings.kegLiters || 20} ליטר. התעריף מ${mLabel(Object.keys(F.rates).sort().pop() || '2026-10')}: <span class="t">${nf2.format(curRate)} ₪</span> לליטר. <button class="linkbtn" data-act="rate">עדכון תעריף</button></p></div>
  <div class="sec"><h2>שכר עובדי המבשלה</h2><div class="card scroll"><table class="t2"><thead><tr><th>עובד</th><th>סוג שכר</th><th class="n">שעות</th><th class="n">שכר</th><th class="n">נסיעות</th><th class="n">סה״כ</th></tr></thead><tbody>${pay.map(p => `<tr><td>${esc(p.employee)}</td><td>${p.pay_type === 'monthly' ? 'משכורת חודשית' : 'לפי שעה'}</td><td class="n">${p.hours ? nf1.format(p.hours) : '—'}</td><td class="n">${money(p.wage)}</td><td class="n">${p.travel ? money(p.travel) : '—'}</td><td class="n">${money(p.total)}</td></tr>`).join('') || '<tr><td colspan="6" class="mute">אין בתקופה הזו עובדים שהתפקיד העיקרי שלהם "מבשלה" באפליקציית הפאב.</td></tr>'}</tbody></table></div><p class="small mute">מאפליקציית משמרות הפאב: ברוטו ונסיעות, לפני עלויות מעסיק.</p></div>
  <div class="sec"><h2>כל ההוצאות ממורנינג</h2><div class="card scroll"><table class="t2"><thead><tr><th>תאריך</th><th>ספק</th><th>סוג</th><th class="n">סכום</th></tr></thead><tbody>${exp.map(e => `<tr><td class="t">${dHe(e.date)}</td><td>${esc(e.supplier)}</td><td>${e.category === 'פקדון' ? 'פקדון (לא נספר)' : isAcqE(e) ? 'רכישת המבשלה (השקעה, לא נספר בהוצאות)' : esc(e.category)}</td><td class="n">${money(e.exVat)}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">אין הוצאות במורנינג בתקופה הזו.</td></tr>'}</tbody></table></div></div>
  <div class="sec"><h2>עלויות שלא עוברות במורנינג</h2>${loanLine()}<form class="card f2" data-form="manual" style="align-items:end"><label>חודש<select name="month">${ms.slice().reverse().map(x => `<option value="${x.month}"${x.month === m ? ' selected' : ''}>${mLabel(x.month)}</option>`).join('')}</select></label><label>סוג<select name="item"><option>שכר</option><option>מאלט, כשות ושמרים (נפתלי)</option><option>חשמל</option><option>מים</option><option>ביטוח</option><option>רכב ודלק</option><option>ארנונה</option><option>אחר</option></select></label><label>סכום בלי מע״מ<input name="amount" type="number" min="1" step="1" inputmode="numeric" required></label><label>הערה<input name="note" maxlength="80"></label><button class="btn">הוספה</button></form>
   ${FIN.man.length ? `<div class="card scroll" style="margin-top:10px"><table class="t2"><tbody>${FIN.man.slice().sort((a, b) => (a.month < b.month ? 1 : -1)).map(x => `<tr><td>${mLabel(x.month)}</td><td>${esc(x.item)}</td><td class="n">${money(x.amount)}</td><td>${esc(x.note || '')}</td><td><button class="linkbtn" data-act="mandel" data-id="${esc(x.id)}">מחיקה</button></td></tr>`).join('')}</tbody></table></div>` : ''}</div>
  <div class="g2 sec"><div><h2 style="margin-bottom:10px">ממתינים לתשלום</h2><div class="card scroll"><table class="t2"><thead><tr><th>לקוח</th><th>מסמך</th><th class="n">ימים</th><th class="n">פתוח</th></tr></thead><tbody>${FIN.ar.map(d => `<tr><td>${esc(d.client)}</td><td>${esc(d.typeName)} ${esc(d.number)}</td><td class="n${d.days > 45 ? ' neg' : ''}">${d.days}</td><td class="n">${money(d.opened)}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">אין מסמכים פתוחים.</td></tr>'}</tbody></table></div><p class="small mute">כולל מע״מ. לקוח ששילם: מפיקים לו קבלה במורנינג מתוך החשבונית, והכסף נכנס להכנסות.</p></div>
  <div><h2 style="margin-bottom:10px">מע״מ לפי תקופה</h2><div class="card scroll"><table class="t2"><thead><tr><th>תקופה</th><th class="n">על הכנסות</th><th class="n">על הוצאות</th><th class="n">לתשלום</th></tr></thead><tbody>${FIN.vat.map(v => { const [y, s] = v.period.split('-').map(Number); return `<tr><td>${HM[s - 1]}–${HM[s] || ''} ${y}</td><td class="n">${money(v.out)}</td><td class="n">${money(v.inn)}</td><td class="n">${money(v.out - v.inn)}</td></tr>` }).join('')}</tbody></table></div><p class="small mute">הערכה, לפי תאריך חשבונית המס. רואה החשבון קובע את הסכום הסופי.</p></div></div>`
}

function vSettings() {
  const own = ME().role === 'owner'
  return `<div class="hd"><h1>הגדרות</h1></div><div class="g2"><div class="stack-f">
  ${own ? `<form class="card stack-f" data-form="morning"><h2>חיבור למורנינג</h2><p style="margin:0">${S.morning.configured ? `<span class="pill ok">מחובר</span> מפתח ${esc(S.morning.id)}. אפשר להחליף מפתח כאן.` : 'כדי שהכספים, הלקוחות והספקים יגיעו ממורנינג, יוצרים מפתח API במורנינג ומדביקים כאן את המזהה ואת הסוד.'}</p>
   <label>מזהה המפתח (ID)<input name="morningId" dir="ltr" autocomplete="off" required></label><label>הסוד (Secret)<input name="morningSecret" type="password" dir="ltr" autocomplete="off" required></label>
   <div><button class="btn y">שמירה ובדיקה</button></div><p class="small mute" style="margin:0">המפתח נשמר בשרת של האפליקציה ולא מוצג שוב. רק אתה יכול לשנות אותו.</p></form>
  <form class="card stack-f" data-form="calendar"><h2>חיבור ליומן Google</h2>${S.calendar && S.calendar.configured ? `<p style="margin:0"><span class="pill ok">מחובר</span> ${esc(S.calendar.name || 'יומן')}. האפליקציה קוראת ממנו כל 10 דקות. <button type="button" class="linkbtn" data-act="caloff" style="min-height:0">ניתוק</button></p>` : `<p style="margin:0">האפליקציה קוראת את היומן המשותף דרך "הכתובת הסודית בפורמט iCal" שלו:</p><ol class="small" style="margin:0;padding-inline-start:20px"><li>ביומן Google במחשב, מחוברים כ־office.mezeg@gmail.com.</li><li>ליד היומן MEZEG+Shitta: שלוש הנקודות ← "הגדרות ושיתוף".</li><li>בחלק "שילוב היומן": מעתיקים את "כתובת סודית בפורמט iCal".</li><li>מדביקים כאן ושומרים.</li></ol>`}
   <label>${S.calendar && S.calendar.configured ? 'החלפת הכתובת' : 'הכתובת הסודית בפורמט iCal'}<input name="url" type="url" dir="ltr" autocomplete="off" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" required></label>
   <div><button class="btn y">שמירה ובדיקה</button></div><p class="small mute" style="margin:0">הכתובת נשמרת בשרת של האפליקציה ולא מוצגת שוב. מי שמחזיק אותה יכול לקרוא את היומן, אז לא שולחים אותה לאף אחד.</p></form>
  <form class="card stack-f" data-form="gmail"><h2>תיבת המייל של העסק</h2>${S.gmail && S.gmail.configured ? `<p style="margin:0"><span class="pill ok">מחוברת</span> <span dir="ltr">${esc(S.gmail.user)}</span>. האפליקציה בודקת בה שכל חשבונית הגיעה למורנינג, ושולחת ממנה לרואה החשבון. <button type="button" class="linkbtn" data-act="gmailoff" style="min-height:0">ניתוק</button></p>` : `<p style="margin:0">כדי לבדוק שכל חשבונית שמגיעה במייל נכנסת למורנינג, ולשלוח מסמכים לרואה החשבון, האפליקציה צריכה גישה לתיבה office.mezeg עם "סיסמת אפליקציה" של Google:</p><ol class="small" style="margin:0;padding-inline-start:20px"><li>מחוברים ל־Google בתור office.mezeg@gmail.com, ופותחים את <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener">myaccount.google.com/apppasswords</a>. אם כתוב שזה לא זמין, מפעילים קודם "אימות דו־שלבי" באבטחה של החשבון.</li><li>בשם האפליקציה כותבים "שיטה ניהול" ולוחצים "יצירה".</li><li>מעתיקים את 16 האותיות שמופיעות ומדביקים כאן.</li></ol>`}
   <div class="f2"><label>כתובת Gmail<input name="user" type="email" dir="ltr" autocomplete="off" value="${esc((S.gmail && S.gmail.user) || 'office.mezeg@gmail.com')}" required></label><label>סיסמת אפליקציה (16 אותיות)<input name="pass" type="password" dir="ltr" autocomplete="off" required></label></div>
   <div><button class="btn y">${S.gmail && S.gmail.configured ? 'החלפה ובדיקה' : 'חיבור ובדיקה'}</button></div><p class="small mute" style="margin:0">הסיסמה נשמרת רק בשרת של האפליקציה ולא מוצגת שוב. אפשר לבטל אותה בכל רגע באותו עמוד של Google.</p></form>
  ${S.acct ? `<form class="card stack-f" data-form="acctcfg"><h2>רואה החשבון ומורנינג</h2>
   <label>המייל של רואה החשבון (ריווחית)<input name="to" type="email" dir="ltr" autocomplete="off" value="${esc(S.acct.to)}" placeholder="למשל 123456789@rivh.it"></label>
   <label>כתובת ההוצאות של מורנינג<input name="morning" type="email" dir="ltr" autocomplete="off" value="${esc(S.acct.morning)}" placeholder="…@expenses.morning.co"></label>
   <label>מורנינג שולח לרו״ח בעצמו את מסמכי ההכנסה, ממסמכים שהופקו מ־<input name="autoFrom" type="date" value="${esc(S.acct.autoFrom)}"></label>
   <label class="chk"><input type="checkbox" name="autoSend"${S.acct.autoSend ? ' checked' : ''}> לשלוח לבד לרו״ח כל מסמך חדש, ולבדוק שהמייל יצא ולא חזר</label>
   <label class="chk"><input type="checkbox" name="autoFwd"${S.acct.autoFwd ? ' checked' : ''}> להעביר לבד למורנינג חשבונית שהגיעה במייל ולא הגיעה אליו תוך שעה וחצי</label>
   <div><button class="btn">שמירה</button></div><p class="small mute" style="margin:0">כתובת ההוצאות של מורנינג נמצאת במורנינג בהוצאות ← "העלאת הוצאות במייל". התאריך: מאז שהופעל במורנינג "העתק מכל מסמך הנהלת חשבונות שהפקתי". אם מכבים את זה במורנינג, מוחקים כאן את התאריך, והאפליקציה תשלח גם את מסמכי ההכנסה.</p></form>` : ''}
  <form class="card stack-f" data-form="settings"><h2>מחירים וחישובים</h2><div class="f2"><label>מחיר סיטונאי לליטר (₪)<input name="listPrice" type="number" step="0.5" value="${esc(S.settings.listPrice || 18)}"></label><label>ליטרים בחבית<input name="kegLiters" type="number" value="${esc(S.settings.kegLiters || 20)}"></label><label>מע״מ (%)<input name="vatRate" type="number" value="${esc(S.settings.vatRate || 18)}"></label></div><div><button class="btn">שמירה</button></div></form>` : ''}
  <form class="card stack-f" data-form="password"><h2>הסיסמה שלי</h2><label>הסיסמה הנוכחית<input name="old" type="password" autocomplete="current-password" dir="ltr" required></label><label>סיסמה חדשה, לפחות 6 תווים<input name="password" type="password" autocomplete="new-password" dir="ltr" required minlength="6"></label><div><button class="btn">החלפה</button></div></form></div>
  ${own ? `<div class="card"><div class="hd"><h2>מי נכנס למערכת</h2><span class="sp"></span><button class="btn sm y" data-act="user">משתמש חדש</button></div><div class="list">${S.users.map(u => `<div class="li click" data-act="user" data-id="${esc(u.id)}"><div class="grow"><b>${esc(u.name)}</b> <span class="small mute t">${esc(u.phone)}</span><div class="small mute">${u.role === 'owner' ? 'בעלים, רואה הכול' : u.role === 'brewer' ? 'מבשל: רק הזנת ביקבוק' : (u.finance ? 'רואה הכול, כולל כספים' : 'רואה הכול חוץ מכספים')}</div></div>${u.active ? '' : '<span class="pill bad">מנותק</span>'}</div>`).join('')}</div><p class="small mute">כל אחד נכנס עם הטלפון שלו וסיסמה. את הסיסמה הראשונה אתה קובע, והוא יכול להחליף אותה בהגדרות.</p></div>` : '<div class="card"><h2>מה אפשר לשנות כאן</h2><p style="margin:0">החיבור למורנינג, המחירים והמשתמשים בידי בן.</p></div>'}</div>`
}

/* ---------- bottling: the brewer enters how many bottles were filled; Ben checks the invoice and issues it (Ben, 21.12.2026) ---------- */
let BT = null, BTERR = '', BTBUSY = false
async function loadBot(force) {
  if (BTBUSY || !ME().finance) return; BTBUSY = true; BTERR = ''
  try { BT = await api('bottling'); BT.loadedAt = Date.now(); if (force) toast('עודכן') }
  catch (e) { if (!e.quiet) BTERR = e.msg || 'הביקבוקים לא נטענו' }
  finally { BTBUSY = false; draw(); paintM() }
}
const isBrewer = () => ME().role === 'brewer'
const nf4 = new Intl.NumberFormat('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) // a price per bottle at a liter price, such as 6.765
const money2 = v => ok(v) ?`<span class="t">${v < 0 ? '−' : ''}${nf2.format(Math.abs(v))} ₪</span>` : '—'
const unitW = p => { const k = String((p && p.pack) || ''); return /פחית/.test(k) ? 'פחיות' : /ארגז/.test(k) ? 'ארגזים' : /בקבוק/.test(k) ? 'בקבוקים' : /חבית/.test(k) ? 'חביות' : 'יחידות' }
const BST = { new: ['מחכה לחשבונית', 'warn'], pending: ['בהפקה', 'warn'], invoiced: ['הופקה חשבונית', 'ok'], skip: ['בלי חשבונית', ''], stock: ['למלאי של שיטה', 'ok'] }
const bstPill = r => { const s = BST[r.st] || [r.st, '']; return `<span class="pill ${s[1]}">${esc(isBrewer() && r.st === 'new' ? 'נשלח לבן' : isBrewer() && r.st === 'invoiced' ? 'בן הוציא חשבונית' : s[0])}</span>` }
const botCust = r => (r.customerId ? custName(r.customerId) : 'מלאי שיטה')
const botBeer = r => (S.products[r.productId] ? S.products[r.productId].beer : 'בירה')
// today's bottling in the shared calendar, so the customer is one tap away
const packToday = () => (CAL ? calEvents().filter(e => e.kind === 'pack' && e.date <= S.today && e.end >= S.today) : [])
// The form, on the brewer's phone and in a modal for Ben and Ido. SEL.bc/bp keep the choices while it is drawn again.
function bottleForm(inModal) {
  const cs = Object.entries(S.customers || {}).filter(([, c]) => c.active !== false).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name), 'he'))
  const cur = SEL.bc || '', ords = cur && cur !== '_' ? Object.values(S.orders || {}).filter(o => o.customerId === cur && OPEN.includes(o.status)) : []
  const want = new Set(ords.flatMap(o => (o.lines || []).map(l => l.productId)).filter(Boolean))
  const keg = p => (/חבית/.test(p.pack || '') ? 1 : 0)
  const ps = Object.entries(S.products || {}).filter(([, p]) => p.active !== false).sort((a, b) => (want.has(b[0]) - want.has(a[0])) || (keg(a[1]) - keg(b[1])) || String(a[1].beer).localeCompare(String(b[1].beer)))
  const pcur = !ps.length || SEL.bp === '_new' ? '_new' : SEL.bp && S.products[SEL.bp] ? SEL.bp : ((ps.find(([k]) => want.has(k)) || ps[0] || [''])[0])
  const opt = ([k, p]) => `<option value="${esc(k)}"${k === pcur ? ' selected' : ''}>${esc(prodName(p))}</option>`
  const pick = packToday(), F0 = SEL.bf || {}, hand = `<option value="_new"${pcur === '_new' ? ' selected' : ''}>בירה אחרת, הקלדה ידנית…</option>`
  return `<form class="stack-f" data-form="bottle"${inModal ? ' data-m="1"' : ''}>
   ${pick.length ? `<div><div class="small mute" style="margin-bottom:6px">היום ביומן</div><div class="stack-f" style="gap:6px">${pick.map(e => `<button type="button" class="ev k-pack" data-act="botpick" data-id="${esc(e.cid || '')}" style="font-size:15px;padding:8px 10px">${esc(e.title)}${e.cid ? '' : ' <span class="small mute">(לא זוהה לקוח)</span>'}</button>`).join('')}</div></div>` : ''}
   <label>למי בוקבק<select name="customerId" required><option value="">בחירה…</option><option value="_"${cur === '_' ? ' selected' : ''}>בירות שיטה, למלאי (בלי לקוח)</option>${cs.map(([k, c]) => `<option value="${esc(k)}"${k === cur ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
   ${ords.length ? `<p class="small mute" style="margin:-6px 0 0">בהזמנה פתוחה: ${esc(ords.map(o => linesTxt(o)).join(' · '))}</p>` : ''}
   <label data-nokeep>איזו בירה<select name="productId" required>${want.size ? `<optgroup label="בהזמנה של הלקוח">${ps.filter(([k]) => want.has(k)).map(opt).join('')}</optgroup><optgroup label="כל הבירות">${ps.filter(([k]) => !want.has(k)).map(opt).join('')}</optgroup>` : ps.map(opt).join('')}${hand}</select></label>
   <div id="bqnew"${pcur === '_new' ? '' : ' hidden'}><div class="f2"><label>שם הבירה<input name="beer" maxlength="80" autocomplete="off" value="${esc(F0.beer || '')}" placeholder="למשל בני דובים"></label><label>במה היא${sel('pack', [['', 'בחירה…'], ...PACKS], F0.pack)}</label></div>
   <p class="small mute" style="margin:8px 0 0">הבירה נוספת לרשימה, ובפעם הבאה בוחרים אותה משם.</p></div>
   <label><span id="bqlbl">כמה ${esc(unitW(pcur === '_new' ? { pack: F0.pack } : S.products[pcur]))} בדיוק</span><input name="qty" type="number" inputmode="numeric" min="1" step="1" required value="${esc(F0.qty || '')}" style="font-size:28px;min-height:64px;text-align:center" placeholder="0"></label>
   <div class="f2"><label>תאריך הביקבוק<input type="date" name="at" value="${esc(F0.at || S.today)}" max="${S.today}" min="${addDays(S.today, -30)}" required></label><label>אצווה או הערה<input name="note" maxlength="120" value="${esc(F0.note || '')}" placeholder="למשל מספר אצווה"></label></div>
   <button class="btn y big">${isBrewer() ? 'שמירה ושליחה לבן' : 'שמירה'}</button>
   <p class="small mute" style="margin:0">${isBrewer() ? 'בן מקבל הודעה, והחשבונית ללקוח מחכה אצלו לבדיקה.' : 'נכנס למלאי של הבירה. ביקבוק ללקוח מחכה לחשבונית במסך הביקבוק.'}</p></form>`
}
// Keep what was typed when the form is drawn again after choosing a customer.
function keepBottle(f) { SEL.bf = { qty: f.qty.value, at: f.at.value, note: f.note.value, beer: f.beer.value, pack: f.pack.value } }
function redrawBottle(f) { if (f.dataset.m) paintM(); else { draw(); const q = document.querySelector('form[data-form=bottle] [name=qty]'); if (q && !q.value && matchMedia('(min-width:700px)').matches) q.focus({ preventScroll: true }) } }
const pwForm = () => `<form class="stack-f" data-form="password"><label>הסיסמה הנוכחית<input name="old" type="password" autocomplete="current-password" dir="ltr" required></label><label>סיסמה חדשה, לפחות 6 תווים<input name="password" type="password" autocomplete="new-password" dir="ltr" required minlength="6"></label><div><button class="btn">החלפה</button></div></form>`
// The brewer's whole app: the form, and what he entered in the last two weeks.
function vBrewer() {
  const mine = Object.entries(S.bottling || {}).sort((a, b) => (b[1].createdAt || 0) - (a[1].createdAt || 0))
  return `<div class="hd"><h1>ביקבוק</h1></div>
  ${SEL.bdone ? `<div class="note" style="background:color-mix(in srgb,var(--ok) 16%,var(--card))"><span><b>נשמר ונשלח לבן:</b> ${esc(SEL.bdone)}</span></div>` : ''}${calNote()}
  <div class="g2"><div class="card">${bottleForm(false)}</div>
  <div class="stack-f"><div class="card"><h2 style="margin-bottom:8px">מה הזנת לאחרונה</h2>${mine.length ? `<div class="list">${mine.map(([id, r]) => `<div class="li"><div class="grow"><b class="t">${nf0.format(r.qty)}</b> ${esc(unitW(S.products[r.productId]))} ${esc(botBeer(r))} · ${esc(botCust(r))}<div class="small mute">${dHe(r.at)}${r.note ? ' · ' + esc(r.note) : ''}</div></div><div style="display:flex;flex-direction:column;align-items:flex-end">${bstPill(r)}${r.at >= addDays(S.today, -1) && ['new', 'stock'].includes(r.st) ? `<button class="linkbtn" data-act="botdel" data-id="${esc(id)}">מחיקה</button>` : ''}</div></div>`).join('')}</div>` : '<p class="mute" style="margin:0">עוד לא הזנת ביקבוק.</p>'}
   <p class="small mute" style="margin:10px 0 0">טעית? מוחקים ומזינים שוב, באותו יום או למחרת. אחר כך מתקנים דרך בן.</p></div>
  <details class="card"><summary style="cursor:pointer;min-height:32px">החלפת הסיסמה שלי</summary><div style="margin-top:12px">${pwForm()}</div></details></div></div>`
}
// Ben and Ido: the invoices waiting, one per customer, and every bottling of the last months.
function vBottling() {
  const fin = ME().finance, recs = Object.entries(S.bottling || {}).sort((a, b) => (a[1].at < b[1].at ? 1 : a[1].at > b[1].at ? -1 : (b[1].createdAt || 0) - (a[1].createdAt || 0)))
  const waiting = recs.filter(([, r]) => r.st === 'new' || r.st === 'pending')
  let inv = ''
  if (fin) {
    if (BTERR) inv = `<div class="note"><span><b>לא נטען:</b> ${esc(BTERR)}</span><span class="sp"></span><button class="btn sm" data-act="botreload">שוב</button></div>`
    else if (!BT) inv = `<div class="note">${BTBUSY ? 'טוען את החשבוניות ובודק מקדמות במורנינג…' : ''}</div>`
    else inv = (BT.morningError ? `<div class="note"><span>${esc(BT.morningError)}</span></div>` : '') + (BT.drafts.length ? `<div class="grid">${BT.drafts.map(draftCard).join('')}</div>` : '<div class="empty">אין ביקבוק שמחכה לחשבונית.</div>')
  }
  return `<div class="hd"><h1>ביקבוק</h1><span class="sp"></span>${fin ? '<button class="btn sm" data-act="botreload">רענון</button>' : ''}<button class="btn y" data-act="botnew">הזנת ביקבוק</button></div>
  ${fin ? `<div class="sec" style="margin-top:0"><h2>מחכה לחשבונית</h2>${inv}</div>` : (waiting.length ? `<div class="note">${waiting.length === 1 ? 'ביקבוק אחד מחכה' : waiting.length + ' ביקבוקים מחכים'} לחשבונית אצל בן.</div>` : '')}
  <div class="sec"><h2>ביקבוקים אחרונים</h2><div class="card scroll">${recs.length ? `<table class="t2 stack"><thead><tr><th>תאריך</th><th>מי הזין</th><th>לקוח</th><th>בירה</th><th class="n">כמות</th><th>מצב</th><th></th></tr></thead><tbody>${recs.map(([id, r]) => `<tr><td class="t" data-l="תאריך">${dHe(r.at)}</td><td data-l="מי הזין">${esc(r.by || '')}</td><td data-l="לקוח">${esc(botCust(r))}${r.orderId && S.orders[r.orderId] ? `<div class="small mute">הזמנה ${S.orders[r.orderId].no}</div>` : ''}</td><td data-l="בירה">${esc(prodName(S.products[r.productId]))}${r.note ? `<div class="small mute">${esc(r.note)}</div>` : ''}</td><td class="n" data-l="כמות">${int(r.qty)}</td><td data-l="מצב">${bstPill(r)}${r.inv ? ` <span class="t small">${esc(r.inv.number)}</span>${r.inv.pdf ? ` <a class="small" href="${esc(r.inv.pdf)}" target="_blank" rel="noopener">PDF</a>` : ''}` : ''}${r.skip && r.skip.why ? `<div class="small mute">${esc(r.skip.why)}</div>` : ''}</td><td data-l="">${r.st === 'skip' && fin ? `<button class="linkbtn" data-act="botunskip" data-id="${esc(id)}">להחזיר לחשבונית</button> ` : ''}${['new', 'stock', 'skip'].includes(r.st) ? `<button class="linkbtn" data-act="botdel" data-id="${esc(id)}">מחיקה</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">עוד אין ביקבוקים. המבשל מזין אותם מהטלפון שלו, או "הזנת ביקבוק" כאן.</div>'}</div>
  <p class="small mute">כל ביקבוק נכנס למלאי של הבירה. ביקבוק ללקוח מחכה לחשבונית, וכל הביקבוקים של אותו לקוח נכנסים לחשבונית אחת. מחיקה מוציאה גם מהמלאי. כדי שהמבשל יזין מהטלפון שלו, מוסיפים לו בהגדרות משתמש בתפקיד "מבשל".</p></div>`
}
function draftCard(d) {
  const vr = (BT.vatRate || 18) / 100, adv = Math.min(d.adv.avail, d.sub), ex = d.sub - adv
  return `<div class="card"><div class="hd" style="margin-bottom:6px"><h2>${esc(d.name)}</h2><span class="sp"></span><span class="pill">${d.bill === 'liter' ? 'לפי ליטר' : 'לפי יחידה'}</span></div>
   ${d.warn.map(w => `<p class="small" style="margin:0 0 6px;color:var(--warn)">${esc(w)}</p>`).join('')}
   <table class="t2"><tbody>${d.lines.map(l => `<tr><td>${esc(l.desc)}</td><td class="n"><span class="t">${nf0.format(l.qty)} × ${nf4.format(l.price)}</span></td><td class="n">${money2(l.qty * l.price)}</td></tr>`).join('')}
   ${adv > 0 ? `<tr><td>קיזוז מקדמה, חשבונית ${esc(d.adv.docs.map(a => a.number).join(', '))}</td><td></td><td class="n neg">${money2(-adv)}</td></tr>` : ''}</tbody>
   <tfoot><tr><td>בלי מע״מ</td><td></td><td class="n">${money2(ex)}</td></tr><tr><td>כולל מע״מ</td><td></td><td class="n">${money2(ex * (1 + vr))}</td></tr></tfoot></table>
   <div class="hd" style="margin:12px 0 0"><button class="btn y" data-act="botinv" data-id="${esc(d.customerId)}">לבדיקה והפקה</button><span class="sp"></span><button class="btn sm" data-act="botskip" data-id="${esc(d.customerId)}">לא צריך חשבונית</button></div></div>`
}
let BL = null // the invoice lines Ben is checking
const eom = () => { const [y, m] = S.today.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }
function botInvModal(cid) {
  const d = BT && BT.drafts.find(x => x.customerId === cid); if (!d) return
  BL = d.lines.map(l => ({ desc: l.desc, qty: l.qty, price: l.price }))
  const beers = [...new Set(d.recs.map(id => S.bottling[id] && S.products[S.bottling[id].productId] && S.products[S.bottling[id].productId].beer).filter(Boolean))]
  openM(() => {
    const vr = (BT.vatRate || 18) / 100, sub = r2(sum(BL, l => l.qty * l.price))
    const box = document.querySelector('#mbody form[data-form=botinv] [name=adv]'), useAdv = box ? box.checked : d.adv.avail > 0
    const adv = useAdv ? Math.min(d.adv.avail, sub) : 0, ex = sub - adv
    return `<h2>חשבונית מס · ${esc(d.name)}</h2><p class="mute" style="margin-top:4px">${d.recs.length === 1 ? 'ביקבוק אחד' : d.recs.length + ' ביקבוקים'}: ${esc(d.recs.map(id => { const r = S.bottling[id]; return r ? dHe(r.at) + ' · ' + nf0.format(r.qty) + ' ' + botBeer(r) : '' }).join(' | '))}</p>
    <form class="stack-f" data-form="botinv" data-id="${esc(cid)}">
    <div><div data-nokeep>${BL.map((l, i) => `<div class="bline"><label>תיאור השורה<input name="bd" data-i="${i}" value="${esc(l.desc)}" maxlength="200"></label><div class="bnums"><label>כמות<input name="bq" data-i="${i}" type="number" min="0" step="any" inputmode="decimal" value="${esc(l.qty)}"></label><label>מחיר ליחידה<input name="br" data-i="${i}" type="number" step="any" inputmode="decimal" value="${esc(l.price)}"></label><div class="btot">סה״כ<b>${money2(l.qty * l.price)}</b></div></div><div style="margin-top:-6px"><button type="button" class="linkbtn small" data-act="bldel" data-id="${i}" style="min-height:32px">הסרת השורה</button></div></div>`).join('')}</div>
     <button type="button" class="linkbtn" data-act="bladd">+ שורה</button></div>
    <div class="card sand list" style="padding:6px 14px"><div class="li"><span class="grow">סכום השורות</span><b>${money2(sub)}</b></div>
     ${d.adv.avail > 0 ? `<div class="li"><label class="chk grow" style="margin:0"><input type="checkbox" name="adv"${useAdv ? ' checked' : ''}> קיזוז מקדמה שעוד לא קוזזה: ${esc(d.adv.docs.map(a => 'חשבונית ' + a.number + ', ' + nf2.format(a.left) + ' ₪').join(' · '))}</label><b class="neg">${adv ? money2(-adv) : ''}</b></div>` : ''}
     <div class="li"><span class="grow">בלי מע״מ</span><b>${money2(ex)}</b></div><div class="li"><span class="grow">מע״מ ${Math.round(vr * 100)}%</span><b>${money2(ex * vr)}</b></div><div class="li"><span class="grow"><b>לתשלום</b></span><b style="font-size:20px">${money2(ex * (1 + vr))}</b></div></div>
    ${d.warn.map(w => `<p class="small" style="margin:0;color:var(--warn)">${esc(w)}</p>`).join('')}
    <div class="f2"><label>תאריך החשבונית<input type="date" name="date" value="${S.today}" max="${S.today}" required></label><label>לתשלום עד<input type="date" name="due" value="${eom()}"></label><label>תיאור<input name="description" maxlength="200" value="${esc('ביקבוק ' + beers.join(', '))}"></label></div>
    ${d.email ? `<label class="chk small"><input type="checkbox" name="send"> לשלוח את החשבונית ללקוח במייל: <span dir="ltr">${esc(d.email)}</span></label>` : '<p class="small mute" style="margin:0">ללקוח אין מייל באפליקציה, אז החשבונית לא תישלח אליו מכאן. אפשר לשלוח אותה ממורנינג.</p>'}
    <div><button class="btn y">הפקת חשבונית המס במורנינג</button></div>
    <p class="small mute" style="margin:0">המחירים בלי מע״מ. אחרי ההפקה אי אפשר למחוק את החשבונית, רק לבטל אותה בחשבונית זיכוי, אז כדאי לעבור על הפרטים. הכפתור מבקש אישור בלחיצה שנייה.</p></form>`
  })
}
function readBL() { const b = $('#mbody'); b.querySelectorAll('[name=bd]').forEach(el => { BL[+el.dataset.i].desc = el.value }); b.querySelectorAll('[name=bq]').forEach(el => { BL[+el.dataset.i].qty = +el.value || 0 }); b.querySelectorAll('[name=br]').forEach(el => { BL[+el.dataset.i].price = +el.value || 0 }) }
function invDoneModal(j, name) {
  openM(() => `<h2>חשבונית מס ${esc(j.number || '')} הופקה</h2><p>${esc(name)} · ${money2(j.total)} כולל מע״מ.</p>${j.pdf ? `<p><a class="btn y" href="${esc(j.pdf)}" target="_blank" rel="noopener">פתיחת החשבונית</a></p>` : ''}<p class="small mute" style="margin:0">היא נשמרה במורנינג, והמספר שלה נרשם בביקבוקים ובהזמנה של הלקוח.</p>`)
}

/* ---------- forms in a modal ---------- */
const M = []; let lastTop = null
const snap = root => { const k = {}; root.querySelectorAll('input,select,textarea').forEach(el => { if (el.name && !el.closest('[data-nokeep]') && el.type !== 'password') k[el.name] = el.type === 'checkbox' ? el.checked : el.value }); return k }
const rest = (root, k) => root.querySelectorAll('input,select,textarea').forEach(el => { if (el.name in k && !el.closest('[data-nokeep]')) { if (el.type === 'checkbox') el.checked = k[el.name]; else el.value = k[el.name] } })
function openM(fn) { if (M.length) M[M.length - 1].snap = snap($('#mbody')); M.push({ fn }); paintM() }
function paintM() {
  const m = $('#modal'), b = $('#mbody')
  if (!M.length) { m.hidden = true; b.innerHTML = ''; lastTop = null; return }
  const top = M[M.length - 1], keep = top === lastTop ? snap(b) : top.snap
  b.innerHTML = top.fn(); if (keep) rest(b, keep); top.snap = null; lastTop = top
  if (m.hidden) { m.hidden = false; const f = b.querySelector('input,select,textarea'); if (f && matchMedia('(min-width:700px)').matches) f.focus({ preventScroll: true }) }
}
const closeM = () => { M.pop(); paintM() }, closeAll = () => { M.length = 0; paintM() }
const sel = (name, opts, v) => `<select name="${name}">${opts.map(o => { const [val, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}"${String(val) === String(v ?? '') ? ' selected' : ''}>${esc(l)}</option>` }).join('')}</select>`

let OL = null // order lines being edited
function orderModal(id) {
  const o = id ? S.orders[id] : null
  OL = (o ? o.lines : [{ productId: '', qty: 1, price: 0 }]).map(l => ({ ...l }))
  const stock = Object.fromEntries(stockRows().map(r => [r.id, r]))
  openM(() => {
    const cs = Object.entries(S.customers).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name), 'he')), ps = Object.entries(S.products).filter(([, p]) => p.active !== false)
    const curSel = document.querySelector('#mbody form[data-form=order] [name=customerId]'), cid = curSel && !SEL.newCust ? curSel.value : (o ? o.customerId : (SEL.newCust || '')), c = S.customers[cid]
    const invs = F && c ? (F.income || []).filter(d => [300, 305, 320].includes(+d.type) && (c.morningId ? d.clientId === c.morningId : d.client === c.name)).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 15) : []
    const tot = sum(OL, l => l.qty * l.price), vr = +(S.settings.vatRate || 18) / 100, ca = custArea(c), nd = c ? nextDelivery(ca, addDays(S.today, 1)) : ''
    return `<h2>${o ? 'הזמנה ' + o.no : 'הזמנה חדשה'}</h2><form class="stack-f" data-form="order" data-id="${esc(id || '')}" style="margin-top:14px">
    <div class="f2"><label>לקוח${cs.length ? sel('customerId', [['', 'בחירה…'], ...cs.map(([k, x]) => [k, x.name])], cid) : '<div class="small">עוד אין לקוחות. <button type="button" class="linkbtn" data-act="cust">הוספת לקוח</button></div>'}</label><label>תאריך הזמנה<input type="date" name="date" value="${esc(o ? o.date : S.today)}"></label><label>תאריך אספקה<input type="date" name="due" value="${esc(o ? o.due : (SEL.newDue || nd))}"></label><label>הגיעה דרך${sel('source', ['טלפון', 'וואטסאפ', 'מייל', 'פגישה', 'אחר'], o ? o.source : 'וואטסאפ')}</label></div>
    ${c ? `<p class="small mute" style="margin:-4px 0 0">${ca ? (nd ? `יום המשלוח הקרוב של ${esc(areaName(ca))}: <b>${esc(dayLbl(nd))}</b> <button type="button" class="linkbtn" data-act="setdue" data-id="${nd}" style="min-height:0">קביעה</button>` : `לאזור ${esc(areaName(ca))} עוד לא נקבעו ימי משלוח.`) : `ללקוח אין אזור משלוח, ולכן אין יום משלוח קבוע. <button type="button" class="linkbtn" data-act="cust" data-id="${esc(cid)}" style="min-height:0">שיוך לאזור</button>`}</p>` : ''}
    <div class="scroll"><table class="t2 lines"><thead><tr><th>מוצר</th><th class="n">כמות</th><th class="n">מחיר ליחידה</th><th class="n">סה״כ</th><th></th></tr></thead><tbody data-nokeep>${OL.map((l, i) => { const st = l.productId && stock[l.productId]; return `<tr><td><select name="lp" data-i="${i}"><option value="">בחירה או טקסט חופשי…</option>${ps.map(([k, p]) => `<option value="${esc(k)}"${k === l.productId ? ' selected' : ''}>${esc(prodName(p))}</option>`).join('')}<option value="_new"${l.productId === '_new' ? ' selected' : ''}>בירה אחרת, הקלדה ידנית…</option></select>${l.productId === '_new' ? `<div class="f2" style="gap:4px;margin-top:4px"><input name="lb" data-i="${i}" value="${esc(l.beer || '')}" maxlength="80" autocomplete="off" placeholder="שם הבירה" aria-label="שם הבירה"><select name="lk" data-i="${i}" aria-label="במה היא">${[['', 'במה היא…'], ...PACKS.map(x => [x, x])].map(([v, t]) => `<option value="${esc(v)}"${v === (l.pack || '') ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></div><div class="small mute">נוספת לרשימת הבירות, עם המחיר שבשורה</div>` : l.productId ? (st ? `<div class="small ${st.free - (o && OPEN.includes(o.status) ? 0 : l.qty) < 0 ? 'neg' : 'mute'}">פנוי במלאי: ${nf0.format(st.free + (o && OPEN.includes(o.status) && o.lines.find(x => x.productId === l.productId) ? +(o.lines.find(x => x.productId === l.productId).qty) : 0))}</div>` : '') : `<input name="ld" data-i="${i}" value="${esc(l.desc || '')}" placeholder="תיאור, למשל אירוע או ייצור ללקוח" style="margin-top:4px">`}</td><td><input name="lq" data-i="${i}" type="number" min="0" step="1" value="${esc(l.qty)}" style="width:80px"></td><td><input name="lr" data-i="${i}" type="number" min="0" step="0.01" value="${esc(l.price)}" style="width:100px"></td><td class="n">${money(l.qty * l.price)}</td><td><button type="button" class="linkbtn" data-act="ldel" data-id="${i}" aria-label="הסרת שורה">×</button></td></tr>` }).join('')}</tbody><tfoot><tr><td><button type="button" class="linkbtn" data-act="ladd">+ שורה</button></td><td></td><td class="n">בלי מע״מ</td><td class="n">${money(tot)}</td><td></td></tr><tr><td></td><td></td><td class="n">כולל מע״מ</td><td class="n">${money(tot * (1 + vr))}</td><td></td></tr></tfoot></table></div>
    <div class="f2"><label>מצב${sel('status', Object.entries(ST).map(([k, v]) => [k, v[0]]), o ? o.status : 'received')}</label><label>חביות שיצאו<input type="number" name="kegsOut" min="0" value="${esc(o ? o.kegsOut || '' : '')}"></label><label>חביות ריקות שחזרו<input type="number" name="kegsBack" min="0" value="${esc(o ? o.kegsBack || '' : '')}"></label><label>מספר חשבונית במורנינג<input name="invoiceNo" list="invs" dir="ltr" value="${esc(o ? o.invoiceNo : '')}"></label></div>
    <datalist id="invs">${invs.map(d => `<option value="${esc(d.number)}">${esc(d.typeName + ' · ' + dHe(d.date) + ' · ' + nf0.format(d.exVat) + ' ₪')}</option>`).join('')}</datalist>
    ${o && o.invoiceNo ? `<p class="small" style="margin:0">חשבונית: ${invStatus(o.invoiceNo)}</p>` : ''}
    <label>הערות<textarea name="notes" maxlength="1000">${esc(o ? o.notes : '')}</textarea></label>
    <div class="hd"><button class="btn y">שמירה</button>${o && o.due && OPEN.includes(o.status) ? `<button type="button" class="btn" data-act="confirm" data-id="${esc(id)}">אישור ללקוח</button>` : ''}${o ? `<span class="sp"></span><button type="button" class="btn danger" data-act="orderdel" data-id="${esc(id)}">מחיקה</button>` : ''}</div>
    <p class="small mute" style="margin:0">"שוריינה" ו"מוכנה" שומרות את הכמות מהמלאי. "נמסרה" מורידה אותה מהמלאי. את החשבונית מפיקים במורנינג ורושמים כאן את המספר שלה.</p></form>`
  })
}
function readLines() { const b = $('#mbody'); b.querySelectorAll('[name=lp]').forEach(el => { OL[+el.dataset.i].productId = el.value }); b.querySelectorAll('[name=ld]').forEach(el => { OL[+el.dataset.i].desc = el.value }); b.querySelectorAll('[name=lb]').forEach(el => { OL[+el.dataset.i].beer = el.value }); b.querySelectorAll('[name=lk]').forEach(el => { OL[+el.dataset.i].pack = el.value }); b.querySelectorAll('[name=lq]').forEach(el => { OL[+el.dataset.i].qty = +el.value || 0 }); b.querySelectorAll('[name=lr]').forEach(el => { OL[+el.dataset.i].price = +el.value || 0 }) }

function custModal(id) {
  openM(() => {
    const c = id ? S.customers[id] : null, k = kegsAt()[id] || 0
    const hist = id ? Object.entries(S.orders).filter(([, o]) => o.customerId === id).sort((a, b) => (a[1].date < b[1].date ? 1 : -1)) : []
    const docs = F && c ? (F.income || []).filter(d => [300, 305].includes(+d.type) && +d.status === 0 && +d.opened > 0 && (c.morningId ? d.clientId === c.morningId : d.client === c.name)) : []
    return `<h2>${c ? esc(c.name) : 'לקוח חדש'}</h2><form class="stack-f" data-form="cust" data-id="${esc(id || '')}" style="margin-top:14px">
    <div class="f2"><label>שם<input name="name" value="${esc(c ? c.name : '')}" required maxlength="120"></label><label>סוג${sel('type', ['שיטה', 'פרייבט לייבל', 'מזג', 'אחר'], c ? c.type : 'שיטה')}</label><label>איש קשר<input name="contact" value="${esc(c ? c.contact : '')}"></label><label>טלפון<input name="phone" type="tel" dir="ltr" value="${esc(c ? c.phone : '')}"></label></div>
    <div class="f2"><label>כתובת<input name="address" value="${esc(c ? c.address : '')}"></label><label>אזור משלוח${areaList().length ? sel('areaId', [['', 'בלי אזור'], ...areaList().map(([k, a]) => [k, a.name + ' · ' + areaDays(a)])], c ? custArea(c) : '') : `<div class="small" style="margin-top:8px">עוד אין אזורים. <button type="button" class="linkbtn" data-act="areas" style="min-height:0">הגדרת אזורים</button></div>`}${c && !custArea(c) && c.area ? `<span class="small">היה כתוב: ${esc(c.area)}</span>` : ''}</label><label>שעות קבלת סחורה<input name="days" value="${esc(c ? c.days : '')}" placeholder="למשל עד 12:00"></label><label>תנאי תשלום${sel('terms', ['', 'מזומן', 'שוטף', 'שוטף+30', 'שוטף+60', 'מקדמה'], c ? c.terms : '')}</label></div>
    <div class="f2"><label>מייל<input name="email" type="email" dir="ltr" value="${esc(c ? c.email : '')}"></label><label>איך כתוב ביומן<input name="calNames" value="${esc(c ? c.calNames || '' : '')}" placeholder="למשל מצוקי, דרגות"></label></div>
    ${ME().finance ? `<div class="f2"><label>חיוב על ביקבוק${sel('bill', [['unit', 'לפי יחידה: המחיר בהזמנה או במוצר'], ['liter', 'לפי ליטר']], c ? c.bill || 'unit' : 'unit')}</label><label>מחיר לליטר, בלי מע״מ (₪)<input name="ppl" type="number" min="0" step="0.01" value="${esc(c && c.ppl ? c.ppl : '')}" placeholder="למשל 20.5"></label></div><p class="small mute" style="margin:-6px 0 0">כך מחושבת החשבונית שמחכה אחרי ביקבוק. לפי ליטר: מספר הבקבוקים × המחיר לליטר × גודל הבקבוק. מקדמה ששולמה במורנינג מקוזזת לבד.</p>` : ''}
    <label>הערות<textarea name="notes">${esc(c ? c.notes : '')}</textarea></label>
    <div class="hd"><button class="btn y">שמירה</button>${c && c.morningId ? '<span class="small mute">מחובר ללקוח במורנינג</span>' : ''}</div></form>
    ${c ? `<div class="sec"><div class="kpis two">${kpi('חביות אצלו', nf0.format(k))}${kpi('חוב פתוח', F ? money(custDebt(c)) : '…', 'כולל מע״מ, ממורנינג')}</div>
    ${docs.length ? `<h2 style="margin-bottom:8px">חשבוניות פתוחות</h2><div class="list">${docs.map(d => `<div class="li"><span class="grow">${esc(d.typeName)} ${esc(d.number)} · ${dHe(d.date)}</span>${money(d.opened)}</div>`).join('')}</div>` : ''}
    ${CAL ? (() => { const ev = calEvents().filter(e => e.cid === id && e.end >= S.today).slice(0, 8); return ev.length ? `<h2 style="margin:14px 0 8px">ביומן</h2><div class="stack-f" style="gap:4px">${ev.map(e => `<div class="hd" style="margin:0;gap:8px"><span class="small t" style="min-width:64px">${esc(dayLbl(e.date))}</span>${evChip(e)}</div>`).join('')}</div>` : '' })() : ''}
    <h2 style="margin:14px 0 8px">הזמנות</h2>${hist.length ? `<div class="list">${hist.map(([oid, o]) => `<div class="li click" data-act="order" data-id="${esc(oid)}"><span class="grow">${o.no} · ${dHe(o.date)} · ${money(orderTotal(o))}</span>${stPill(o.status)}</div>`).join('')}</div>` : '<p class="mute">עוד אין הזמנות.</p>'}
    <div style="margin-top:12px"><button class="btn" data-act="ordfor" data-id="${esc(id)}">הזמנה חדשה ללקוח הזה</button></div></div>` : ''}`
  })
}
function supModal(id) {
  openM(() => {
    const s = id ? S.suppliers[id] : null
    const ex = F && s ? (F.expenses || []).filter(e => s.morningId ? e.supplierId === s.morningId : (e.supplier || '').includes(s.name)).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 12) : []
    return `<h2>${s ? esc(s.name) : 'ספק חדש'}</h2><form class="stack-f" data-form="sup" data-id="${esc(id || '')}" style="margin-top:14px">
    <div class="f2"><label>שם<input name="name" value="${esc(s ? s.name : '')}" required></label><label>תחום<input name="kind" value="${esc(s ? s.kind : '')}" placeholder="למשל חומרי גלם לבירה"></label><label>איש קשר<input name="contact" value="${esc(s ? s.contact : '')}"></label><label>טלפון<input name="phone" type="tel" dir="ltr" value="${esc(s ? s.phone : '')}"></label></div>
    <div class="f2"><label>תנאי תשלום<input name="terms" value="${esc(s ? s.terms : '')}" placeholder="למשל שוטף+60"></label><label>אמצעי תשלום<input name="method" value="${esc(s ? s.method : '')}"></label><label>מייל<input name="email" type="email" dir="ltr" value="${esc(s ? s.email : '')}"></label></div>
    <label>הערות<textarea name="notes">${esc(s ? s.notes : '')}</textarea></label><div><button class="btn y">שמירה</button></div></form>
    ${ex.length ? `<div class="sec"><h2 style="margin-bottom:8px">חשבוניות אחרונות ממורנינג</h2><div class="list">${ex.map(e => `<div class="li"><span class="grow">${dHe(e.date)} · ${esc(e.category)}</span>${money(e.exVat)}</div>`).join('')}</div></div>` : ''}`
  })
}
// Package types for a product. One that was saved earlier and is not on the list stays, so editing never changes it.
const PACKS = ['חבית 20 ל׳', 'חבית 30 ל׳', 'בקבוק 330 מ״ל', 'בקבוק 500 מ״ל', 'פחית 330 מ״ל', 'פחית 440 מ״ל', 'פחית 500 מ״ל', 'ארגז 24 בקבוקים', 'אחר']
const packOpts = cur => (cur && !PACKS.includes(cur) ? [cur, ...PACKS] : PACKS)
function prodModal(id) {
  openM(() => {
    const p = id ? S.products[id] : null
    return `<h2>${p ? esc(prodName(p)) : 'מוצר חדש'}</h2><form class="stack-f" data-form="prod" data-id="${esc(id || '')}" style="margin-top:14px">
    <div class="f2"><label>בירה<input name="beer" value="${esc(p ? p.beer : '')}" required></label><label>סגנון<input name="style" value="${esc(p ? p.style : '')}"></label><label>אריזה${sel('pack', packOpts(p && p.pack), p ? p.pack : 'חבית 20 ל׳')}</label><label>קו${sel('line', ['שיטה', 'פרייבט לייבל'], p ? p.line : 'שיטה')}</label></div>
    <div class="f2"><label>ליטרים ביחידה<input name="liters" type="number" step="0.01" value="${esc(p ? p.liters : 20)}"></label><label>מחיר ליחידה, בלי מע״מ<input name="price" type="number" step="0.01" value="${esc(p ? p.price : '')}"></label><label>רצפת מלאי (יחידות)<input name="floor" type="number" min="0" value="${esc(p ? p.floor || '' : '')}"></label><label>פעיל${sel('active', [['1', 'כן'], ['0', 'לא']], p && p.active === false ? '0' : '1')}</label></div>
    <div><button class="btn y">שמירה</button></div></form>`
  })
}
function moveModal(kind) {
  openM(() => `<h2>${kind === 'packaging' ? 'אריזה: מה מולא היום' : 'תיקון מלאי'}</h2><form class="stack-f" data-form="move" data-kind="${kind}" style="margin-top:14px"><div class="f2"><label>מוצר${sel('productId', Object.entries(S.products).filter(([, p]) => p.active !== false).map(([k, p]) => [k, prodName(p)]))}</label><label>${kind === 'packaging' ? 'כמה יחידות מולאו' : 'שינוי בכמות (אפשר במינוס)'}<input name="qty" type="number" step="1" required></label><label>תאריך<input name="at" type="date" value="${S.today}"></label></div><label>הערה<input name="note" maxlength="120" placeholder="${kind === 'packaging' ? 'למשל מספר אצווה' : 'למשל ספירת מלאי'}"></label><div><button class="btn y">שמירה</button></div></form>`)
}
function userModal(id) {
  openM(() => {
    const u = id ? S.users.find(x => x.id === id) : null
    return `<h2>${u ? esc(u.name) : 'משתמש חדש'}</h2><form class="stack-f" data-form="user" data-id="${esc(id || '')}" style="margin-top:14px"><div class="f2"><label>שם<input name="name" value="${esc(u ? u.name : '')}" required></label><label>טלפון<input name="phone" type="tel" dir="ltr" value="${esc(u ? u.phone : '')}" required></label><label>${u ? 'סיסמה חדשה (רק אם מחליפים)' : 'סיסמה ראשונה'}<input name="password" type="password" dir="ltr" autocomplete="new-password" ${u ? '' : 'required'} minlength="6"></label></div>
    ${u && u.role === 'owner' ? '' : `<label>תפקיד${sel('role', [['partner', 'שותף: הזמנות, לקוחות, מלאי ועוד'], ['brewer', 'מבשל: רק הזנת ביקבוק מהטלפון']], u ? u.role : 'partner')}</label><label class="chk"><input type="checkbox" name="finance" ${!u || u.finance ? 'checked' : ''}> רואה גם את הכספים (לא חל על מבשל)</label><label class="chk"><input type="checkbox" name="active" ${!u || u.active ? 'checked' : ''}> יכול להיכנס</label>`}
    <div><button class="btn y">שמירה</button></div><p class="small mute" style="margin:0">שולחים לו את הקישור לאפליקציה (<span dir="ltr">${esc(location.origin)}/manage/</span>) ואת הסיסמה הראשונה. הוא נכנס עם הטלפון שלו. מבשל רואה רק את מסך הביקבוק, בלי מחירים ובלי כספים.</p></form>`
  })
}
function litModal(id) {
  const t = FIN.tax.find(x => x.id === id)
  openM(() => `<h2>ליטרים בחשבונית ${esc(t ? t.number : '')}</h2><p class="mute">${esc(t ? t.client + ' · ' + dHe(t.date) : '')}</p><form class="stack-f" data-form="lit" data-id="${esc(id)}"><div class="f2"><label>סה״כ ליטרים בחשבונית<input name="liters" type="number" min="0" step="0.01" value="${t && !t.open ? Math.abs(t.liters) : ''}" required></label><label>הערה<input name="note" maxlength="80"></label></div><div><button class="btn y">שמירה</button></div></form>`)
}
function rateModal() {
  openM(() => `<h2>תעריף מס קנייה לליטר</h2><p class="mute">התעריף מתעדכן מדי פעם, בדרך כלל בתחילת שנה. חשבוניות מחודשים קודמים נשארות בתעריף הישן.</p><form class="stack-f" data-form="rate"><div class="f2"><label>תעריף לליטר (₪)<input name="rate" type="number" min="0.01" step="0.01" required></label><label>בתוקף מחודש<input name="from" type="month" value="${S.today.slice(0, 7)}" required></label></div><div><button class="btn y">שמירה</button></div></form>`)
}

/* ---------- events ---------- */
const A = {
  close: () => closeM(), reload: () => load(), logout: () => logout(),
  order: (id) => orderModal(id), ordfor: (id) => { closeAll(); SEL.newCust = id; orderModal(null); SEL.newCust = ''; const cs = document.querySelector('#mbody [name=customerId]'); if (cs) cs.value = id },
  cust: (id) => custModal(id), sup: (id) => supModal(id), prod: (id) => prodModal(id), move: (k) => moveModal(k), user: (id) => userModal(id),
  of: (k) => { SEL.of = k; draw() }, msel: (m) => { SEL.m = m; SEL.mp = 'm:' + m; draw() },
  finreload: () => loadFin(true), lit: (id) => litModal(id), rate: () => rateModal(),
  litclear: async (id, b) => { await call('liters', { id, clear: true }, 'התיקון בוטל', b); await loadFin(false) },
  mandel: async (id, b) => { await call('manualdel', { id }, 'נמחק', b); F = null; await loadFin(false) },
  movedel: async (id, b) => { if (!armed(b)) return; await call('stockdel', { id }, 'התנועה נמחקה', b) },
  orderdel: async (id, b) => { if (!armed(b)) return; const j = await call('orderdel', { id }, 'ההזמנה נמחקה', b); if (j) closeAll() },
  sync: async (id, b) => { const j = await call('sync', {}, '', b); if (j) toast(`עודכן ממורנינג: ${j.customers} לקוחות (${j.newCustomers} חדשים), ${j.suppliers} ספקים (${j.newSuppliers} חדשים)`) },
  ladd: () => { readLines(); OL.push({ productId: '', qty: 1, price: 0 }); paintM() },
  go: (v) => { location.hash = v },
  calev: (id) => calEvModal(id), calreload: () => loadCal(true),
  cwk: (n) => { SEL.cw = +n === 0 ? 0 : (+SEL.cw || 0) + +n; draw() },
  ckt: (k) => { SEL.ckh = { ...(SEL.ckh || {}), [k]: !(SEL.ckh || {})[k] }; draw() },
  calorder: (cid, b) => { closeAll(); SEL.newCust = cid; SEL.newDue = b.dataset.d; orderModal(null); SEL.newCust = ''; SEL.newDue = ''; const cs = document.querySelector('#mbody [name=customerId]'); if (cs) cs.value = cid },
  webr: (n) => { WEBDAYS = +n; loadSite() }, webload: () => loadSite(),
  weboff: async (x, b) => { if (!armed(b)) return; if (await call('site', { clear: true }, 'נתוני האתר נותקו', b)) { WEB = null; loadSite() } },
  caloff: async (x, b) => { if (!armed(b)) return; const j = await call('calendar', { clear: true }, 'היומן נותק', b); if (j) CAL = null },
  run: (k) => runModal(k), areas: () => areasModal(), confirm: (id) => confirmModal(id),
  deliv: (c, b) => delivModal(b.dataset.k, c), kegret: (c, b) => kegModal(c, b.dataset.k || ''),
  setdue: (d) => { const el = document.querySelector('#mbody form[data-form=order] [name=due]'); if (el) el.value = d },
  setrun: async (id, b) => { const o = S.orders[id]; if (!o) return; await call('order', { id, customerId: o.customerId, date: o.date, due: b.dataset.d, source: o.source, status: o.status, lines: o.lines, kegsOut: o.kegsOut, kegsBack: o.kegsBack, invoiceNo: o.invoiceNo, notes: o.notes }, 'שובצה ל' + dayLbl(b.dataset.d), b) },
  mv: async (i, b) => { const r = buildRuns().runs.find(x => x.key === b.dataset.k); if (!r) return; const st = r.stops.map(s => s.c), a = +i, z = a + +b.dataset.d; if (z < 0 || z >= st.length) return; [st[a], st[z]] = [st[z], st[a]]; await call('run', { key: r.key, stops: st }, '', b) },
  addpick: async (x, b) => { const c = ($('#pickc') || {}).value; if (!c) return; const rd = (S.runs || {})[b.dataset.k] || {}; await call('run', { key: b.dataset.k, pickups: [...(rd.pickups || []), c] }, 'נוספה עצירת איסוף', b) },
  unpick: async (c, b) => { const rd = (S.runs || {})[b.dataset.k] || {}; await call('run', { key: b.dataset.k, pickups: (rd.pickups || []).filter(x => x !== c) }, 'העצירה הוסרה', b) },
  runcopy: (x, b) => copyText(runText(b.dataset.k), 'הסבב הועתק. אפשר להדביק בוואטסאפ'),
  cfcopy: () => copyText(($('#cftxt') || {}).value || '', 'ההודעה הועתקה'),
  wa: (ph) => { window.open('https://wa.me/' + ph + '?text=' + encodeURIComponent(($('#cftxt') || {}).value || ''), '_blank', 'noopener') },
  aradd: () => { readAreas(); AR.push({ id: '', name: '', days: [], note: '' }); paintM() },
  ardel: (i) => { readAreas(); AR.splice(+i, 1); if (!AR.length) AR.push({ id: '', name: '', days: [], note: '' }); paintM() },
  ldel: (i) => { readLines(); OL.splice(+i, 1); if (!OL.length) OL.push({ productId: '', qty: 1, price: 0 }); paintM() },
  depreload: () => loadDep(true),
  bkreload: () => loadBooks(true), bkcopy: () => copyText(bkTsv(), 'הדוח הועתק. מדביקים באקסל'),
  acctall: (x, b) => acctAll(b),
  acctallold: (x, b) => { if (armed(b)) acctAll(b, 'old') },
  acctresend: (k, b) => acctAll(b, k),
  acctmark: async (k, b) => { if (await call('acctmark', { key: k }, 'סומן כנשלח', b)) loadBooks(false, true) },
  mailfwd: async (id, b) => { if (!armed(b)) return; const j = await call('mailfwd', { id, again: !!(b && b.dataset.again) }, '', b); if (j) { toast(`הועבר למורנינג (${j.files} קבצים). הטיוטה תופיע תוך כמה דקות`); loadBooks(false, true) } },
  mailskipm: (id) => skipModal(id),
  arlist: () => arModal(),
  inclist: () => incModal(),
  incyes: (id, b) => incSet(id, { inc: true }, 'נרשם כהכנסה', b),
  incno: (id, b) => incSet(id, { inc: false }, 'נרשם: לא הכנסה', b),
  debtowe: (id, b) => debtSet(id, { st: 'owe' }, 'נוסף לחוב', b),
  debtpaid: (id, b) => debtSet(id, { st: 'paid' }, 'סומן כשולם', b),
  autopay: async (id, b) => { if (await call('autopay', { id }, 'סומן: הוראת קבע', b)) await reloadFin(false) },
  autoundo: async (id, b) => { if (await call('autopay', { key: id, undo: true }, 'הסימון בוטל', b)) await reloadFin(false) },
  debtundo: (id, b) => debtSet(id, { undo: true }, 'הסימון בוטל', b),
  incundo: (id, b) => incSet(id, { undo: true }, 'ההחלטה בוטלה', b),
  owelist: () => oweModal(),
  acqlist: () => acqModal(),
  loan: () => loanModal(),
  loanoff: async (id, b) => { if (await call('loan', { off: true }, 'הספירה של ההלוואה הופסקה', b)) { closeM(); await loadFin(false) } },
  bankskipm: (id) => bankSkipModal(id),
  rcptm: (id) => receiptModal(id),
  bankunskip: async (id, b) => { if (await call('bankskip', { id, undo: true }, 'הסימון בוטל', b)) loadBooks(false, true) },
  mailunskip: async (id, b) => { if (await call('mailskip', { id, undo: true }, 'הסימון בוטל', b)) loadBooks(false, true) },
  acctitemadd: () => itemModal(),
  acctitemdel: async (id, b) => { if (!armed(b)) return; if (await call('acctitem', { id }, 'נסגר', b)) loadBooks(false, true) },
  gmailoff: async (x, b) => { if (!armed(b)) return; if (await call('gmail', { clear: true }, 'התיבה נותקה', b)) BK = null },
  depdl: (q, b) => dlFile('depositfile?q=' + encodeURIComponent(q), b), depdly: (y, b) => dlFile('depositfile?y=' + encodeURIComponent(y), b),
  depsent: async (q, b) => { if (await call('depsent', { q }, 'סומן: נשלח', b)) loadDep(false, true) },
  depunsent: async (q, b) => { if (!armed(b)) return; if (await call('depsent', { q, undo: true }, 'הסימון בוטל', b)) loadDep(false, true) },
  depsenty: async (y, b) => { if (await call('depsent', { y }, 'סומן: נשלח', b)) loadDep(false, true) },
  depunsenty: async (y, b) => { if (!armed(b)) return; if (await call('depsent', { y, undo: true }, 'הסימון בוטל', b)) loadDep(false, true) },
  depskip: async (k, b) => { const R = depQ(); if (R && await call('depskip', { q: R.q, key: k, skip: b.dataset.s === '1' }, b.dataset.s === '1' ? 'השורה לא תיספר' : 'השורה נספרת שוב', b)) loadDep(false, true) },
  depextradel: async (id, b) => { if (await call('depextradel', { q: b.dataset.q, id }, 'נמחק', b)) loadDep(false, true) },
  // bottling
  botnew: () => { SEL.bc = ''; SEL.bp = ''; SEL.bf = null; openM(() => `<h2>הזנת ביקבוק</h2><div style="margin-top:14px">${bottleForm(true)}</div>`) },
  botpick: (cid, b) => { const f = b.closest('form'); if (!cid) { toast('הלקוח לא זוהה בכותרת ביומן. בוחרים אותו ברשימה'); return } if (!f) return; keepBottle(f); f.customerId.value = cid; SEL.bc = cid; if (SEL.bp !== '_new') SEL.bp = ''; redrawBottle(f) },
  botdel: async (id, b) => { if (!armed(b)) return; if (await call('bottledel', { id }, 'הביקבוק נמחק, וגם ירד מהמלאי', b) && ME().finance) loadBot(false) },
  botreload: () => loadBot(true),
  botinv: (cid) => botInvModal(cid),
  botskip: async (cid, b) => { const d = BT && BT.drafts.find(x => x.customerId === cid); if (!d || !armed(b)) return; if (await call('bottleskip', { ids: d.recs, why: 'סומן בלי חשבונית' }, 'סומן: בלי חשבונית', b)) loadBot(false) },
  botunskip: async (id, b) => { if (await call('bottleskip', { ids: [id], undo: true }, 'חזר לחשבונית', b)) loadBot(false) },
  bladd: () => { readBL(); BL.push({ desc: '', qty: 1, price: 0 }); paintM() },
  bldel: (i) => { readBL(); BL.splice(+i, 1); if (!BL.length) BL.push({ desc: '', qty: 1, price: 0 }); paintM() },
}
// a load already running started before this mark: wait for it, then load again
async function reloadFin() { for (let i = 0; FBUSY && i < 100; i++) await new Promise(r => setTimeout(r, 100)); await loadFin(false) }
async function debtSet(id, o, msg, b) { if (await call('debtdecide', { id, ...o }, msg, b)) await reloadFin() }
async function incSet(id, o, msg, b) { if (await call('incdecide', { id, ...o }, msg, b)) await loadFin(false) }
function armed(b) { if (b.dataset.armed) return true; b.dataset.armed = '1'; const t = b.textContent; b.textContent = 'בטוח? לחצו שוב'; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = t } }, 3500); return false }
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return
  if (el.tagName === 'A' && el.getAttribute('href')) return
  const f = A[el.dataset.act]; if (!f) return
  e.preventDefault(); f(el.dataset.id || null, el)
})
document.addEventListener('change', e => {
  const t = e.target
  if (t.id === 'msel') { SEL.m = t.value; draw(); return }
  if (t.id === 'mpsel') { SEL.mp = t.value; if (t.value.startsWith('m:')) SEL.m = t.value.slice(2); draw(); return }
  if (t.id === 'mpfrom' || t.id === 'mpto') { if (dOk(t.value)) { SEL[t.id === 'mpfrom' ? 'cf' : 'ct'] = t.value; draw() } return }
  if (t.id === 'dqsel') { SEL.dq = t.value; draw(); return }
  if (t.id === 'bpsel') { SEL.bp = t.value; draw(); return }
  if (t.id === 'bkall') { SEL.bkall = t.checked; draw(); return }
  if (t.closest('form[data-form=bottle]')) {
    const f = t.form
    if (t.name === 'customerId') { keepBottle(f); SEL.bc = t.value; if (SEL.bp !== '_new') SEL.bp = ''; redrawBottle(f); return }
    if (t.name === 'productId' || t.name === 'pack') {
      const typed = f.productId.value === '_new', l = f.querySelector('#bqlbl'); SEL.bp = f.productId.value
      f.querySelector('#bqnew').hidden = !typed
      if (l) l.textContent = 'כמה ' + unitW(typed ? { pack: f.pack.value } : S.products[SEL.bp]) + ' בדיוק'
      if (typed && t.name === 'productId') f.beer.focus()
      return
    }
  }
  if (t.closest('form[data-form=botinv]')) { if (['bq', 'br'].includes(t.name)) { readBL(); paintM() } else if (t.name === 'bd') readBL(); else if (t.name === 'adv') paintM(); return }
  if (t.closest('form[data-form=order]')) {
    if (t.name === 'lp') { readLines(); const l = OL[+t.dataset.i], p = S.products[t.value]; if (p && !l.price) l.price = p.price || 0; paintM(); if (t.value === '_new') { const x = document.querySelector(`#mbody [name=lb][data-i="${t.dataset.i}"]`); if (x) x.focus() } }
    else if (t.name === 'lq' || t.name === 'lr') { readLines(); paintM() }
    else if (t.name === 'customerId') { const f = t.form, due = f.querySelector('[name=due]'), nd = nextDelivery(custArea(S.customers[t.value]), addDays(S.today, 1)); if (due && !f.dataset.id && nd) due.value = nd; paintM() }
  }
  if (t.dataset.ca !== undefined || t.dataset.cad !== undefined) {
    const id = t.dataset.ca || t.dataset.cad, row = t.closest('tr'), sel = row.querySelector('[data-ca]'), ad = row.querySelector('[data-cad]')
    if (AR) readAreas()
    call('custarea', { id, areaId: sel ? sel.value : '', address: ad ? ad.value : undefined }, 'נשמר')
  }
})
document.addEventListener('input', e => { if (e.target.id === 'cq') { SEL.cq = e.target.value; const pos = e.target.selectionStart; draw(); const q = $('#cq'); if (q) { q.focus(); try { q.setSelectionRange(pos, pos) } catch (x) {} } } })
const FORMS = {
  login: async (fd, f, b) => { try { const j = await api('login', { phone: fd.get('phone'), password: fd.get('password') }); setTok(j.token); NEED = null; await load() } catch (e) { toast(e.msg || 'הכניסה נכשלה') } },
  setup: async (fd, f, b) => { try { const j = await api('setup', { name: fd.get('name'), phone: fd.get('phone'), password: fd.get('password') }); setTok(j.token); NEED = null; await load(); toast('החשבון נוצר') } catch (e) { toast(e.msg || 'לא נשמר') } },
  order: async (fd, f, b) => { readLines(); const nw = OL.filter(l => l.productId === '_new'); if (nw.some(l => !String(l.beer || '').trim())) { toast('כותבים את שם הבירה'); return } if (nw.some(l => !l.pack)) { toast('בוחרים במה הבירה: חבית, בקבוק או פחית'); return } const isNew = !f.dataset.id, j = await call('order', { id: f.dataset.id || undefined, customerId: fd.get('customerId'), date: fd.get('date'), due: fd.get('due'), source: fd.get('source'), status: fd.get('status'), lines: OL, kegsOut: fd.get('kegsOut'), kegsBack: fd.get('kegsBack'), invoiceNo: fd.get('invoiceNo'), notes: fd.get('notes') }, 'ההזמנה נשמרה', b); if (j) { closeAll(); if (isNew && fd.get('due') && S.orders[j.id]) confirmModal(j.id) } },
  run: async (fd, f, b) => { await call('run', { key: f.dataset.k, driver: fd.get('driver'), note: fd.get('note') }, 'הסבב נשמר', b) },
  deliv: async (fd, f, b) => { const r = buildRuns().runs.find(x => x.key === f.dataset.k), s = r && r.stops.find(x => x.c === f.dataset.c); if (!s) return; const ko = {}; for (const [oid] of s.open) ko[oid] = fd.get('ko_' + oid); const j = await call('deliver', { orderIds: s.open.map(([oid]) => oid), kegsOut: ko, kegsBack: fd.get('back'), date: fd.get('date') }, 'סומן: נמסרה', b); if (j) closeM() },
  keg: async (fd, f, b) => { const j = await call('keg', { customerId: f.dataset.c, back: fd.get('back'), at: fd.get('at'), note: fd.get('note'), runKey: f.dataset.k || '' }, 'האיסוף נרשם', b); if (j) closeM() },
  areas: async (fd, f, b) => { readAreas(); const j = await call('delivery', { areas: AR.filter(a => a.name.trim()), truckKegs: fd.get('truckKegs'), holdDays: fd.get('holdDays'), driver: fd.get('driver') }, 'האזורים נשמרו', b); if (j) { AR = areaList().map(([id, a]) => ({ id, name: a.name, days: (a.days || []).slice(), note: a.note || '' })); if (!AR.length) AR.push({ id: '', name: '', days: [], note: '' }); paintM() } },
  cust: async (fd, f, b) => { const j = await call('customer', { id: f.dataset.id || undefined, ...Object.fromEntries(['name', 'type', 'contact', 'phone', 'address', 'areaId', 'calNames', 'days', 'terms', 'email', 'notes'].map(k => [k, fd.get(k) || ''])), ...(f.querySelector('[name=bill]') ? { bill: fd.get('bill'), ppl: fd.get('ppl') || 0 } : {}) }, 'הלקוח נשמר', b); if (j) { closeM(); if (M.length && !f.dataset.id) { SEL.newCust = j.id; paintM(); SEL.newCust = ''; const cs = document.querySelector('#mbody [name=customerId]'); if (cs) cs.value = j.id } } },
  sup: async (fd, f, b) => { const j = await call('supplier', { id: f.dataset.id || undefined, ...Object.fromEntries(['name', 'kind', 'contact', 'phone', 'terms', 'method', 'email', 'notes'].map(k => [k, fd.get(k)])) }, 'הספק נשמר', b); if (j) closeM() },
  prod: async (fd, f, b) => { const j = await call('product', { id: f.dataset.id || undefined, ...Object.fromEntries(['beer', 'style', 'pack', 'line', 'liters', 'price', 'floor'].map(k => [k, fd.get(k)])), active: fd.get('active') !== '0' }, 'המוצר נשמר', b); if (j) closeM() },
  move: async (fd, f, b) => { const j = await call('stock', { kind: f.dataset.kind, productId: fd.get('productId'), qty: fd.get('qty'), at: fd.get('at'), note: fd.get('note') }, 'המלאי עודכן', b); if (j) closeM() },
  user: async (fd, f, b) => { const j = await call('user', { id: f.dataset.id || undefined, name: fd.get('name'), phone: fd.get('phone'), password: fd.get('password'), role: fd.get('role') || undefined, finance: f.querySelector('[name=finance]') ? fd.get('finance') === 'on' : true, active: f.querySelector('[name=active]') ? fd.get('active') === 'on' : true }, 'המשתמש נשמר', b); if (j) closeM() },
  lit: async (fd, f, b) => { const j = await call('liters', { id: f.dataset.id, liters: fd.get('liters'), note: fd.get('note') }, 'הכמות נשמרה', b); if (j) { closeM(); await loadFin(false) } },
  loan: async (fd, f, b) => { const j = await call('loan', { amount: fd.get('amount'), from: fd.get('from'), n: fd.get('n'), principal: fd.get('principal') }, 'ההלוואה נשמרה', b); if (j) { closeM(); await loadFin(false) } },
  rate: async (fd, f, b) => { const j = await call('rate', { rate: fd.get('rate'), from: fd.get('from') }, 'התעריף נשמר', b); if (j) { closeM(); await loadFin(false) } },
  manual: async (fd, f, b) => { const j = await call('manual', { month: fd.get('month'), item: fd.get('item'), amount: fd.get('amount'), note: fd.get('note') }, 'העלות נוספה', b); if (j) await loadFin(false) },
  morning: async (fd, f, b) => { const j = await call('settings', { morningId: fd.get('morningId'), morningSecret: fd.get('morningSecret') }, 'מורנינג מחובר', b); if (j) { F = null; await loadFin(true) } },
  settings: async (fd, f, b) => { await call('settings', { listPrice: fd.get('listPrice'), kegLiters: fd.get('kegLiters'), vatRate: fd.get('vatRate') }, 'נשמר', b) },
  calendar: async (fd, f, b) => { const j = await call('calendar', { url: fd.get('url') }, '', b); if (j) { f.reset(); CAL = null; toast(`היומן מחובר: ${j.name || 'יומן'}, ${j.upcoming} אירועים בחודשיים הקרובים`); loadCal(true) } },
  depextra: async (fd, f, b) => { const j = await call('depextra', { q: f.dataset.q, mat: fd.get('mat'), big: fd.get('big') === '1', n: fd.get('n'), note: fd.get('note') }, 'נוסף', b); if (j) loadDep(false, true) },
  depcfg: async (fd, f, b) => { const j = await call('depcfg', { ...Object.fromEntries(['start', 'price', 'fee', 'feeUnder', 'dueDay', 'annualDue', 'deposit', 'crate', 'email'].map(k => [k, fd.get(k)])), co: Object.fromEntries(['name', 'hp', 'addr', 'contact', 'mail', 'phone', 'signer'].map(k => [k, fd.get('co_' + k)])) }, 'ההגדרות נשמרו', b); if (j) loadDep(false, true) },
  mailskip: async (fd, f, b) => { const j = await call('mailskip', { id: f.dataset.id, why: fd.get('why'), note: fd.get('note') }, 'סומן', b); if (j) { closeM(); loadBooks(false, true) } },
  receipt: async (fd, f, b) => { const j = await call('receipt', { id: f.dataset.id, date: fd.get('date'), description: fd.get('description'), send: !!fd.get('send') }, '', b); if (j) { closeM(); toast('קבלה ' + (j.number || '') + ' הופקה במורנינג'); loadBooks(false, true) } },
  bankskip: async (fd, f, b) => { const j = await call('bankskip', { id: f.dataset.id, why: fd.get('why'), note: fd.get('note') }, 'סומן', b); if (j) { closeM(); loadBooks(false, true) } },
  acctitem: async (fd, f, b) => { const j = await call('acctitem', { text: fd.get('text'), amount: fd.get('amount') }, 'נרשם', b); if (j) { closeM(); loadBooks(false, true) } },
  site: async (fd, f, b) => { const j = await call('site', { url: String(fd.get('url')).trim() }, 'נתוני האתר מחוברים', b); if (j) { WEB = null; loadSite() } },
  gmail: async (fd, f, b) => { const j = await call('gmail', { user: fd.get('user'), pass: fd.get('pass') }, 'התיבה מחוברת', b); if (j) { f.reset(); BK = null } },
  acctcfg: async (fd, f, b) => { const j = await call('acctcfg', { to: fd.get('to'), morning: fd.get('morning'), autoFrom: fd.get('autoFrom'), autoSend: !!fd.get('autoSend'), autoFwd: !!fd.get('autoFwd') }, 'נשמר', b); if (j) { BK = null; S.acct = { ...S.acct, autoSend: !!fd.get('autoSend'), autoFwd: !!fd.get('autoFwd') } } },
  bottle: async (fd, f, b) => {
    const cid = fd.get('customerId'), typed = fd.get('productId') === '_new', pid = typed ? '' : fd.get('productId'), qty = Math.round(+fd.get('qty'))
    const beer = typed ? String(fd.get('beer') || '').trim() : '', pack = typed ? fd.get('pack') : ''
    if (!cid) { toast('בוחרים למי בוקבק'); return }
    if (typed && !beer) { toast('כותבים את שם הבירה'); f.beer.focus(); return }
    if (typed && !pack) { toast('בוחרים במה הבירה: חבית, בקבוק או פחית'); return }
    if (!(qty > 0)) { toast('כמה בקבוקים בוקבקו?'); return }
    const p = typed ? { beer, pack } : S.products[pid], txt = `${nf0.format(qty)} ${unitW(p)} ${p ? p.beer : ''} · ${cid === '_' ? 'מלאי שיטה' : custName(cid)}`
    keepBottle(f)
    const j = await call('bottle', { customerId: cid === '_' ? '' : cid, productId: pid, beer, pack, qty, at: fd.get('at'), note: fd.get('note') }, isBrewer() ? 'נשמר ונשלח לבן' : 'הביקבוק נשמר', b)
    if (!j) return
    SEL.bdone = txt + (j.orderNo ? ' · הזמנה ' + j.orderNo : ''); SEL.bc = ''; SEL.bp = ''; SEL.bf = null
    if (f.dataset.m) closeM(); draw()
    if (ME().finance) loadBot(false)
  },
  botinv: async (fd, f, b) => {
    readBL(); const d = BT && BT.drafts.find(x => x.customerId === f.dataset.id); if (!d) return
    if (BL.some(l => !String(l.desc).trim() && l.qty)) { toast('לכל שורה צריך תיאור'); return }
    if (!armed(b)) return
    const j = await call('bottleinv', { customerId: d.customerId, recs: d.recs, lines: BL, adv: !!fd.get('adv'), date: fd.get('date'), due: fd.get('due'), description: fd.get('description'), send: !!fd.get('send') }, '', b)
    if (!j) return
    closeAll(); BT = null; invDoneModal(j, d.name); loadBot(false); F = null; if (ME().finance && S.morning.configured) loadFin(false)
  },
  password: async (fd, f, b) => { try { b.setAttribute('aria-busy', 'true'); const j = await api('password', { old: fd.get('old'), password: fd.get('password') }); setTok(j.token); f.reset(); toast('הסיסמה הוחלפה') } catch (e) { toast(e.msg || 'לא הוחלפה') } finally { b.removeAttribute('aria-busy') } },
}
document.addEventListener('submit', e => {
  const f = e.target.closest('form[data-form]'); if (!f) return
  e.preventDefault(); const fn = FORMS[f.dataset.form]; if (fn) fn(new FormData(f), f, f.querySelector('button:not([type=button])'))
})
// the money page's derived numbers wait for data from Morning; refresh them when F changes
const _loadFin = loadFin
function onHash() { const h = location.hash.slice(1); view = TABS.some(([k]) => k === h) ? h : 'home'; draw(); if (S && ME().finance && S.morning.configured && !F && !FBUSY && view !== 'stock' && view !== 'settings') _loadFin(false); if (S && ME().finance && view === 'deposit' && !DEPBUSY) loadDep(false, !!DEP); if (S && ME().finance && view === 'site') loadSite(); if (S && ME().finance && S.morning.configured && view === 'books' && !BKBUSY) loadBooks(false, !!BK); if (S && ME().finance && view === 'bottling' && !BTBUSY) loadBot(false) }
window.addEventListener('hashchange', onHash)
// Morning changes while the app stays open (a receipt, an approved expense): what is on screen is read again when the
// app comes back to the front, and every 5 minutes while it is in front, unless Ben is in the middle of typing.
function freshen() {
  if (!S || !ME().finance || !S.morning.configured || document.visibilityState !== 'visible' || M.length) return
  const a = document.activeElement; if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return
  const old = x => x && Date.now() - (x.loadedAt || 0) > 4 * 60e3
  if (old(F) && !FBUSY) _loadFin(false)
  if (old(BK) && !BKBUSY && view === 'books') loadBooks(false, true)
  if (old(BT) && !BTBUSY && view === 'bottling') loadBot(false)
}
document.addEventListener('visibilitychange', freshen)
setInterval(freshen, 5 * 60e3)
document.addEventListener('keydown', e => { if (e.key === 'Escape' && M.length) closeM() })
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/manage/sw.js', { scope: '/manage/' }).catch(() => {})
view = (location.hash.slice(1) && TABS.some(([k]) => k === location.hash.slice(1))) ? location.hash.slice(1) : 'home'
boot()
