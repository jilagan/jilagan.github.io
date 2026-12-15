// Sends mail through the Gmail account already connected to this Supabase project (settings.id = 1).
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

const CLIENT_ID = Deno.env.get('GMAIL_CLIENT_ID') ?? ''
const CLIENT_SECRET = Deno.env.get('GMAIL_CLIENT_SECRET') ?? ''
let token: string | null = null
let expiry = 0

export function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}
function b64url(s: string): string {
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
function hdr(s: string): string {
  if (!/[^\x00-\x7F]/.test(s)) return s
  const bytes = new TextEncoder().encode(s)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return `=?UTF-8?B?${btoa(bin)}?=`
}

export async function sendMail(db: SupabaseClient, to: string, subject: string, bodyHtml: string, senderName: string) {
  const { data: settings, error } = await db.from('settings').select('gmail_refresh_token, gmail_connected_email').eq('id', 1).single()
  if (error || !settings?.gmail_refresh_token) throw new Error('Mail sender not configured')
  if (!token || Date.now() > expiry - 60_000) {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: settings.gmail_refresh_token, client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
    })
    const j = await r.json()
    if (!j.access_token) throw new Error('Mail token exchange failed')
    token = j.access_token
    expiry = Date.now() + (j.expires_in ?? 3600) * 1000
  }
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a;max-width:560px">${bodyHtml}</div>`
  const raw = [`From: ${hdr(senderName)} <${settings.gmail_connected_email}>`, `To: ${to}`, `Subject: ${hdr(subject)}`, 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', '', html].join('\r\n')
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: b64url(raw) }),
  })
  if (!res.ok) throw new Error(`Mail send failed (${res.status})`)
}
