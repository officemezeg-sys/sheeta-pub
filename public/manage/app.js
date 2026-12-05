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
const kpi = (l, v, s, cls) => `<div class="kpi"><span>${l}</span><b class="${cls || ''}">${v}</b>${s ? `<small>${s}</small>` : ''}</div>`

let TOK = ''; try { TOK = localStorage.getItem('sheeta.manage.tok') || '' } catch (e) {}
let S = null, F = null, FERR = '', FBUSY = false, NEED = null, view = 'home', SEL = {}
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
function logout() { setTok(''); S = null; F = null; closeAll(); boot() }
async function boot() {
  if (!TOK) { try { const st = await api('status'); NEED = st.setup ? 'login' : 'setup' } catch (e) { NEED = 'login' } draw(); return }
  NEED = null; await load()
}
async function load() {
  try { S = await api('state') } catch (e) { if (!e.quiet) { $('#app').innerHTML = `<div class="wrap"><div class="card">לא הצלחנו לטעון: ${esc(e.msg || '')}. <button class="btn sm" data-act="reload">שוב</button></div></div>` } return }
  draw(); paintM()
  if (ME().finance && S.morning.configured && !F && !FBUSY && ['home', 'money', 'customers', 'suppliers', 'orders'].includes(view)) loadFin(false)
}
async function loadFin(force) {
  if (FBUSY) return; FBUSY = true; FERR = ''; draw()
  try { F = await api('finance' + (force ? '?force=1' : '')); calcFin(); if (force) toast('הנתונים עודכנו ממורנינג') }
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
function kegsAt() { const k = {}; for (const o of Object.values(S.orders || {})) if (o.status !== 'cancelled') k[o.customerId] = (k[o.customerId] || 0) + (+o.kegsOut || 0) - (+o.kegsBack || 0); return k }
const custName = id => (S.customers[id] && S.customers[id].name) || 'לקוח שנמחק'

/* ---------- money: the same rules as the Claude dashboard ---------- */
let FIN = null
function rateFor(m) { const rs = Object.entries(F.rates || {}).filter(([k, v]) => /^\d{4}-\d{2}$/.test(k) && v > 0).sort((a, b) => (a[0] < b[0] ? 1 : -1)); const r = rs.find(([k]) => k <= m); return r ? +r[1] : 2.76 }
function calcFin() {
  const inc = F.income || [], exp = F.expenses || [], pay = F.payroll || [], man = Object.entries(F.manual || {}).map(([id, r]) => ({ id, ...r }))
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
  // months
  const cur = S.today.slice(0, 7), months = []
  for (let m = '2026-10'; m <= cur; m = nextM(m)) months.push(m)
  const monthly = months.map(month => {
    const ii = inc.filter(d => d.month === month && isInc(d)), pp = paid.filter(r => r.month === month && r.counted), bt = tax.filter(r => r.month === month)
    const income = sum(pp, r => r.exVat), invoiced = sum(ii, d => sg(d) * Math.abs(+d.exVat))
    const kegL = sum(ii, d => sg(d) * (+d.kegLiters || 0)), beer = sum(ii, d => sg(d) * (+d.beerExVat || 0))
    const cm = sum(exp.filter(e => e.month === month && e.category !== 'פקדון'), e => e.exVat), cx = sum(man.filter(r => r.month === month), r => r.amount)
    const tx = sum(bt, r => r.tax), py = sum(pay.filter(r => r.month === month), r => r.total), costs = cm + cx + tx + py
    const ppl = kegL ? r2(beer / kegL) : null, rate = rateFor(month)
    return { month, income: r2(income), invoiced: r2(invoiced), docs: new Set(pp.filter(r => r.invoiceId && r.exVat > 0).map(r => r.invoiceId)).size, costsMorning: r2(cm), costsManual: r2(cx), beerTax: r2(tx), payroll: r2(py), costs: r2(costs), profit: r2(income - costs), liters: r2(sum(bt, r => r.liters)), kegLiters: r2(kegL), ppl, pplNet: ppl != null ? r2(ppl - rate) : null, rate, beerOpen: bt.filter(r => r.open).length }
  })
  // categories
  const cat = {}; const addc = (m, c, a) => { const k = m + '|' + c; cat[k] = (cat[k] || 0) + a }
  for (const e of exp) if (e.category !== 'פקדון') addc(e.month, e.category, +e.exVat || 0)
  for (const r of tax) addc(r.month, 'מס קנייה על בירה (מחושב)', r.tax)
  for (const r of pay) addc(r.month, 'שכר עובדי מבשלה (מהאפליקציה)', +r.total || 0)
  for (const r of man) addc(r.month, (r.item || 'אחר') + ' (ידני)', +r.amount || 0)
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
  FIN = { monthly, cat, tax, paid, ar, vat: Object.values(vat).sort((a, b) => (a.period < b.period ? -1 : 1)), missing, man, months }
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

/* ---------- drawing ---------- */
const TABS = [['home', 'בית'], ['orders', 'הזמנות'], ['customers', 'לקוחות'], ['suppliers', 'ספקים'], ['stock', 'מוצרים ומלאי'], ['money', 'כספים'], ['settings', 'הגדרות']]
function draw() {
  const app = $('#app')
  if (NEED === 'login' || NEED === 'setup') { $('#nav').innerHTML = ''; $('#who').innerHTML = ''; app.innerHTML = `<div class="wrap">${NEED === 'setup' ? vSetup() : vLogin()}</div>`; return }
  if (!S) return
  const tabs = TABS.filter(([k]) => k !== 'money' || ME().finance)
  if (!tabs.some(([k]) => k === view)) view = 'home'
  $('#nav').innerHTML = tabs.map(([k, l]) => `<a href="#${k}"${k === view ? ' aria-current="page"' : ''}>${l}</a>`).join('')
  $('#who').innerHTML = `<span class="who-n">${esc(ME().name || '')}</span><button data-act="logout">יציאה</button>`
  const V = { home: vHome, orders: vOrders, customers: vCustomers, suppliers: vSuppliers, stock: vStock, money: vMoney, settings: vSettings }[view]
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
  let money = ''
  if (ME().finance && FIN) {
    const m = finMonth(), r = FIN.monthly.find(x => x.month === m) || {}, arT = sum(FIN.ar.filter(d => d.billed), d => d.opened), old = FIN.ar.filter(d => d.billed && d.days > 45)
    money = `<div class="kpis">${kpi('הכנסות ב' + mLabel(m), money_(r.income), 'לפי קבלות')}${kpi('הוצאות', money_(r.costs))}${kpi('תוצאה', money_(r.profit), '', r.profit < 0 ? 'neg' : '')}${kpi('ממתין לתשלום', money_(arT), 'על חשבוניות מס')}</div>`
    for (const d of old) al.push(`<div class="alert"><span class="pill bad">גבייה</span><div class="grow">${esc(d.client)}: חשבונית ${esc(d.number)} פתוחה ${d.days} ימים, ${money(d.opened)}</div></div>`)
    if (r.beerOpen) al.push(`<div class="alert"><span class="pill warn">מס קנייה</span><div class="grow">ב־${r.beerOpen} חשבוניות ב${mLabel(m)} חסרה כמות ליטרים. <a href="#money">לכספים</a></div></div>`)
  }
  return `<div class="hd"><h1>שלום${ME().name ? ', ' + esc(String(ME().name).split(' ')[0]) : ''}</h1><span class="sp"></span><button class="btn y" data-act="order">הזמנה חדשה</button></div>${finNote()}${money}
  <div class="g2"><div class="card"><h2 style="margin-bottom:8px">מה דורש תשומת לב</h2>${al.join('') || '<p class="mute" style="margin:0">הכול בסדר. אין הזמנות באיחור ואין מוצר שחסר.</p>'}</div>
  <div class="card"><h2 style="margin-bottom:8px">בקצרה</h2><div class="list">
   <div class="li"><span class="grow">הזמנות פתוחות</span><b>${orders.length}</b></div>
   <div class="li"><span class="grow">יוצאות ב־3 הימים הקרובים</span><b>${soon.length}</b></div>
   <div class="li"><span class="grow">חביות אצל לקוחות</span><b>${nf0.format(kegs)}</b></div>
   <div class="li"><span class="grow">לקוחות</span><b>${Object.keys(S.customers || {}).length}</b></div></div></div></div>`
}
const money_ = v => money(v)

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
  const list = Object.entries(S.customers || {}).filter(([, c]) => !q || String(c.name).includes(q) || String(c.area || '').includes(q)).sort((a, b) => String(a[1].name).localeCompare(String(b[1].name), 'he'))
  const last = id => Object.values(S.orders || {}).filter(o => o.customerId === id).sort((a, b) => (a.date < b.date ? 1 : -1))[0]
  return `<div class="hd"><h1>לקוחות</h1><span class="sp"></span>${S.morning.configured ? '<button class="btn" data-act="sync">סנכרון ממורנינג</button>' : ''}<button class="btn y" data-act="cust">לקוח חדש</button></div>${finNote()}
  <div style="margin-bottom:12px;max-width:360px"><input id="cq" placeholder="חיפוש לפי שם או אזור" value="${esc(q)}"></div>
  <div class="card scroll">${list.length ? `<table class="t2"><thead><tr><th>לקוח</th><th>סוג</th><th>אזור וימים</th><th class="n">חביות אצלו</th><th class="n">חוב פתוח</th><th>הזמנה אחרונה</th></tr></thead><tbody>${list.map(([id, c]) => { const lo = last(id); return `<tr class="click" data-act="cust" data-id="${esc(id)}"><td>${esc(c.name)}${c.morningId ? '' : ' <span class="pill">לא במורנינג</span>'}<div class="small mute">${esc([c.contact, c.phone].filter(Boolean).join(' · '))}</div></td><td>${esc(c.type || '')}</td><td>${esc([c.area, c.days].filter(Boolean).join(' · ')) || '—'}</td><td class="n">${k[id] ? int(k[id]) : '—'}</td><td class="n">${F ? (custDebt(c) ? money(custDebt(c)) : '—') : '…'}</td><td class="t">${lo ? dHe(lo.date) : '—'}</td></tr>` }).join('')}</tbody></table>` : `<div class="empty">${S.morning.configured ? 'עוד אין לקוחות. "סנכרון ממורנינג" מביא את כל הלקוחות שכבר יש לך במורנינג.' : 'עוד אין לקוחות. כשמורנינג יחובר, הלקוחות שלך יגיעו משם בלחיצה.'}</div>`}</div>`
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
  <div class="sec"><h2>תנועות אחרונות</h2><div class="card scroll">${moves.length ? `<table class="t2"><thead><tr><th>תאריך</th><th>מוצר</th><th>סוג</th><th class="n">כמות</th><th></th></tr></thead><tbody>${moves.map(m => `<tr><td class="t">${dHe(m.at)}</td><td>${esc(prodName(S.products[m.productId]))}</td><td>${{ packaging: 'אריזה', adjust: 'תיקון', delivery: 'מסירה' }[m.kind] || ''}${m.orderId && S.orders[m.orderId] ? ' · הזמנה ' + S.orders[m.orderId].no : ''}${m.note ? ' · ' + esc(m.note) : ''}</td><td class="n">${int(m.qty)}</td><td>${m.kind !== 'delivery' ? `<button class="linkbtn" data-act="movedel" data-id="${esc(m.id)}">מחיקה</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="mute" style="margin:0">עוד אין תנועות. מתחילים עם "אריזה" או "תיקון מלאי" כדי להזין את מה שיש היום.</p>'}</div></div>`
}

function vMoney() {
  const note = finNote()
  if (!FIN) return `<div class="hd"><h1>כספים</h1></div>${note || '<div class="note">טוען…</div>'}`
  const m = finMonth(), r = FIN.monthly.find(x => x.month === m) || {}, ms = FIN.monthly
  const mx = Math.max(1, ...ms.map(x => Math.max(x.income, x.costs)))
  const cats = Object.entries(FIN.cat).filter(([k, v]) => k.startsWith(m + '|') && v).map(([k, v]) => [k.slice(8), v]).sort((a, b) => b[1] - a[1]), cmx = Math.max(1, ...cats.map(c => c[1]))
  const tax = FIN.tax.filter(t => t.month === m), pay = (F.payroll || []).filter(p => p.month === m), exp = (F.expenses || []).filter(e => e.month === m).sort((a, b) => (a.date < b.date ? -1 : 1))
  const arT = sum(FIN.ar.filter(d => d.billed), d => d.opened), unb = sum(FIN.ar.filter(d => !d.billed), d => d.opened), miss = FIN.missing(m)
  const curRate = rateFor(S.today.slice(0, 7)), when = new Date(F.at)
  return `<div class="hd"><h1>כספים</h1><span class="sp"></span><select id="msel" style="width:auto">${ms.slice().reverse().map(x => `<option value="${x.month}"${x.month === m ? ' selected' : ''}>${mLabel(x.month)}</option>`).join('')}</select><button class="btn sm" data-act="finreload">רענון ממורנינג</button></div>
  ${note}<p class="small mute" style="margin-top:-6px">הכול בלי מע״מ. הכנסה נרשמת רק כשיש קבלה על חשבונית מס, בחודש הקבלה. עודכן ממורנינג ב־${when.getHours()}:${String(when.getMinutes()).padStart(2, '0')}.</p>
  ${miss.length ? `<div class="warnbox"><b>עוד לא נרשמו לחודש הזה:</b> ${esc(miss.join(', '))}. עד שיירשמו, התוצאה כאן גבוהה מהאמת.</div>` : ''}
  ${F.payrollError ? `<div class="warnbox">${esc(F.payrollError)}</div>` : ''}
  <div class="kpis">${kpi('הכנסות (קבלות)', money(r.income), `${r.docs || 0} חשבוניות שולמו · חויבו החודש ${money(r.invoiced)}`)}${kpi('הוצאות', money(r.costs), `מורנינג ${money(r.costsMorning)} · מס קנייה ${money(r.beerTax)} · שכר מבשלה ${money(r.payroll)} · ידני ${money(r.costsManual)}`)}${kpi('תוצאה', money(r.profit), r.income ? 'שיעור ' + pct(r.profit / r.income) : '', r.profit < 0 ? 'neg' : '')}${kpi('ליטרי בירה', int(r.liters), `מחיר ממוצע בחביות ${money1(r.ppl)} · אחרי מס ${money1(r.pplNet)}`)}${kpi('ממתין לתשלום', money(arT), `ועוד ${money(unb)} בחשבונות עסקה`)}</div>
  <div class="g2"><div class="card"><h2>הכנסות מול הוצאות</h2><div class="trend">${ms.map(x => `<div class="mo${x.month === m ? ' sel' : ''}" data-act="msel" data-id="${x.month}"><b class="${x.profit < 0 ? 'neg' : ''}">${x.income || x.costs ? nf0.format(Math.round(x.profit / 1000)) + 'K' : ''}</b><div class="pair"><i style="height:${x.income / mx * 100}%" title="הכנסות"></i><i class="c" style="height:${x.costs / mx * 100}%" title="הוצאות"></i></div><small>${HM[+x.month.slice(5) - 1]}</small></div>`).join('')}</div><p class="small mute">ירוק: הכנסות. אפור: הוצאות. המספר מעל: התוצאה באלפי ₪.</p></div>
  <div class="card"><h2>לאן הלך הכסף</h2><div class="bars">${cats.map(([c, v]) => `<div class="bar2"><span>${esc(c)}</span><i class="${/\(ידני\)$/.test(c) ? 'm' : ''}" style="width:${Math.max(2, v / cmx * 100)}%"></i>${money(v)}</div>`).join('') || '<p class="mute">אין הוצאות בחודש הזה.</p>'}</div></div></div>
  <div class="sec"><h2>מס קנייה על בירה</h2><p>ב${mLabel(m)} נמכרו <b>${int(r.liters)}</b> ליטר. לפי <span class="t">${nf2.format(r.rate || curRate)} ₪</span> לליטר, המס הוא <b>${money(r.beerTax)}</b>.</p>
   <div class="card scroll"><table class="t2"><thead><tr><th>תאריך</th><th>חשבונית</th><th>לקוח</th><th class="n">ליטרים</th><th>איך חושב</th><th class="n">מס</th><th></th></tr></thead><tbody>${tax.map(t => `<tr><td class="t">${dHe(t.date)}</td><td class="t">${esc(t.number)}</td><td>${esc(t.client)}</td><td class="n">${t.open && !t.liters ? '—' : int(t.liters)}</td><td class="${t.open ? 'neg' : ''}">${t.open ? 'חסרה כמות: ' + esc(t.unknown) : esc(t.how) + (t.note ? ' · ' + esc(t.note) : '')}</td><td class="n">${money(t.tax)}</td><td>${t.fixed ? `<button class="linkbtn" data-act="litclear" data-id="${esc(t.id)}">ביטול התיקון</button>` : `<button class="linkbtn" data-act="lit" data-id="${esc(t.id)}">${t.open ? 'הזנת כמות' : 'תיקון'}</button>`}</td></tr>`).join('') || '<tr><td colspan="7" class="mute">אין בחודש הזה חשבוניות מס שנמכרה בהן בירה.</td></tr>'}</tbody></table></div>
   <p class="small mute">בירה לפי ליטר לפי הכמות, בקבוקים ופחיות לפי 330 מ״ל, חבית לפי ${F.settings.kegLiters || 20} ליטר. התעריף מ${mLabel(Object.keys(F.rates).sort().pop() || '2026-10')}: <span class="t">${nf2.format(curRate)} ₪</span> לליטר. <button class="linkbtn" data-act="rate">עדכון תעריף</button></p></div>
  <div class="sec"><h2>שכר עובדי המבשלה</h2><div class="card scroll"><table class="t2"><thead><tr><th>עובד</th><th>סוג שכר</th><th class="n">שעות</th><th class="n">שכר</th><th class="n">נסיעות</th><th class="n">סה״כ</th></tr></thead><tbody>${pay.map(p => `<tr><td>${esc(p.employee)}</td><td>${p.pay_type === 'monthly' ? 'משכורת חודשית' : 'לפי שעה'}</td><td class="n">${p.hours ? nf1.format(p.hours) : '—'}</td><td class="n">${money(p.wage)}</td><td class="n">${p.travel ? money(p.travel) : '—'}</td><td class="n">${money(p.total)}</td></tr>`).join('') || '<tr><td colspan="6" class="mute">אין בחודש הזה עובדים שהתפקיד העיקרי שלהם "מבשלה" באפליקציית הפאב.</td></tr>'}</tbody></table></div><p class="small mute">מאפליקציית משמרות הפאב: ברוטו ונסיעות, לפני עלויות מעסיק.</p></div>
  <div class="sec"><h2>כל ההוצאות ממורנינג</h2><div class="card scroll"><table class="t2"><thead><tr><th>תאריך</th><th>ספק</th><th>סוג</th><th class="n">סכום</th></tr></thead><tbody>${exp.map(e => `<tr><td class="t">${dHe(e.date)}</td><td>${esc(e.supplier)}</td><td>${e.category === 'פקדון' ? 'פקדון (לא נספר)' : esc(e.category)}</td><td class="n">${money(e.exVat)}</td></tr>`).join('') || '<tr><td colspan="4" class="mute">אין הוצאות במורנינג בחודש הזה.</td></tr>'}</tbody></table></div></div>
  <div class="sec"><h2>עלויות שלא עוברות במורנינג</h2><form class="card f2" data-form="manual" style="align-items:end"><label>חודש<select name="month">${ms.slice().reverse().map(x => `<option value="${x.month}"${x.month === m ? ' selected' : ''}>${mLabel(x.month)}</option>`).join('')}</select></label><label>סוג<select name="item"><option>שכר</option><option>מאלט, כשות ושמרים (נפתלי)</option><option>חשמל</option><option>מים</option><option>ביטוח</option><option>רכב ודלק</option><option>ארנונה</option><option>אחר</option></select></label><label>סכום בלי מע״מ<input name="amount" type="number" min="1" step="1" inputmode="numeric" required></label><label>הערה<input name="note" maxlength="80"></label><button class="btn">הוספה</button></form>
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
  <form class="card stack-f" data-form="settings"><h2>מחירים וחישובים</h2><div class="f2"><label>מחיר סיטונאי לליטר (₪)<input name="listPrice" type="number" step="0.5" value="${esc(S.settings.listPrice || 18)}"></label><label>ליטרים בחבית<input name="kegLiters" type="number" value="${esc(S.settings.kegLiters || 20)}"></label><label>מע״מ (%)<input name="vatRate" type="number" value="${esc(S.settings.vatRate || 18)}"></label></div><div><button class="btn">שמירה</button></div></form>` : ''}
  <form class="card stack-f" data-form="password"><h2>הסיסמה שלי</h2><label>הסיסמה הנוכחית<input name="old" type="password" autocomplete="current-password" dir="ltr" required></label><label>סיסמה חדשה, לפחות 6 תווים<input name="password" type="password" autocomplete="new-password" dir="ltr" required minlength="6"></label><div><button class="btn">החלפה</button></div></form></div>
  ${own ? `<div class="card"><div class="hd"><h2>מי נכנס למערכת</h2><span class="sp"></span><button class="btn sm y" data-act="user">משתמש חדש</button></div><div class="list">${S.users.map(u => `<div class="li click" data-act="user" data-id="${esc(u.id)}"><div class="grow"><b>${esc(u.name)}</b> <span class="small mute t">${esc(u.phone)}</span><div class="small mute">${u.role === 'owner' ? 'בעלים, רואה הכול' : (u.finance ? 'רואה הכול, כולל כספים' : 'רואה הכול חוץ מכספים')}</div></div>${u.active ? '' : '<span class="pill bad">מנותק</span>'}</div>`).join('')}</div><p class="small mute">כל אחד נכנס עם הטלפון שלו וסיסמה. את הסיסמה הראשונה אתה קובע, והוא יכול להחליף אותה בהגדרות.</p></div>` : '<div class="card"><h2>מה אפשר לשנות כאן</h2><p style="margin:0">החיבור למורנינג, המחירים והמשתמשים בידי בן.</p></div>'}</div>`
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
    const tot = sum(OL, l => l.qty * l.price), vr = +(S.settings.vatRate || 18) / 100
    return `<h2>${o ? 'הזמנה ' + o.no : 'הזמנה חדשה'}</h2><form class="stack-f" data-form="order" data-id="${esc(id || '')}" style="margin-top:14px">
    <div class="f2"><label>לקוח${cs.length ? sel('customerId', [['', 'בחירה…'], ...cs.map(([k, x]) => [k, x.name])], cid) : '<div class="small">עוד אין לקוחות. <button type="button" class="linkbtn" data-act="cust">הוספת לקוח</button></div>'}</label><label>תאריך הזמנה<input type="date" name="date" value="${esc(o ? o.date : S.today)}"></label><label>תאריך אספקה<input type="date" name="due" value="${esc(o ? o.due : '')}"></label><label>הגיעה דרך${sel('source', ['טלפון', 'וואטסאפ', 'מייל', 'פגישה', 'אחר'], o ? o.source : 'וואטסאפ')}</label></div>
    <div class="scroll"><table class="t2 lines"><thead><tr><th>מוצר</th><th class="n">כמות</th><th class="n">מחיר ליחידה</th><th class="n">סה״כ</th><th></th></tr></thead><tbody data-nokeep>${OL.map((l, i) => { const st = l.productId && stock[l.productId]; return `<tr><td><select name="lp" data-i="${i}"><option value="">בחירה או טקסט חופשי…</option>${ps.map(([k, p]) => `<option value="${esc(k)}"${k === l.productId ? ' selected' : ''}>${esc(prodName(p))}</option>`).join('')}</select>${l.productId ? (st ? `<div class="small ${st.free - (o && OPEN.includes(o.status) ? 0 : l.qty) < 0 ? 'neg' : 'mute'}">פנוי במלאי: ${nf0.format(st.free + (o && OPEN.includes(o.status) && o.lines.find(x => x.productId === l.productId) ? +(o.lines.find(x => x.productId === l.productId).qty) : 0))}</div>` : '') : `<input name="ld" data-i="${i}" value="${esc(l.desc || '')}" placeholder="תיאור, למשל אירוע או ייצור ללקוח" style="margin-top:4px">`}</td><td><input name="lq" data-i="${i}" type="number" min="0" step="1" value="${esc(l.qty)}" style="width:80px"></td><td><input name="lr" data-i="${i}" type="number" min="0" step="0.01" value="${esc(l.price)}" style="width:100px"></td><td class="n">${money(l.qty * l.price)}</td><td><button type="button" class="linkbtn" data-act="ldel" data-id="${i}" aria-label="הסרת שורה">×</button></td></tr>` }).join('')}</tbody><tfoot><tr><td><button type="button" class="linkbtn" data-act="ladd">+ שורה</button></td><td></td><td class="n">בלי מע״מ</td><td class="n">${money(tot)}</td><td></td></tr><tr><td></td><td></td><td class="n">כולל מע״מ</td><td class="n">${money(tot * (1 + vr))}</td><td></td></tr></tfoot></table></div>
    <div class="f2"><label>מצב${sel('status', Object.entries(ST).map(([k, v]) => [k, v[0]]), o ? o.status : 'received')}</label><label>חביות שיצאו<input type="number" name="kegsOut" min="0" value="${esc(o ? o.kegsOut || '' : '')}"></label><label>חביות ריקות שחזרו<input type="number" name="kegsBack" min="0" value="${esc(o ? o.kegsBack || '' : '')}"></label><label>מספר חשבונית במורנינג<input name="invoiceNo" list="invs" dir="ltr" value="${esc(o ? o.invoiceNo : '')}"></label></div>
    <datalist id="invs">${invs.map(d => `<option value="${esc(d.number)}">${esc(d.typeName + ' · ' + dHe(d.date) + ' · ' + nf0.format(d.exVat) + ' ₪')}</option>`).join('')}</datalist>
    ${o && o.invoiceNo ? `<p class="small" style="margin:0">חשבונית: ${invStatus(o.invoiceNo)}</p>` : ''}
    <label>הערות<textarea name="notes" maxlength="1000">${esc(o ? o.notes : '')}</textarea></label>
    <div class="hd"><button class="btn y">שמירה</button>${o ? `<span class="sp"></span><button type="button" class="btn danger" data-act="orderdel" data-id="${esc(id)}">מחיקה</button>` : ''}</div>
    <p class="small mute" style="margin:0">"שוריינה" ו"מוכנה" שומרות את הכמות מהמלאי. "נמסרה" מורידה אותה מהמלאי. את החשבונית מפיקים במורנינג ורושמים כאן את המספר שלה.</p></form>`
  })
}
function readLines() { const b = $('#mbody'); b.querySelectorAll('[name=lp]').forEach(el => { OL[+el.dataset.i].productId = el.value }); b.querySelectorAll('[name=ld]').forEach(el => { OL[+el.dataset.i].desc = el.value }); b.querySelectorAll('[name=lq]').forEach(el => { OL[+el.dataset.i].qty = +el.value || 0 }); b.querySelectorAll('[name=lr]').forEach(el => { OL[+el.dataset.i].price = +el.value || 0 }) }

function custModal(id) {
  openM(() => {
    const c = id ? S.customers[id] : null, k = kegsAt()[id] || 0
    const hist = id ? Object.entries(S.orders).filter(([, o]) => o.customerId === id).sort((a, b) => (a[1].date < b[1].date ? 1 : -1)) : []
    const docs = F && c ? (F.income || []).filter(d => [300, 305].includes(+d.type) && +d.status === 0 && +d.opened > 0 && (c.morningId ? d.clientId === c.morningId : d.client === c.name)) : []
    return `<h2>${c ? esc(c.name) : 'לקוח חדש'}</h2><form class="stack-f" data-form="cust" data-id="${esc(id || '')}" style="margin-top:14px">
    <div class="f2"><label>שם<input name="name" value="${esc(c ? c.name : '')}" required maxlength="120"></label><label>סוג${sel('type', ['שיטה', 'פרייבט לייבל', 'מזג', 'אחר'], c ? c.type : 'שיטה')}</label><label>איש קשר<input name="contact" value="${esc(c ? c.contact : '')}"></label><label>טלפון<input name="phone" type="tel" dir="ltr" value="${esc(c ? c.phone : '')}"></label></div>
    <div class="f2"><label>כתובת<input name="address" value="${esc(c ? c.address : '')}"></label><label>אזור משלוח<input name="area" value="${esc(c ? c.area : '')}" placeholder="למשל באר שבע"></label><label>ימי קבלת סחורה<input name="days" value="${esc(c ? c.days : '')}" placeholder="למשל א׳ וג׳ עד 12:00"></label><label>תנאי תשלום${sel('terms', ['', 'מזומן', 'שוטף', 'שוטף+30', 'שוטף+60', 'מקדמה'], c ? c.terms : '')}</label></div>
    <label>מייל<input name="email" type="email" dir="ltr" value="${esc(c ? c.email : '')}"></label><label>הערות<textarea name="notes">${esc(c ? c.notes : '')}</textarea></label>
    <div class="hd"><button class="btn y">שמירה</button>${c && c.morningId ? '<span class="small mute">מחובר ללקוח במורנינג</span>' : ''}</div></form>
    ${c ? `<div class="sec"><div class="kpis two">${kpi('חביות אצלו', nf0.format(k))}${kpi('חוב פתוח', F ? money(custDebt(c)) : '…', 'כולל מע״מ, ממורנינג')}</div>
    ${docs.length ? `<h2 style="margin-bottom:8px">חשבוניות פתוחות</h2><div class="list">${docs.map(d => `<div class="li"><span class="grow">${esc(d.typeName)} ${esc(d.number)} · ${dHe(d.date)}</span>${money(d.opened)}</div>`).join('')}</div>` : ''}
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
function prodModal(id) {
  openM(() => {
    const p = id ? S.products[id] : null
    return `<h2>${p ? esc(prodName(p)) : 'מוצר חדש'}</h2><form class="stack-f" data-form="prod" data-id="${esc(id || '')}" style="margin-top:14px">
    <div class="f2"><label>בירה<input name="beer" value="${esc(p ? p.beer : '')}" required></label><label>סגנון<input name="style" value="${esc(p ? p.style : '')}"></label><label>אריזה${sel('pack', ['חבית 20 ל׳', 'חבית 30 ל׳', 'בקבוק 330 מ״ל', 'פחית 330 מ״ל', 'פחית 500 מ״ל', 'ארגז 24 בקבוקים', 'אחר'], p ? p.pack : 'חבית 20 ל׳')}</label><label>קו${sel('line', ['שיטה', 'פרייבט לייבל'], p ? p.line : 'שיטה')}</label></div>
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
    ${u && u.role === 'owner' ? '' : `<label class="chk"><input type="checkbox" name="finance" ${!u || u.finance ? 'checked' : ''}> רואה גם את הכספים</label><label class="chk"><input type="checkbox" name="active" ${!u || u.active ? 'checked' : ''}> יכול להיכנס</label>`}
    <div><button class="btn y">שמירה</button></div><p class="small mute" style="margin:0">שולחים לו את הקישור לאפליקציה ואת הסיסמה הראשונה. הוא נכנס עם הטלפון שלו.</p></form>`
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
  of: (k) => { SEL.of = k; draw() }, msel: (m) => { SEL.m = m; draw() },
  finreload: () => loadFin(true), lit: (id) => litModal(id), rate: () => rateModal(),
  litclear: async (id, b) => { await call('liters', { id, clear: true }, 'התיקון בוטל', b); await loadFin(false) },
  mandel: async (id, b) => { await call('manualdel', { id }, 'נמחק', b); F = null; await loadFin(false) },
  movedel: async (id, b) => { if (!armed(b)) return; await call('stockdel', { id }, 'התנועה נמחקה', b) },
  orderdel: async (id, b) => { if (!armed(b)) return; const j = await call('orderdel', { id }, 'ההזמנה נמחקה', b); if (j) closeAll() },
  sync: async (id, b) => { const j = await call('sync', {}, '', b); if (j) toast(`עודכן ממורנינג: ${j.customers} לקוחות (${j.newCustomers} חדשים), ${j.suppliers} ספקים (${j.newSuppliers} חדשים)`) },
  ladd: () => { readLines(); OL.push({ productId: '', qty: 1, price: 0 }); paintM() },
  ldel: (i) => { readLines(); OL.splice(+i, 1); if (!OL.length) OL.push({ productId: '', qty: 1, price: 0 }); paintM() },
}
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
  if (t.closest('form[data-form=order]')) {
    if (t.name === 'lp') { readLines(); const l = OL[+t.dataset.i], p = S.products[t.value]; if (p && !l.price) l.price = p.price || 0; paintM() }
    else if (t.name === 'lq' || t.name === 'lr') { readLines(); paintM() }
    else if (t.name === 'customerId') { paintM() }
  }
})
document.addEventListener('input', e => { if (e.target.id === 'cq') { SEL.cq = e.target.value; const pos = e.target.selectionStart; draw(); const q = $('#cq'); if (q) { q.focus(); try { q.setSelectionRange(pos, pos) } catch (x) {} } } })
const FORMS = {
  login: async (fd, f, b) => { try { const j = await api('login', { phone: fd.get('phone'), password: fd.get('password') }); setTok(j.token); NEED = null; await load() } catch (e) { toast(e.msg || 'הכניסה נכשלה') } },
  setup: async (fd, f, b) => { try { const j = await api('setup', { name: fd.get('name'), phone: fd.get('phone'), password: fd.get('password') }); setTok(j.token); NEED = null; await load(); toast('החשבון נוצר') } catch (e) { toast(e.msg || 'לא נשמר') } },
  order: async (fd, f, b) => { readLines(); const j = await call('order', { id: f.dataset.id || undefined, customerId: fd.get('customerId'), date: fd.get('date'), due: fd.get('due'), source: fd.get('source'), status: fd.get('status'), lines: OL, kegsOut: fd.get('kegsOut'), kegsBack: fd.get('kegsBack'), invoiceNo: fd.get('invoiceNo'), notes: fd.get('notes') }, 'ההזמנה נשמרה', b); if (j) closeAll() },
  cust: async (fd, f, b) => { const j = await call('customer', { id: f.dataset.id || undefined, ...Object.fromEntries(['name', 'type', 'contact', 'phone', 'address', 'area', 'days', 'terms', 'email', 'notes'].map(k => [k, fd.get(k)])) }, 'הלקוח נשמר', b); if (j) { closeM(); if (M.length && !f.dataset.id) { SEL.newCust = j.id; paintM(); SEL.newCust = ''; const cs = document.querySelector('#mbody [name=customerId]'); if (cs) cs.value = j.id } } },
  sup: async (fd, f, b) => { const j = await call('supplier', { id: f.dataset.id || undefined, ...Object.fromEntries(['name', 'kind', 'contact', 'phone', 'terms', 'method', 'email', 'notes'].map(k => [k, fd.get(k)])) }, 'הספק נשמר', b); if (j) closeM() },
  prod: async (fd, f, b) => { const j = await call('product', { id: f.dataset.id || undefined, ...Object.fromEntries(['beer', 'style', 'pack', 'line', 'liters', 'price', 'floor'].map(k => [k, fd.get(k)])), active: fd.get('active') !== '0' }, 'המוצר נשמר', b); if (j) closeM() },
  move: async (fd, f, b) => { const j = await call('stock', { kind: f.dataset.kind, productId: fd.get('productId'), qty: fd.get('qty'), at: fd.get('at'), note: fd.get('note') }, 'המלאי עודכן', b); if (j) closeM() },
  user: async (fd, f, b) => { const j = await call('user', { id: f.dataset.id || undefined, name: fd.get('name'), phone: fd.get('phone'), password: fd.get('password'), finance: f.querySelector('[name=finance]') ? fd.get('finance') === 'on' : true, active: f.querySelector('[name=active]') ? fd.get('active') === 'on' : true }, 'המשתמש נשמר', b); if (j) closeM() },
  lit: async (fd, f, b) => { const j = await call('liters', { id: f.dataset.id, liters: fd.get('liters'), note: fd.get('note') }, 'הכמות נשמרה', b); if (j) { closeM(); await loadFin(false) } },
  rate: async (fd, f, b) => { const j = await call('rate', { rate: fd.get('rate'), from: fd.get('from') }, 'התעריף נשמר', b); if (j) { closeM(); await loadFin(false) } },
  manual: async (fd, f, b) => { const j = await call('manual', { month: fd.get('month'), item: fd.get('item'), amount: fd.get('amount'), note: fd.get('note') }, 'העלות נוספה', b); if (j) await loadFin(false) },
  morning: async (fd, f, b) => { const j = await call('settings', { morningId: fd.get('morningId'), morningSecret: fd.get('morningSecret') }, 'מורנינג מחובר', b); if (j) { F = null; await loadFin(true) } },
  settings: async (fd, f, b) => { await call('settings', { listPrice: fd.get('listPrice'), kegLiters: fd.get('kegLiters'), vatRate: fd.get('vatRate') }, 'נשמר', b) },
  password: async (fd, f, b) => { try { b.setAttribute('aria-busy', 'true'); const j = await api('password', { old: fd.get('old'), password: fd.get('password') }); setTok(j.token); f.reset(); toast('הסיסמה הוחלפה') } catch (e) { toast(e.msg || 'לא הוחלפה') } finally { b.removeAttribute('aria-busy') } },
}
document.addEventListener('submit', e => {
  const f = e.target.closest('form[data-form]'); if (!f) return
  e.preventDefault(); const fn = FORMS[f.dataset.form]; if (fn) fn(new FormData(f), f, f.querySelector('button:not([type=button])'))
})
// the money page's derived numbers wait for data from Morning; refresh them when F changes
const _loadFin = loadFin
function onHash() { const h = location.hash.slice(1); view = TABS.some(([k]) => k === h) ? h : 'home'; draw(); if (S && ME().finance && S.morning.configured && !F && !FBUSY && view !== 'stock' && view !== 'settings') _loadFin(false) }
window.addEventListener('hashchange', onHash)
document.addEventListener('keydown', e => { if (e.key === 'Escape' && M.length) closeM() })
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/manage/sw.js', { scope: '/manage/' }).catch(() => {})
view = (location.hash.slice(1) && TABS.some(([k]) => k === location.hash.slice(1))) ? location.hash.slice(1) : 'home'
boot()
