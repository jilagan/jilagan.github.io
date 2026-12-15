// Project owners only: emails a co-author the link to a paper they were just added to.
import { createClient } from 'npm:@supabase/supabase-js@2'
import { esc, sendMail } from './mail.ts'

function envKey(multi: string, legacy: string): string {
  try { const k = JSON.parse(Deno.env.get(multi) ?? '{}').default; if (k) return k as string } catch { /* fall back */ }
  return Deno.env.get(legacy) ?? ''
}
const URL_ = Deno.env.get('SUPABASE_URL')!
const db = createClient(URL_, envKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const publicKey = envKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY')
const APP_URL = 'https://jobenilagan.com/write/'
const ORIGINS = ['https://jobenilagan.com', 'https://jilagan.github.io', 'http://localhost:5173']

Deno.serve(async (req) => {
  const o = req.headers.get('origin') ?? ''
  const h = {
    'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin', 'Content-Type': 'application/json',
  }
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h })
  const fail = (s: number, m: string) => new Response(JSON.stringify({ error: m }), { status: s, headers: h })
  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return fail(401, 'Sign in first')
  const { data: who } = await db.auth.getUser(auth.slice(7))
  if (!who?.user) return fail(401, 'Sign in first')
  const user = createClient(URL_, publicKey, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
  let body: { project_id?: string; email?: string }
  try { body = await req.json() } catch { return fail(400, 'Bad request') }
  const { data: role } = await user.rpc('papers_role', { p: body.project_id ?? '' })
  if (role !== 'owner') return fail(403, 'Only the owner can invite')
  const email = (body.email ?? '').toLowerCase()
  const { data: m } = await db.from('papers_members').select('role').eq('project_id', body.project_id!).eq('email', email).maybeSingle()
  if (!m) return fail(404, 'Add the person to the project first')
  const { data: p } = await db.from('papers_projects').select('name').eq('id', body.project_id!).single()
  const inviter = (who.user.user_metadata?.full_name as string) || who.user.email
  const link = `${APP_URL}#/p/${body.project_id}`
  try {
    await sendMail(db, email, `${inviter} shared “${p?.name}” with you`, `<p>${esc(inviter)} added you to the paper <b>${esc(p?.name)}</b> as ${m.role === 'viewer' ? 'a viewer' : 'an editor'}.</p>
<p><a href="${link}" style="display:inline-block;background:#003a70;color:#fff;padding:9px 16px;border-radius:5px;text-decoration:none">Open the paper</a></p>
<p style="color:#666;font-size:12px">Sign in with this Ateneo Google account (${esc(email)}).</p>`, 'Write · LaTeX papers')
  } catch (e) { return fail(502, (e as Error).message) }
  return new Response(JSON.stringify({ ok: true }), { headers: h })
})
