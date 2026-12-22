// Sends notification email through the Gmail account already connected to this Supabase project (public.settings, id 1).
// Nothing is sent while referrals.settings.mail_enabled is false.
import type postgres from 'npm:postgres@3.4.5'

export interface Mail { subject: string; lines: string[]; path: string; button: string }
const APP_URL = Deno.env.get('REFERRALS_URL') ?? 'https://jobenilagan.com/referrals/'

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
function b64(s: string): string {
  let bin = ''
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b)
  return btoa(bin)
}

async function accessToken(refresh: string): Promise<string> {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: refresh,
      client_id: Deno.env.get('GMAIL_CLIENT_ID') ?? '', client_secret: Deno.env.get('GMAIL_CLIENT_SECRET') ?? '',
    }),
  })
  const j = await r.json()
  if (!j.access_token) throw new Error('Gmail token exchange failed')
  return j.access_token
}

export async function mailTo(sql: postgres.Sql, people: PromiseLike<{ id: string; email: string }[]>, mail: Mail) {
  const [{ mail_enabled }] = await sql`select mail_enabled from referrals.settings`
  if (!mail_enabled) return
  const to = await people
  if (!to.length) return
  const [sender] = await sql`select gmail_refresh_token, gmail_connected_email from public.settings where id = 1`
  const token = await accessToken(sender.gmail_refresh_token)
  const subject = mail.subject.replace(/[\r\n]+/g, ' ').slice(0, 200)
  const html = `<div style="font:15px/1.5 Arial,sans-serif;color:#1c2321;max-width:560px">
${mail.lines.map((l) => `<p style="white-space:pre-wrap">${esc(l.length > 1500 ? l.slice(0, 1500) + '…' : l)}</p>`).join('\n')}
<p><a href="${APP_URL}${mail.path}">${esc(mail.button)}</a></p>
<p style="color:#66706c;font-size:12px">Sent by Joben's referral board. You can turn these emails off in your profile.</p></div>`
  for (const p of to) {
    const raw = [`From: Joben's referral board <${sender.gmail_connected_email}>`, `To: ${p.email}`, `Subject: =?UTF-8?B?${b64(subject)}?=`,
      'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', '', html].join('\r\n')
    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw: b64(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }),
    })
    await sql`insert into referrals.mail_log (person_id, subject, error) values (${p.id}, ${subject}, ${res.ok ? null : `Gmail ${res.status}`})`
  }
}
