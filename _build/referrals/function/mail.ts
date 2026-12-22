// Notification email. The app only queues it. A Google Apps Script in the owner's Gmail (../mailer) collects and sends it.
// Nothing is queued while referrals.settings.mail_enabled is false.
import type postgres from 'npm:postgres@3.4.5'

export interface Mail { subject: string; lines: string[]; path: string; button: string; bulk?: boolean }
const APP_URL = Deno.env.get('REFERRALS_URL') ?? 'https://jobenilagan.com/referrals/'
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export async function mailTo(sql: postgres.Sql, people: PromiseLike<{ id: string; email: string }[]>, mail: Mail) {
  const [{ mail_enabled }] = await sql`select mail_enabled from referrals.settings`
  if (!mail_enabled) return
  const to = await people
  if (!to.length) return
  const subject = mail.subject.replace(/[\r\n]+/g, ' ').slice(0, 200)
  const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#1c2321;max-width:560px">
${mail.lines.map((l) => `<p style="white-space:pre-wrap">${esc(l.length > 1500 ? l.slice(0, 1500) + '…' : l)}</p>`).join('\n')}
<p><a href="${APP_URL}${mail.path}">${esc(mail.button)}</a></p>
<p style="color:#66706c;font-size:12px">Sent automatically by Joben's referral board. To answer someone, use the button above. You can turn these emails off in your profile.</p></div>`
  await sql`insert into referrals.mail_queue ${sql(to.map((p) => ({ person_id: p.id, subject, html, bulk: !!mail.bulk })))}`
}

// Sign-in codes go out even when alerts are off.
export async function mailCode(sql: postgres.Sql, personId: string, code: string) {
  const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#1c2321;max-width:560px"><p>Your sign-in code for Joben's referral board is:</p>
<p style="font-size:28px;letter-spacing:5px;font-weight:bold">${code}</p><p>It works once and expires in 15 minutes. If you did not ask for it, ignore this email.</p></div>`
  await sql`insert into referrals.mail_queue ${sql({ person_id: personId, subject: `Your sign-in code: ${code}`, html, urgent: true })}`
}

// Hands out unsent mail, sign-in codes first and announcements last. A batch that is never confirmed is offered again, twice at most.
export async function pull(sql: postgres.Sql, limit: number) {
  return await sql`with due as (
      select q.id from referrals.mail_queue q join referrals.people p on p.id = q.person_id and p.active
      where q.sent_at is null and q.tries < 3 and q.at > now() - case when q.urgent then interval '15 minutes' else interval '3 days' end and (q.taken_at is null or q.taken_at < now() - interval '1 hour')
      order by q.urgent desc, q.bulk, q.id limit ${limit} for update of q skip locked)
    update referrals.mail_queue q set taken_at = now(), tries = q.tries + 1 from due, referrals.people p
    where q.id = due.id and p.id = q.person_id returning q.id::text, p.email "to", q.subject, q.html`
}
export async function done(sql: postgres.Sql, ids: string[]) {
  await sql`update referrals.mail_queue set sent_at = now(), html = '', subject = case when urgent then 'Sign-in code' else subject end where id = any(${ids}::bigint[]) and taken_at is not null`
}
