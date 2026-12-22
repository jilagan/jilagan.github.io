// Referrals API. One endpoint: POST { action, ...input } with an optional bearer session token.
// Every permission check is here, because the page is public and cannot be trusted.
import postgres from 'npm:postgres@3.4.5'
import { createRemoteJWKSet, jwtVerify } from 'npm:jose@5.9.6'
import { done, mailCode, mailTo, pull, type Mail } from './mail.ts'

export const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 3, idle_timeout: 20 })
const jwks = createRemoteJWKSet(new URL(Deno.env.get('GOOGLE_JWKS_URL') ?? 'https://www.googleapis.com/oauth2/v3/certs'))
const ORIGINS = (Deno.env.get('REFERRALS_ORIGINS') ?? 'https://jobenilagan.com').split(',')
const SESSION_DAYS = 30
const CV_MAX = 4 * 1024 * 1024
const KINDS = ['job', 'internship', 'project']
const today = sql`(now() at time zone 'Asia/Manila')::date`

class Fail extends Error {
  constructor(message: string, public status = 400) { super(message) }
}
const no = (message: string, status = 400): never => { throw new Fail(message, status) }
const missing = () => no('That item does not exist or is not open to you.', 404)

// deno-lint-ignore no-explicit-any
type In = Record<string, any>
interface Me { id: string; email: string; name: string; role: 'admin' | 'poster' | 'student'; token_hash: string }

// ── Input checks ─────────────────────────────────────────────
function text(v: unknown, label: string, max: number, required = false): string {
  const s = typeof v === 'string' ? v.trim() : ''
  if (required && !s) no(`${label} is required.`)
  if (s.length > max) no(`${label} is too long (limit ${max} characters).`)
  return s
}
function uuid(v: unknown): string {
  return typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v) ? v : missing()
}
function oneOf(v: unknown, allowed: string[], label: string): string {
  return typeof v === 'string' && allowed.includes(v) ? v : no(`Choose a valid ${label}.`)
}
function link(v: unknown): string {
  let s = text(v, 'Link', 500)
  if (!s) return ''
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s
  try {
    const u = new URL(s)
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.href
  } catch { /* reported below */ }
  return no('Enter a valid web link.')
}
async function expiry(v: unknown): Promise<string> {
  const s = typeof v === 'string' ? v : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || new Date(s + 'T00:00:00Z').toJSON()?.slice(0, 10) !== s) no('Choose an expiration date.')
  const [{ ok }] = await sql`select ${s}::date between ${today} and ${today} + 366 as ok`
  return ok ? s : no('The expiration date must be from today up to one year ahead.')
}

// ── Sessions ─────────────────────────────────────────────────
async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
async function whoami(req: Request): Promise<Me> {
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer /, '')
  if (!token) no('Please sign in.', 401)
  const [me] = await sql<Me[]>`
    update referrals.people p set last_seen_at = now() from referrals.sessions s
    where s.token_hash = ${await sha256(token)} and s.expires_at > now() and p.id = s.person_id and p.active
    returning p.id, p.email, p.name, p.role, s.token_hash`
  return me ?? no('Please sign in again.', 401)
}
const canPost = (me: Me) => me.role !== 'student'
const need = (ok: boolean) => { if (!ok) no('You do not have access to that.', 403) }

// deno-lint-ignore no-explicit-any
async function googleUser(token: unknown, audience: string): Promise<any> {
  try {
    return (await jwtVerify(String(token ?? ''), jwks, { audience, issuer: ['https://accounts.google.com', 'accounts.google.com'] })).payload
  } catch { return no('Google sign-in failed. Please try again.', 401) }
}

// The mail script proves who it is with a Google ID token for the sender's account, issued to that one script.
async function mailer(input: In) {
  const [cfg] = await sql`select mail_sender, mail_client_id from referrals.settings`
  if (!cfg.mail_sender || !cfg.mail_client_id) no('Email is not set up.', 503)
  const g = await googleUser(input.token, cfg.mail_client_id)
  if (!g.email_verified || String(g.email).toLowerCase() !== cfg.mail_sender) no('You do not have access to that.', 403)
  if (Array.isArray(input.sent) && input.sent.length) await done(sql, input.sent.filter((x: unknown) => /^\d{1,18}$/.test(String(x))).map(String))
  const limit = Math.min(Math.max(Math.trunc(Number(input.limit) || 0), 0), 50)
  return { mail: limit ? await pull(sql, limit) : [] }
}

async function login(input: In) {
  const [cfg] = await sql`select * from referrals.settings`
  if (!cfg.google_client_id) no('Google sign-in is not set up yet.', 503)
  const g = await googleUser(input.credential, cfg.google_client_id)
  const email = String(g.email ?? '').toLowerCase()
  // Google vouches for ownership of an address only when it hosts it: Gmail itself or a Workspace domain (hd).
  if (!g.email_verified || !(email.endsWith('@gmail.com') || g.hd)) {
    no('Use a Gmail address or a work or school address that runs on Gmail.', 403)
  }
  const name = text(g.name, 'Name', 200)
  let [p] = await sql`select id, active, google_sub from referrals.people where google_sub = ${g.sub}`
  if (!p) [p] = await sql`select id, active, google_sub from referrals.people where email = ${email}`
  if (!p && !cfg.student_invite_only) {
    [p] = await sql`insert into referrals.people (email, name, role) values (${email}, ${name}, 'student')
      on conflict (email) do update set email = excluded.email returning id, active, google_sub`
  }
  if (!p || !p.active || (p.google_sub && p.google_sub !== g.sub)) {
    no(`${email} is not on the invitation list. Ask Joben for an invitation, or sign in with the address that was invited.`, 403)
  }
  await sql`update referrals.people set google_sub = ${g.sub}, name = case when name = '' then ${name} else name end,
    first_login_at = coalesce(first_login_at, now()) where id = ${p.id}`
  return await openSession(p.id)
}

async function openSession(personId: string) {
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')
  await sql`delete from referrals.sessions where expires_at < now()`
  await sql`insert into referrals.sessions values (${await sha256(token)}, ${personId}, now() + make_interval(days => ${SESSION_DAYS}))`
  return { token }
}

// For invited people whose school or company blocks Google sign-in. The reply never says whether an address is on the list.
async function requestCode(req: Request, input: In) {
  const email = text(input.email, 'Email', 254, true).toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) no('Enter a valid email address.')
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || null
  const [n] = await sql`select
      count(*) filter (where email = ${email} and created_at > now() - interval '15 minutes')::int recent,
      count(*) filter (where email = ${email})::int today,
      count(*) filter (where ip = ${ip} and created_at > now() - interval '1 hour')::int ip,
      count(code_hash)::int sent
    from referrals.login_codes where created_at > now() - interval '1 day'`
  if (n.ip >= 30) no('Too many requests from this network. Try again in an hour.', 429)
  if (n.recent >= 3 || n.today >= 10) no('Too many codes requested for this address. Try again later.', 429)
  if (n.sent >= 60) no('Sign-in by email is at its limit for today. Use Google sign-in or try again tomorrow.', 429)
  const [p] = await sql`select id from referrals.people where email = ${email} and active`
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0')
  const id = crypto.randomUUID()
  await sql`insert into referrals.login_codes (id, email, ip, code_hash) values (${id}, ${email}, ${ip}, ${p ? await sha256(id + code) : null})`
  if (p) background(mailCode(sql, p.id, code))
}
async function codeLogin(input: In) {
  const email = text(input.email, 'Email', 254, true).toLowerCase()
  const code = text(input.code, 'Code', 20, true).replace(/\s/g, '')
  // Counts the try before checking it, so parallel guesses cannot get past the limit. Only the newest code works.
  const [c] = await sql`update referrals.login_codes set attempts = attempts + 1
    where id = (select id from referrals.login_codes where email = ${email} order by created_at desc limit 1)
      and attempts < 5 and used_at is null and created_at > now() - interval '15 minutes' returning id, code_hash`
  if (!c?.code_hash || c.code_hash !== await sha256(c.id + code)) no('That code is wrong or has expired.', 401)
  const [used] = await sql`update referrals.login_codes set used_at = now() where id = ${c.id} and used_at is null returning id`
  const [p] = await sql`update referrals.people set first_login_at = coalesce(first_login_at, now()) where email = ${email} and active returning id`
  if (!used || !p) no('That code is wrong or has expired.', 401)
  return await openSession(p.id)
}

// ── Shared queries ───────────────────────────────────────────
const unreadCount = (me: Me) => sql`
  select count(*)::int n from referrals.threads t where (t.student_id = ${me.id} or t.poster_id = ${me.id})
  and exists (select 1 from referrals.messages m where m.thread_id = t.id and m.sender_id <> ${me.id}
    and m.id > coalesce((select r.message_id from referrals.reads r where r.thread_id = t.id and r.person_id = ${me.id}), 0))`

async function myThread(me: Me, id: unknown) {
  const [t] = await sql`select * from referrals.threads where id = ${uuid(id)} and (student_id = ${me.id} or poster_id = ${me.id})`
  return t ?? missing()
}

async function throttle(me: Me) {
  const [{ n }] = await sql`select count(*)::int n from referrals.messages where sender_id = ${me.id} and created_at > now() - interval '1 hour'`
  if (n >= 60) no('You have sent a lot of messages this hour. Please try again later.', 429)
}

// Adds a message and marks the thread read for its sender. Emails the other person unless they already have unread mail there.
async function addMessage(me: Me, threadId: string, body: string, kind = 'message') {
  const [t] = await sql`select t.*, coalesce(o.title, s.title) title from referrals.threads t
    left join referrals.opportunities o on o.id = t.opportunity_id left join referrals.seeks s on s.id = t.seek_id where t.id = ${threadId}`
  const other = t.student_id === me.id ? t.poster_id : t.student_id
  const [{ waiting }] = await sql`select exists (select 1 from referrals.messages m where m.thread_id = ${threadId} and m.sender_id = ${me.id}
    and m.id > coalesce((select message_id from referrals.reads where thread_id = ${threadId} and person_id = ${other}), 0)) waiting`
  await sql.begin(async (tx) => {
    const [m] = await tx`insert into referrals.messages (thread_id, sender_id, kind, body) values (${threadId}, ${me.id}, ${kind}, ${body}) returning id`
    await tx`update referrals.threads set last_at = now() where id = ${threadId}`
    await tx`insert into referrals.reads values (${threadId}, ${me.id}, ${m.id})
      on conflict (thread_id, person_id) do update set message_id = excluded.message_id`
  })
  if (waiting && kind === 'message') return
  const what = kind === 'application' ? 'applied for' : kind === 'status' ? 'updated' : 'sent you a message about'
  later(sql`select id, email from referrals.people where id = ${other} and active and notify_messages`,
    { subject: `${me.name || me.email} ${what} ${t.title}`, lines: [`${me.name || me.email} ${what} ${t.title}.`, body], path: `#/t/${threadId}`, button: 'Open the conversation' })
}

function later(people: PromiseLike<unknown>, mail: Mail) {
  background(mailTo(sql, people as PromiseLike<{ id: string; email: string }[]>, mail))
}
function background(work: Promise<unknown>) {
  const job = work.catch((e) => console.error('mail', e))
  // deno-lint-ignore no-explicit-any
  ;(globalThis as any).EdgeRuntime?.waitUntil?.(job)
}

// ── Actions ──────────────────────────────────────────────────
const actions: Record<string, (me: Me, i: In) => Promise<unknown>> = {
  async me(me) {
    const [p] = await sql`select id, email, name, role, organization, headline, bio, link, cv_name, notify_posts, notify_messages, (select mail_enabled from referrals.settings) mail_enabled from referrals.people where id = ${me.id}`
    const [{ n }] = await unreadCount(me)
    return { ...p, unread: n }
  },
  async logout(me) {
    await sql`delete from referrals.sessions where token_hash = ${me.token_hash}`
  },
  async 'profile.save'(me, i) {
    await sql`update referrals.people set name = ${text(i.name, 'Name', 200, true)}, organization = ${text(i.organization, 'Organization', 200)},
      headline = ${text(i.headline, 'Headline', 200)}, bio = ${text(i.bio, 'About you', 3000)}, link = ${link(i.link)},
      notify_posts = ${!!i.notify_posts}, notify_messages = ${!!i.notify_messages} where id = ${me.id}`
  },
  async 'cv.save'(me, i) {
    need(me.role === 'student')
    if (!i.data) { await sql`update referrals.people set cv = null, cv_name = null where id = ${me.id}`; return }
    if (typeof i.data !== 'string' || i.data.length > CV_MAX * 1.4) no('The CV must be a PDF of 4 MB or less.')
    let bytes = new Uint8Array()
    try { bytes = Uint8Array.from(atob(i.data), (c) => c.charCodeAt(0)) } catch { no('That file could not be read.') }
    if (bytes.length > CV_MAX || new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-') no('The CV must be a PDF of 4 MB or less.')
    const name = text(i.name, 'File name', 200).replace(/[^\p{L}\p{N} ._()-]/gu, '_') || 'cv.pdf'
    await sql`update referrals.people set cv = ${bytes}, cv_name = ${name} where id = ${me.id}`
  },
  async 'cv.get'(me, i) {
    const id = uuid(i.person_id)
    const [p] = await sql`select cv, cv_name from referrals.people p where id = ${id} and cv is not null and (
      id = ${me.id} or ${me.role === 'admin'}
      or exists (select 1 from referrals.threads t where t.student_id = p.id and t.poster_id = ${me.id} and t.status <> 'withdrawn')
      or (${canPost(me)} and p.active and exists (select 1 from referrals.seeks s where s.student_id = p.id and s.closed_at is null and s.expires_on >= ${today})))`
    if (!p) missing()
    let bin = ''
    for (let k = 0; k < p.cv.length; k += 8192) bin += String.fromCharCode(...p.cv.subarray(k, k + 8192))
    return { name: p.cv_name, data: btoa(bin) }
  },

  // Students see open posts plus anything they already contacted. Posters see open posts plus all of their own.
  async 'opportunities.list'(me) {
    return await sql`select o.id, o.poster_id, o.kind, o.title, o.company, o.location, o.setup, o.pay, o.description, o.link, o.expires_on::text, o.created_at,
        p.name poster_name, o.poster_id = ${me.id} mine, o.closed_at is null and o.expires_on >= ${today} and p.active as open, o.closed_at is not null closed,
        t.id thread_id, t.status my_status,
        case when o.poster_id = ${me.id} or ${me.role === 'admin'} then (select count(*)::int from referrals.threads x where x.opportunity_id = o.id and x.status is not null and x.status <> 'withdrawn') end applicants
      from referrals.opportunities o join referrals.people p on p.id = o.poster_id
      left join referrals.threads t on t.opportunity_id = o.id and t.student_id = ${me.id}
      where (o.closed_at is null and o.expires_on >= ${today} and p.active) or o.poster_id = ${me.id} or t.id is not null or ${me.role === 'admin'}
      order by o.created_at desc`
  },
  async 'opportunities.save'(me, i) {
    need(canPost(me))
    const v = {
      kind: oneOf(i.kind, KINDS, 'type'), title: text(i.title, 'Title', 150, true), company: text(i.company, 'Company', 150, true),
      location: text(i.location, 'Location', 150), setup: oneOf(i.setup ?? '', ['', 'onsite', 'hybrid', 'remote'], 'work setup'),
      pay: text(i.pay, 'Pay', 150), description: text(i.description, 'Description', 8000, true), link: link(i.link), expires_on: await expiry(i.expires_on),
    }
    if (i.id) {
      const [r] = await sql`update referrals.opportunities set ${sql(v)}, closed_at = null, updated_at = now() where id = ${uuid(i.id)} and poster_id = ${me.id} returning id`
      return r ?? missing()
    }
    const [r] = await sql`insert into referrals.opportunities ${sql({ ...v, poster_id: me.id })} returning id`
    later(sql`select id, email from referrals.people where role = 'student' and active and notify_posts and first_login_at is not null`,
      { subject: `New ${v.kind}: ${v.title} at ${v.company}`, lines: [`${me.name} posted a new ${v.kind}: ${v.title} at ${v.company}.`, `Open until ${v.expires_on}.`], path: `#/o/${r.id}`, button: 'See the details', bulk: true })
    return r
  },
  async 'opportunities.close'(me, i) {
    const [r] = await sql`update referrals.opportunities set closed_at = now() where id = ${uuid(i.id)} and (poster_id = ${me.id} or ${me.role === 'admin'}) returning id`
    return r ?? missing()
  },
  async 'opportunities.applicants'(me, i) {
    return await sql`select t.id thread_id, t.status, t.applied_at, p.id person_id, p.name, p.email, p.headline, p.link, p.vouch_note, p.cv_name, t.poster_id = ${me.id} mine
      from referrals.threads t join referrals.people p on p.id = t.student_id join referrals.opportunities o on o.id = t.opportunity_id
      where t.opportunity_id = ${uuid(i.id)} and t.status is not null and t.status <> 'withdrawn' and (o.poster_id = ${me.id} or ${me.role === 'admin'})
      order by t.applied_at`
  },
  // Asking and applying share one conversation. Applying also sets the status.
  async 'opportunities.contact'(me, i) {
    need(me.role === 'student')
    const body = text(i.body, 'Message', 5000, true)
    await throttle(me)
    const [o] = await sql`select o.id, o.poster_id from referrals.opportunities o join referrals.people p on p.id = o.poster_id
      where o.id = ${uuid(i.id)} and o.closed_at is null and o.expires_on >= ${today} and p.active`
    if (!o) no('This post is no longer open.')
    await sql`insert into referrals.threads (opportunity_id, student_id, poster_id) values (${o.id}, ${me.id}, ${o.poster_id}) on conflict (opportunity_id, student_id) do nothing`
    const [t] = await sql`select id from referrals.threads where opportunity_id = ${o.id} and student_id = ${me.id}`
    if (i.apply) {
      const [ok] = await sql`update referrals.threads set applied_at = now(), status = 'applied' where id = ${t.id} and (status is null or status = 'withdrawn') returning id`
      if (!ok) no('You have already applied for this one.')
    }
    await addMessage(me, t.id, body, i.apply ? 'application' : 'message')
    return { thread_id: t.id }
  },

  async 'seeks.list'(me) {
    const rows = await sql`select s.id, s.student_id, s.kind, s.title, s.location, s.availability, s.description, s.expires_on::text, s.created_at,
        s.student_id = ${me.id} mine, s.closed_at is null and s.expires_on >= ${today} as open, s.closed_at is not null closed,
        p.name, p.headline, p.link, p.cv_name, p.vouch_note, t.id thread_id
      from referrals.seeks s join referrals.people p on p.id = s.student_id
      left join referrals.threads t on t.seek_id = s.id and t.poster_id = ${me.id}
      where s.student_id = ${me.id} or (${canPost(me)} and p.active and s.closed_at is null and s.expires_on >= ${today})
      order by s.created_at desc`
    if (me.role === 'student') rows.forEach((r) => delete r.vouch_note)
    return rows
  },
  async 'seeks.save'(me, i) {
    need(me.role === 'student')
    const v = {
      kind: oneOf(i.kind, KINDS, 'type'), title: text(i.title, 'Title', 150, true), location: text(i.location, 'Location', 150),
      availability: text(i.availability, 'Availability', 150), description: text(i.description, 'Details', 5000, true), expires_on: await expiry(i.expires_on),
    }
    if (i.id) {
      const [r] = await sql`update referrals.seeks set ${sql(v)}, closed_at = null, updated_at = now() where id = ${uuid(i.id)} and student_id = ${me.id} returning id`
      return r ?? missing()
    }
    const [{ n }] = await sql`select count(*)::int n from referrals.seeks where student_id = ${me.id} and closed_at is null and expires_on >= ${today}`
    if (n >= 5) no('You already have 5 open posts. Close one first.')
    const [r] = await sql`insert into referrals.seeks ${sql({ ...v, student_id: me.id })} returning id`
    later(sql`select id, email from referrals.people where role <> 'student' and active and notify_posts and first_login_at is not null`,
      { subject: `${me.name} is looking for: ${v.title}`, lines: [`${me.name} is looking for: ${v.title} (${v.kind}).`, v.description], path: '#/seeking', button: 'See the post', bulk: true })
    return r
  },
  async 'seeks.close'(me, i) {
    const [r] = await sql`update referrals.seeks set closed_at = now() where id = ${uuid(i.id)} and (student_id = ${me.id} or ${me.role === 'admin'}) returning id`
    return r ?? missing()
  },
  async 'seeks.contact'(me, i) {
    need(canPost(me))
    const body = text(i.body, 'Message', 5000, true)
    await throttle(me)
    const [s] = await sql`select s.id, s.student_id from referrals.seeks s join referrals.people p on p.id = s.student_id
      where s.id = ${uuid(i.id)} and s.closed_at is null and s.expires_on >= ${today} and p.active`
    if (!s) no('This post is no longer open.')
    await sql`insert into referrals.threads (seek_id, student_id, poster_id) values (${s.id}, ${s.student_id}, ${me.id}) on conflict (seek_id, poster_id) do nothing`
    const [t] = await sql`select id from referrals.threads where seek_id = ${s.id} and poster_id = ${me.id}`
    await addMessage(me, t.id, body)
    return { thread_id: t.id }
  },

  async 'threads.list'(me) {
    return await sql`select t.id, t.status, t.last_at, t.opportunity_id, coalesce(o.title, s.title) title, o.company, p.name other_name, m.body last_body, m.sender_id = ${me.id} last_mine,
        m.sender_id <> ${me.id} and m.id > coalesce(r.message_id, 0) unread
      from referrals.threads t
      left join referrals.opportunities o on o.id = t.opportunity_id left join referrals.seeks s on s.id = t.seek_id
      join referrals.people p on p.id = case when t.student_id = ${me.id} then t.poster_id else t.student_id end
      left join referrals.reads r on r.thread_id = t.id and r.person_id = ${me.id}
      join lateral (select * from referrals.messages where thread_id = t.id order by id desc limit 1) m on true
      where t.student_id = ${me.id} or t.poster_id = ${me.id} order by t.last_at desc limit 300`
  },
  async 'threads.get'(me, i) {
    const t = await myThread(me, i.id)
    const iAmStudent = t.student_id === me.id
    const [info] = await sql`select coalesce(o.title, s.title) title, o.company from (select 1) x
      left join referrals.opportunities o on o.id = ${t.opportunity_id} left join referrals.seeks s on s.id = ${t.seek_id}`
    const [other] = await sql`select id, name, organization, headline, link, active, email, cv_name, vouch_note from referrals.people where id = ${iAmStudent ? t.poster_id : t.student_id}`
    // Students do not get the poster's address, or see that Joben wrote a note.
    if (iAmStudent) { delete other.email; delete other.vouch_note; delete other.cv_name }
    if (t.status === 'withdrawn') delete other.cv_name
    const messages = await sql`select id, sender_id = ${me.id} mine, kind, body, created_at from referrals.messages where thread_id = ${t.id} order by id`
    if (messages.length) {
      await sql`insert into referrals.reads values (${t.id}, ${me.id}, ${messages[messages.length - 1].id})
        on conflict (thread_id, person_id) do update set message_id = greatest(referrals.reads.message_id, excluded.message_id)`
    }
    return { id: t.id, status: t.status, opportunity_id: t.opportunity_id, student: iAmStudent, ...info, other, messages }
  },
  async 'threads.send'(me, i) {
    const body = text(i.body, 'Message', 5000, true)
    const t = await myThread(me, i.id)
    const [other] = await sql`select active from referrals.people where id = ${t.student_id === me.id ? t.poster_id : t.student_id}`
    if (!other.active) no('This person no longer has access, so they will not see new messages.')
    await throttle(me)
    await addMessage(me, t.id, body)
  },
  async 'threads.status'(me, i) {
    const t = await myThread(me, i.id)
    const student = t.student_id === me.id
    if (!t.status || t.status === 'withdrawn') no('There is no active application here.')
    const status = oneOf(i.status, student ? ['withdrawn'] : ['applied', 'shortlisted', 'accepted', 'declined'], 'status')
    if (status === t.status) return
    await sql`update referrals.threads set status = ${status} where id = ${t.id}`
    const label: Record<string, string> = { withdrawn: 'Withdrew the application', applied: 'Moved the application back to under review', shortlisted: 'Shortlisted the application', accepted: 'Accepted the application', declined: 'Declined the application' }
    await addMessage(me, t.id, label[status], 'status')
  },

  // ── Admin ──
  async 'people.list'(me) {
    need(me.role === 'admin')
    const people = await sql`select p.id, p.email, p.name, p.role, p.active, p.vouch_note, p.organization, p.first_login_at, p.last_seen_at,
        (select count(*)::int from referrals.opportunities o where o.poster_id = p.id) posts,
        (select count(*)::int from referrals.threads t where t.student_id = p.id and t.status is not null) applications
      from referrals.people p order by p.created_at desc`
    const [settings] = await sql`select student_invite_only, mail_enabled from referrals.settings`
    return { people, settings }
  },
  async 'people.invite'(me, i) {
    need(me.role === 'admin')
    const role = oneOf(i.role, ['poster', 'student'], 'role')
    const note = text(i.vouch_note, 'Note', 1000)
    const emails = [...new Set(text(i.emails, 'Email', 20000, true).toLowerCase().split(/[\s,;<>]+/).filter((e) => e.includes('@')))]
    if (!emails.length) no('Enter at least one email address.')
    if (emails.length > 200) no('Invite up to 200 people at a time.')
    const bad = emails.find((e) => e.length > 254 || !/^[^@\s"'()]+@[^@\s"'()]+\.[^@\s"'()]+$/.test(e))
    if (bad) no(`${bad} is not a valid email address.`)
    const added = await sql`insert into referrals.people ${sql(emails.map((email) => ({ email, role, vouch_note: note, invited_by: me.id })))}
      on conflict (email) do nothing returning id, email`
    if (added.length) {
      later(Promise.resolve(added), {
        subject: `${me.name || 'Joben'} invited you to a referral board`,
        lines: [role === 'poster' ? `${me.name} invited you to post jobs and internships for students they vouch for.` : `${me.name} invited you to a private board of jobs and internships.`, 'Sign in with this email address, using Google or a code we email you.'],
        path: '', button: 'Open the board',
      })
    }
    return { added: added.map((a) => a.email), skipped: emails.filter((e) => !added.some((a) => a.email === e)) }
  },
  async 'people.update'(me, i) {
    need(me.role === 'admin')
    const id = uuid(i.id)
    if (id === me.id) no('You cannot change your own access.')
    const [r] = await sql`update referrals.people set active = ${!!i.active}, vouch_note = ${text(i.vouch_note, 'Note', 1000)} where id = ${id} and role <> 'admin' returning id`
    if (!r) missing()
    if (!i.active) await sql`delete from referrals.sessions where person_id = ${id}`
  },
  // Also deletes the person's posts, applications and conversations.
  async 'people.delete'(me, i) {
    need(me.role === 'admin')
    const [r] = await sql`delete from referrals.people where id = ${uuid(i.id)} and role <> 'admin' returning id`
    if (!r) missing()
  },
  async 'settings.save'(me, i) {
    need(me.role === 'admin')
    await sql`update referrals.settings set student_invite_only = ${i.student_invite_only !== false}`
  },
}

export async function handle(req: Request): Promise<Response> {
  const origin = req.headers.get('origin') ?? ''
  const headers = {
    'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Origin',
  }
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body ?? {}), { status, headers })
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (req.method !== 'POST') return reply({ error: 'Not found' }, 405)
  try {
    const input = await req.json().catch(() => no('Bad request'))
    const action = String(input?.action ?? '')
    if (action === 'config') {
      const [c] = await sql`select google_client_id from referrals.settings`
      return reply(c)
    }
    if (action === 'mailer') return reply(await mailer(input))
    if (action === 'code.request') return reply(await requestCode(req, input))
    if (action === 'code.login') return reply(await codeLogin(input))
    if (action === 'login') return reply(await login(input))
    if (!Object.hasOwn(actions, action)) no('Unknown action', 404)
    return reply(await actions[action](await whoami(req), input))
  } catch (e) {
    if (e instanceof Fail) return reply({ error: e.message }, e.status)
    console.error(e)
    return reply({ error: 'Something went wrong. Please try again.' }, 500)
  }
}

Deno.serve({ port: Number(Deno.env.get('PORT') ?? 8000) }, handle)
