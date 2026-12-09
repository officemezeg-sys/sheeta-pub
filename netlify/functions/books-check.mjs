// Every hour: the check behind the accountant report (check() in manage.mjs, where it is described).
// New documents go to the accountant and each mail is confirmed in Sent with no bounce, invoice mails that did not
// reach Morning are forwarded to it, and every new thing is pushed to the owner's phone through the pub app.
import { check } from './manage.mjs'

export default async () => {
  try { console.log('books check', JSON.stringify(await check())) }
  catch (e) { console.error('books check failed', e) }
}

// minute 7 of every hour (UTC; the check itself keeps 23:00-07:00 Israel time quiet)
export const config = { schedule: '7 * * * *' }
