// Every morning: a push to the owner's phone when a deposit report is due to Makor Yarok and not marked sent.
// It goes through the pub app's notifications (the same phone that gets clock-in and till alerts) and opens the
// deposit tab of the management app. Each report is pushed on its first day, two days before the deadline,
// on the deadline, and every day once it is late, at most 10 times.
import { getStore } from '@netlify/blobs'
import { notify, useStore as usePubStore } from './api.mjs'
import { remindToday } from '../lib/deposit.mjs'

const todayIL = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

export async function run(store, pubStore, today = todayIL()) {
  const cur = await store.getWithMetadata('deposit', { type: 'json' })
  const dep = (cur && cur.data) || {}
  const items = remindToday(dep, today)
  if (!items.length) return { sent: 0, items: [] }
  usePubStore(pubStore)
  let sent = 0
  for (const it of items) {
    const r = await notify({ title: (it.late ? 'באיחור · ' : '') + it.title, body: it.body, tag: 'deposit-' + it.key, url: '/manage/#deposit' })
    sent += (r && r.sent) || 0
  }
  // remember the day, so the same report is not pushed twice in one day
  for (let i = 0; i < 5; i++) {
    const c = await store.getWithMetadata('deposit', { type: 'json' }), d = (c && c.data) || {}
    d.notified = d.notified || {}
    for (const it of items) d.notified[it.key] = [...(d.notified[it.key] || []), today].slice(-20)
    const res = await store.setJSON('deposit', d, c ? { onlyIfMatch: c.etag } : { onlyIfNew: true })
    if (res.modified) break
  }
  return { sent, items: items.map(it => it.key) }
}

export default async () => {
  try {
    const out = await run(getStore({ name: 'sheeta-manage', consistency: 'strong' }), getStore({ name: 'sheeta-pub', consistency: 'strong' }))
    console.log('deposit reminder', JSON.stringify(out))
  } catch (e) { console.error('deposit reminder failed', e) }
}

// 06:00 UTC: 08:00 in Israel in winter, 09:00 in summer
export const config = { schedule: '0 6 * * *' }
