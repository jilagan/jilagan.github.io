const LOCAL = location.hostname === 'localhost'
const API = LOCAL ? 'http://localhost:8787' : 'https://sdezvgwldlojltmbawil.supabase.co/functions/v1/referrals'
const KEY = 'referrals.session'
const KIND = { job: 'Job', internship: 'Internship', project: 'Project' }
const SETUP = { '': 'Not stated', onsite: 'On-site', hybrid: 'Hybrid', remote: 'Remote' }
const STATUS = { applied: 'Under review', shortlisted: 'Shortlisted', accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn' }

const app = document.getElementById('app')
let me = null
let turn = 0 // guards against a slow page overwriting a newer one

// ── Helpers ──
// All user text goes in as text nodes, never as HTML.
function h(tag, props, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === false || v == null) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'value') el.value = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...kids.flat(9).filter((k) => k != null && k !== false && k !== ''))
  return el
}
async function call(action, input = {}) {
  const token = localStorage.getItem(KEY)
  let res
  try {
    res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }, body: JSON.stringify({ ...input, action }) })
  } catch { throw new Error('No connection. Check your internet and try again.') }
  const out = await res.json().catch(() => ({ error: 'Something went wrong. Please try again.' }))
  if (res.status === 401 && !action.endsWith('login')) { localStorage.removeItem(KEY); me = null; signIn(out.error); throw new Error('signed-out') }
  if (!res.ok) throw new Error(out.error)
  return out
}
let toastTimer
function toast(msg) {
  document.getElementById('toast').textContent = msg
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { document.getElementById('toast').textContent = '' }, 4500)
}
const oops = (e) => { if (e.message !== 'signed-out') toast(e.message) }
const btn = (label, fn, cls = '') => h('button', { type: 'button', class: cls, onclick: async (e) => {
  const b = e.currentTarget
  b.disabled = true
  try { await fn() } catch (err) { oops(err) } finally { b.disabled = false }
} }, label)
const fdate = (s) => new Date(s.length === 10 ? s + 'T00:00:00' : s).toLocaleDateString('en-PH', { day: 'numeric', month: 'short', year: 'numeric' })
const ftime = (s) => new Date(s).toLocaleString('en-PH', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
const dots = (...parts) => parts.filter(Boolean).join(' · ')
const ext = (url, label) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, label ?? url)
const inDays = (n) => { const d = new Date(Date.now() + n * 864e5); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10) }
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash }
const withNote = (note) => note ? h('p', { class: 'note' }, h('strong', {}, 'Note from Joben: '), note) : null

function form(fields, submit, save, cancel) {
  const error = h('p', { class: 'error', role: 'alert' })
  const ok = h('button', { class: 'primary' }, submit)
  return h('form', { onsubmit: async (e) => {
    e.preventDefault()
    error.textContent = ''
    ok.disabled = true
    const f = e.target
    const values = Object.fromEntries([...f.elements].filter((x) => x.name).map((x) => [x.name, x.type === 'checkbox' ? x.checked : x.value]))
    try { await save(values, f) } catch (err) { if (err.message !== 'signed-out') error.textContent = err.message } finally { ok.disabled = false }
  } }, fields, error, h('div', { class: 'row' }, ok, cancel && h('button', { type: 'button', onclick: cancel }, 'Cancel')))
}
const field = (label, name, value = '', o = {}) => h('label', {}, label, o.hint && h('small', {}, o.hint),
  h(o.rows ? 'textarea' : 'input', { name, value, required: o.required, maxlength: o.max ?? 150, type: o.rows ? null : o.type ?? 'text', rows: o.rows, min: o.min, placeholder: o.placeholder, autocomplete: 'off' }))
const pick = (label, name, options, value) => h('label', {}, label, h('select', { name }, Object.entries(options).map(([v, t]) => h('option', { value: v, selected: v === value }, t))))
const check = (label, name, on) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name, checked: on }), label)

function modal(title, body) {
  const d = h('dialog', { onclose: () => d.remove() }, h('h2', {}, title), typeof body === 'function' ? body(() => d.close()) : body)
  document.body.append(d)
  d.showModal()
}
const confirmBox = (title, text, action, fn) => modal(title, (close) => [h('p', {}, text), h('div', { class: 'row', style: 'margin-top:1.25rem' },
  btn(action, async () => { await fn(); close() }, 'primary'), h('button', { type: 'button', onclick: close }, 'Cancel'))])

async function openCv(personId) {
  const { name, data } = await call('cv.get', { person_id: personId })
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'application/pdf' }))
  h('a', { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 6e4)
}

// ── Frame and routes ──
function show(...content) {
  const here = location.hash.split('/')[1] || 'opportunities'
  const tab = (path, label, n) => h('a', { href: '#/' + path, 'aria-current': [path, { opportunities: 'o', messages: 't' }[path]].includes(here) && 'page' }, label, n ? h('span', { class: 'count' }, String(n)) : null)
  app.replaceChildren(
    h('header', {}, h('div', { class: 'bar' }, h('a', { class: 'brand', href: '#/opportunities' }, 'Referrals'),
      h('nav', { 'aria-label': 'Main' }, tab('opportunities', 'Opportunities'), tab('seeking', me.role === 'student' ? 'Requests' : 'Students looking'), tab('messages', 'Messages', me.unread), me.role === 'admin' && tab('people', 'People'), tab('profile', 'Profile')))),
    h('main', {}, content))
}
const routes = { opportunities, o: opportunity, post, seeking, seek, messages, t: thread, people, profile }
async function route() {
  if (!me) return
  const n = ++turn
  const [, name = 'opportunities', id] = location.hash.split('/')
  try {
    const page = await (routes[name] ?? opportunities)(id)
    if (n !== turn || !me) return
    show(page)
    scrollTo(0, name === 't' ? document.body.scrollHeight : 0)
  } catch (e) {
    if (n === turn && e.message !== 'signed-out') show(h('p', { class: 'empty' }, e.message))
  }
}

// ── Sign in ──
// Some schools and companies, Ateneo included, block Google sign-in for outside apps.
function codeForm() {
  const box = h('div')
  const askEmail = () => box.replaceChildren(h('h2', { style: 'margin-bottom:.25rem' }, 'Or get a code by email'), h('p', { class: 'meta', style: 'margin-bottom:.75rem' }, 'Use this for Ateneo accounts, or if Google says access is blocked.'),
    form([h('label', {}, 'Invited email address', h('input', { type: 'email', name: 'email', required: true, maxlength: 254, autocomplete: 'email' }))], 'Email me a code', async ({ email }) => { await call('code.request', { email }); askCode(email.trim()) }))
  const askCode = (email) => {
    const note = h('span')
    box.replaceChildren(h('h2', { style: 'margin-bottom:.25rem' }, 'Enter your code'), h('p', { class: 'meta', style: 'margin-bottom:.75rem' }, `If ${email} was invited, a 6-digit code will arrive within five minutes. If nothing comes, check your spam folder, then make sure this is the exact address that was invited.`),
      form([h('label', {}, 'Code', h('input', { name: 'code', required: true, inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 10 }))], 'Sign in', async ({ code }) => { localStorage.setItem(KEY, (await call('code.login', { email, code })).token); await start() }, askEmail),
      h('p', { class: 'meta', role: 'status', style: 'margin-top:.75rem' }, btn('Send a new code', async () => { await call('code.request', { email }); note.textContent = ' Requested. Only the newest code works.' }), note))
    box.querySelector('input').focus()
  }
  askEmail()
  return box
}
async function signIn(message = '') {
  const error = h('p', { class: 'error', role: 'alert' }, message)
  const slot = h('div', { id: 'gbtn' })
  app.replaceChildren(h('div', { class: 'signin' }, h('h1', {}, 'Referrals'),
    h('p', {}, 'A private board where people in industry post jobs and internships for students Joben vouches for.'),
    slot, codeForm(), h('p', { class: 'meta' }, 'Access is by invitation. Use the address that was invited.'), error, h('p', { class: 'meta' }, h('a', { href: 'privacy.html' }, 'Privacy'))))
  try {
    const { google_client_id } = await call('config')
    if (!google_client_id) { error.textContent = 'Google sign-in is not set up yet.'; return }
    await new Promise((ok, bad) => {
      if (window.google?.accounts) return ok()
      document.head.append(h('script', { src: 'https://accounts.google.com/gsi/client', onload: ok, onerror: () => bad(new Error('Google sign-in could not load. If you opened this inside Messenger or another app, open it in Chrome or Safari.')) }))
    })
    google.accounts.id.initialize({ client_id: google_client_id, callback: async ({ credential }) => {
      error.textContent = ''
      try { localStorage.setItem(KEY, (await call('login', { credential })).token); await start() } catch (e) { error.textContent = e.message }
    } })
    google.accounts.id.renderButton(slot, { theme: 'outline', size: 'large', text: 'continue_with', width: 280 })
  } catch (e) { error.textContent = e.message }
}

// ── Opportunities ──
const oppMeta = (o) => [h('span', { class: 'tag' }, KIND[o.kind]), ' · ', dots(o.company, o.location, o.setup && SETUP[o.setup], o.pay)]
const oppState = (o) => o.closed ? 'Closed' : o.open ? `Open until ${fdate(o.expires_on)}` : `Expired ${fdate(o.expires_on)}`

function filterable(items, words, render, emptyText) {
  const q = h('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search' })
  const k = h('select', { 'aria-label': 'Type' }, h('option', { value: '' }, 'All types'), Object.entries(KIND).map(([v, t]) => h('option', { value: v }, t)))
  const out = h('div')
  const draw = () => {
    const hits = items.filter((x) => (!k.value || x.kind === k.value) && words(x).toLowerCase().includes(q.value.trim().toLowerCase()))
    out.replaceChildren(hits.length ? h('ul', { class: 'list' }, hits.map((x) => h('li', {}, render(x)))) : h('p', { class: 'empty' }, items.length ? 'Nothing matches your search.' : emptyText))
  }
  q.addEventListener('input', draw)
  k.addEventListener('change', draw)
  draw()
  return [items.length > 4 && h('div', { class: 'filters' }, q, k), out]
}

async function opportunities() {
  const all = await call('opportunities.list')
  const student = me.role === 'student'
  const card = (o) => [h('h3', {}, h('a', { href: '#/o/' + o.id }, o.title)), h('p', { class: 'meta' }, oppMeta(o)),
    h('p', { class: 'meta' }, dots(oppState(o), `Posted by ${o.mine ? 'you' : o.poster_name}`, o.applicants != null && `${o.applicants} applicant${o.applicants === 1 ? '' : 's'}`), o.my_status && [' · ', h('span', { class: 'good' }, STATUS[o.my_status])])]
  const words = (o) => dots(o.title, o.company, o.location, o.description)
  const mine = all.filter((o) => o.mine)
  const rest = all.filter((o) => !o.mine)
  const open = rest.filter((o) => o.open)
  const past = rest.filter((o) => !o.open)
  return [
    h('div', { class: 'head' }, h('h1', {}, 'Opportunities'), !student && h('a', { class: 'btn primary', href: '#/post' }, 'Post an opportunity')),
    mine.length > 0 && h('section', {}, h('h2', { style: 'margin-bottom:.75rem' }, 'Your posts'), h('ul', { class: 'list' }, mine.map((o) => h('li', {}, card(o))))),
    h('section', { class: mine.length ? 'section' : '' }, mine.length > 0 && h('h2', {}, 'From others'),
      filterable(open, words, card, student ? 'No open posts right now. You can say what you are looking for under Requests.' : mine.length ? 'No open posts from others.' : 'No posts yet. Post a job or internship and the students will see it here.')),
    past.length > 0 && h('section', { class: 'section' }, h('h2', {}, student ? 'Closed posts you contacted' : 'Closed posts'), h('ul', { class: 'list' }, past.map((o) => h('li', {}, card(o))))),
  ]
}

async function opportunity(id) {
  const o = (await call('opportunities.list')).find((x) => x.id === id)
  if (!o) throw new Error('This post does not exist or is no longer open.')
  const owner = o.mine || me.role === 'admin'
  const applicants = owner ? await call('opportunities.applicants', { id }) : []
  const contact = (apply) => modal(apply ? `Apply: ${o.title}` : `Ask about ${o.title}`, (close) => [
    apply && h('p', { class: 'note' }, me.cv_name ? `Your CV (${me.cv_name}) and profile will be shared with ${o.poster_name}.` : ['You have not added a CV. ', h('a', { href: '#/profile', onclick: close }, 'Add one in your profile'), ' or apply without it.']),
    form([field(apply ? 'Why are you a good fit?' : 'Your question', 'body', '', { rows: 6, max: 5000, required: true })], apply ? 'Send application' : 'Send question', async (v) => {
      const { thread_id } = await call('opportunities.contact', { id, apply, body: v.body })
      close()
      toast(apply ? 'Application sent.' : 'Question sent.')
      go('#/t/' + thread_id)
    }, close)])
  const applied = o.my_status && o.my_status !== 'withdrawn'
  return [
    h('p', { style: 'margin-bottom:1rem' }, h('a', { href: '#/opportunities' }, 'All opportunities')),
    h('h1', {}, o.title), h('p', { class: 'meta', style: 'margin-top:.4rem' }, oppMeta(o)),
    h('p', { class: 'meta' }, dots(oppState(o), `Posted by ${o.mine ? 'you' : o.poster_name}`)),
    h('p', { class: 'body' }, o.description), o.link && h('p', { style: 'margin-bottom:1.25rem' }, ext(o.link)),
    me.role === 'student' && h('div', { class: 'row' },
      o.open && !applied && btn('Apply', () => contact(true), 'primary'),
      o.thread_id ? h('a', { class: 'btn', href: '#/t/' + o.thread_id }, applied ? `Open your application (${STATUS[o.my_status].toLowerCase()})` : 'Open your conversation') : o.open && btn('Ask about the role', () => contact(false))),
    owner && h('div', { class: 'row' }, o.mine && h('a', { class: 'btn', href: '#/post/' + id }, o.open ? 'Edit' : 'Edit and reopen'),
      !o.closed && btn('Close this post', () => confirmBox('Close this post?', 'Students will no longer see it. Existing applications and conversations stay open.', 'Close post', async () => { await call('opportunities.close', { id }); toast('Post closed.'); route() }))),
    owner && h('section', { class: 'section' }, h('h2', {}, `Applicants (${applicants.length})`), applicants.length ? h('ul', { class: 'list' }, applicants.map((a) => h('li', {},
      h('h3', {}, a.mine ? h('a', { href: '#/t/' + a.thread_id }, a.name || a.email) : a.name || a.email),
      h('p', { class: 'meta' }, dots(a.headline, a.email, `Applied ${fdate(a.applied_at)}`, STATUS[a.status])), withNote(a.vouch_note),
      h('div', { class: 'row' }, a.cv_name && btn('Download CV', () => openCv(a.person_id), 'plain'), a.link && ext(a.link, 'Profile link'))))) : h('p', { class: 'empty', style: 'padding-top:0' }, 'No applications yet.')),
  ]
}

async function post(id) {
  const o = id ? (await call('opportunities.list')).find((x) => x.id === id && x.mine) : { kind: 'job', company: me.organization }
  if (!o) throw new Error('This post does not exist.')
  const back = id ? '#/o/' + id : '#/opportunities'
  return [h('div', { class: 'head' }, h('h1', {}, id ? 'Edit post' : 'Post an opportunity')), form([
    pick('Type', 'kind', KIND, o.kind),
    field('Title', 'title', o.title, { required: true, placeholder: 'Junior product analyst' }),
    h('div', { class: 'two' }, field('Company', 'company', o.company, { required: true }), field('Location', 'location', o.location)),
    h('div', { class: 'two' }, pick('Work setup', 'setup', SETUP, o.setup), field('Pay or allowance', 'pay', o.pay)),
    field('Description', 'description', o.description, { rows: 10, max: 8000, required: true, hint: 'What the work is, who fits, when it starts.' }),
    field('Link', 'link', o.link, { max: 500, hint: 'Optional. A job page or company site.' }),
    field('Expires on', 'expires_on', id && o.open ? o.expires_on : inDays(30), { type: 'date', required: true, min: inDays(0), hint: 'Students stop seeing the post after this date.' }),
  ], id ? 'Save' : 'Post', async (v) => { const r = await call('opportunities.save', { ...v, id }); toast(id ? 'Saved.' : 'Posted.'); go('#/o/' + r.id) }, () => go(back))]
}

// ── Students looking ──
async function seeking() {
  const all = await call('seeks.list')
  if (me.role === 'student') {
    return [h('div', { class: 'head' }, h('h1', {}, 'My requests'), h('a', { class: 'btn primary', href: '#/seek' }, 'Say what you are looking for')),
      all.length ? h('ul', { class: 'list' }, all.map((s) => h('li', {}, h('h3', {}, s.title),
        h('p', { class: 'meta' }, h('span', { class: 'tag' }, KIND[s.kind]), ' · ', dots(s.location, s.availability, oppState(s))), h('p', { class: 'body' }, s.description),
        h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/seek/' + s.id }, s.open ? 'Edit' : 'Edit and repost'),
          !s.closed && btn('Close', async () => { await call('seeks.close', { id: s.id }); toast('Closed.'); route() })))))
        : h('p', { class: 'empty' }, 'Describe the job or internship you want. Everyone who posts here will see it with your name, profile and CV, and can message you.')]
  }
  const contact = (s) => modal(`Message ${s.name}`, (close) => form([field('Message', 'body', '', { rows: 6, max: 5000, required: true })], 'Send', async (v) => {
    const { thread_id } = await call('seeks.contact', { id: s.id, body: v.body })
    close(); toast('Message sent.'); go('#/t/' + thread_id)
  }, close))
  return [h('div', { class: 'head' }, h('h1', {}, 'Students looking')), filterable(all, (s) => dots(s.title, s.name, s.headline, s.location, s.description), (s) => [
    h('h3', {}, s.title), h('p', { class: 'meta' }, h('span', { class: 'tag' }, KIND[s.kind]), ' · ', dots(s.name, s.headline, s.location, s.availability, oppState(s))),
    h('p', { class: 'body' }, s.description), withNote(s.vouch_note),
    h('div', { class: 'row' }, s.thread_id ? h('a', { class: 'btn', href: '#/t/' + s.thread_id }, 'Open conversation') : btn('Message', () => contact(s), 'primary'),
      s.cv_name && btn('Download CV', () => openCv(s.student_id)), s.link && ext(s.link, 'Profile link'),
      me.role === 'admin' && btn('Close this request', () => confirmBox('Close this request?', 'It will no longer be shown to people who post here.', 'Close request', async () => { await call('seeks.close', { id: s.id }); route() })))],
  'No students have posted what they are looking for yet.')]
}
async function seek(id) {
  const s = id ? (await call('seeks.list')).find((x) => x.id === id && x.mine) : { kind: 'job' }
  if (!s || me.role !== 'student') throw new Error('This request does not exist.')
  return [h('div', { class: 'head' }, h('h1', {}, id ? 'Edit request' : 'What are you looking for?')), form([
    pick('Type', 'kind', KIND, s.kind), field('In one line', 'title', s.title, { required: true, placeholder: 'Product or data role at a startup' }),
    h('div', { class: 'two' }, field('Location', 'location', s.location, { placeholder: 'Metro Manila or remote' }), field('Availability', 'availability', s.availability, { placeholder: 'From June, full-time' })),
    field('Details', 'description', s.description, { rows: 8, max: 5000, required: true, hint: 'Your skills, what you have done, and what you want to learn.' }),
    field('Expires on', 'expires_on', id && s.open ? s.expires_on : inDays(60), { type: 'date', required: true, min: inDays(0) }),
  ], id ? 'Save' : 'Post', async (v) => { await call('seeks.save', { ...v, id }); toast(id ? 'Saved.' : 'Posted.'); go('#/seeking') }, () => go('#/seeking'))]
}

// ── Messages ──
async function messages() {
  const all = await call('threads.list')
  me.unread = all.filter((t) => t.unread).length
  return [h('div', { class: 'head' }, h('h1', {}, 'Messages')), all.length ? h('ul', { class: 'list' }, all.map((t) => h('li', {},
    h('h3', {}, h('a', { href: '#/t/' + t.id }, t.other_name || 'Unnamed'), t.unread && h('span', { class: 'count' }, 'New')),
    h('p', { class: 'meta' }, dots(t.title, t.company, STATUS[t.status], ftime(t.last_at))),
    h('p', { class: 'meta' }, (t.last_mine ? 'You: ' : '') + (t.last_body.length > 120 ? t.last_body.slice(0, 120) + '…' : t.last_body)))))
    : h('p', { class: 'empty' }, 'No conversations yet. Applications and questions appear here.')]
}
async function thread(id) {
  const t = await call('threads.get', { id })
  me.unread = (await call('me')).unread
  const set = (status) => async () => { await call('threads.status', { id, status }); toast('Updated.'); await route() }
  const live = t.status && t.status !== 'withdrawn'
  return [
    h('p', { style: 'margin-bottom:1rem' }, h('a', { href: '#/messages' }, 'All messages')),
    h('h1', {}, t.other.name || 'Unnamed'),
    h('p', { class: 'meta' }, dots(t.other.organization, t.other.headline, t.other.email)),
    h('p', { class: 'meta' }, 'About ', t.opportunity_id ? h('a', { href: '#/o/' + t.opportunity_id }, dots(t.title, t.company)) : t.title, t.status && [' · ', h('span', { class: t.status === 'declined' ? 'bad' : 'good' }, STATUS[t.status])]),
    withNote(t.other.vouch_note),
    h('div', { class: 'row', style: 'margin-top:.75rem' }, t.other.cv_name && btn('Download CV', () => openCv(t.other.id)), t.other.link && ext(t.other.link, 'Profile link'),
      live && !t.student && [t.status !== 'shortlisted' && btn('Shortlist', set('shortlisted')), t.status !== 'accepted' && btn('Accept', set('accepted')), t.status !== 'declined' && btn('Decline', set('declined'))],
      live && t.student && btn('Withdraw application', () => confirmBox('Withdraw your application?', 'The poster will be told and will no longer see your CV here.', 'Withdraw', set('withdrawn')))),
    h('ol', { class: 'chat' }, t.messages.map((m) => m.kind === 'status' ? h('li', { class: 'status' }, `${m.body} · ${ftime(m.created_at)}`)
      : h('li', { class: m.mine ? 'mine' : '' }, h('div', { class: 'bubble' }, m.body), h('p', { class: 'meta' }, dots(m.kind === 'application' && 'Application', ftime(m.created_at)))))),
    t.other.active ? form([field('Message', 'body', '', { rows: 3, max: 5000, required: true })], 'Send', async (v) => { await call('threads.send', { id, body: v.body }); await route() })
      : h('p', { class: 'meta' }, 'This person no longer has access to the board.'),
  ]
}

// ── Profile ──
async function profile() {
  me = await call('me')
  const student = me.role === 'student'
  const file = h('input', { type: 'file', accept: 'application/pdf,.pdf', 'aria-label': 'CV as PDF', onchange: async () => {
    const f = file.files[0]
    if (!f) return
    try {
      if (f.size > 4 * 1024 * 1024) throw new Error('The CV must be a PDF of 4 MB or less.')
      const data = await new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => bad(new Error('That file could not be read.')); r.readAsDataURL(f) })
      await call('cv.save', { name: f.name, data })
      toast('CV saved.')
      route()
    } catch (e) { file.value = ''; oops(e) }
  } })
  return [
    h('div', { class: 'head' }, h('h1', {}, 'Profile'), btn('Sign out', async () => { await call('logout'); localStorage.removeItem(KEY); me = null; history.replaceState(null, '', location.pathname); window.google?.accounts.id.disableAutoSelect(); signIn() })),
    h('p', { class: 'meta', style: 'margin-bottom:1.5rem' }, `Signed in as ${me.email}`),
    student && h('section', { style: 'margin-bottom:2rem' }, h('h2', { style: 'margin-bottom:.5rem' }, 'CV'),
      h('p', { class: 'meta', style: 'margin-bottom:.6rem' }, 'Joben sees your CV. So does a poster when you apply to them, and every poster while you have an open request.'),
      me.cv_name && h('div', { class: 'row', style: 'margin-bottom:.6rem' }, btn(me.cv_name, () => openCv(me.id), 'plain'), btn('Remove', async () => { await call('cv.save', {}); toast('CV removed.'); route() })), file),
    form([
      field('Name', 'name', me.name, { required: true, max: 200 }),
      student ? field('Course and year, or current status', 'headline', me.headline, { max: 200, placeholder: 'BS ITE, graduating 2027' }) : field('Job title', 'headline', me.headline, { max: 200 }),
      field(student ? 'School' : 'Company', 'organization', me.organization, { max: 200 }),
      field('LinkedIn or portfolio link', 'link', me.link, { max: 500 }),
      me.mail_enabled && check(student ? 'Email me when a new opportunity is posted' : 'Email me when a student posts what they are looking for', 'notify_posts', me.notify_posts),
      me.mail_enabled && check('Email me about applications and messages', 'notify_messages', me.notify_messages),
    ], 'Save profile', async (v) => { await call('profile.save', { notify_posts: me.notify_posts, notify_messages: me.notify_messages, ...v, bio: me.bio }); me = await call('me'); toast('Profile saved.') }),
  ]
}

// ── People (admin) ──
async function people() {
  const { people: all, settings } = await call('people.list')
  const invite = form([
    pick('Invite as', 'role', { student: 'Student, can apply and ask', poster: 'Friend in industry, can post' }),
    field('Email addresses', 'emails', '', { rows: 3, max: 20000, required: true, hint: 'One or many, separated by commas or lines. People can sign in with Google or with a code sent to this address.' }),
    field('Your note about them', 'vouch_note', '', { rows: 2, max: 1000, hint: 'Optional. For students, posters see this and the student does not.' }),
  ], 'Give access', async (v) => {
    const r = await call('people.invite', v)
    toast(dots(r.added.length && `${r.added.length} added${settings.mail_enabled ? ' and emailed' : ''}`, r.skipped.length && `${r.skipped.length} already on the list`))
    if (r.added.length && !settings.mail_enabled) invited(r.added, v.role)
    await route()
  })
  const row = (p) => h('li', {}, h('h3', {}, p.name || p.email), h('p', { class: 'meta' }, dots(p.name && p.email, p.organization, p.role === 'admin' ? 'Admin' : p.role === 'poster' ? 'Friend in industry' : 'Student',
    !p.active ? 'Access removed' : p.first_login_at ? `Last here ${fdate(p.last_seen_at ?? p.first_login_at)}` : 'Has not signed in yet', p.posts && `${p.posts} posted`, p.applications && `${p.applications} applied`)),
  p.vouch_note && h('p', { class: 'note' }, p.vouch_note),
  p.role !== 'admin' && h('div', { class: 'row' }, btn('Edit note', () => modal(`Note about ${p.name || p.email}`, (close) => form([field('Note', 'vouch_note', p.vouch_note, { rows: 4, max: 1000 })], 'Save', async (v) => { await call('people.update', { id: p.id, active: p.active, vouch_note: v.vouch_note }); close(); route() }, close)), 'plain'),
    p.active ? btn('Remove access', () => confirmBox('Remove access?', `${p.name || p.email} will be signed out and their posts hidden. You can restore access later.`, 'Remove access', async () => { await call('people.update', { ...p, active: false }); route() }), 'plain')
      : btn('Restore access', async () => { await call('people.update', { ...p, active: true }); route() }, 'plain'),
    btn('Delete', () => confirmBox(`Delete ${p.name || p.email}?`, 'This deletes the account with its posts, applications and conversations. It cannot be undone.', 'Delete', async () => { await call('people.delete', { id: p.id }); toast('Deleted.'); route() }), 'plain')))
  return [h('div', { class: 'head' }, h('h1', {}, 'People')), invite,
    h('section', { class: 'section' }, h('h2', {}, 'Who can join as a student'), h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: settings.student_invite_only, onchange: async (e) => {
      const box = e.target
      try { await call('settings.save', { student_invite_only: box.checked }); toast(box.checked ? 'Students now need an invitation.' : 'Anyone with a Google account can now join as a student.') } catch (err) { box.checked = !box.checked; oops(err) }
    } }), 'Only students I invite')),
    h('section', { class: 'section' }, h('h2', {}, `On the list (${all.length})`), h('ul', { class: 'list' }, all.map(row)))]
}
// While app email is off, invitations go out from the admin's own Gmail, prefilled.
function invited(emails, role) {
  const url = location.origin + location.pathname
  const body = `Hi,\n\nI have given you access to my private referral board for jobs and internships. ${role === 'poster' ? 'You can post openings, set when they expire, and message students I vouch for.' : 'You can apply to openings, ask about the role, and post what you are looking for.'}\n\nSign in with this email address, using Google or a code sent to you:\n${url}\n`
  const q = new URLSearchParams({ view: 'cm', fs: '1', bcc: emails.join(','), su: 'Your access to my referral board', body })
  modal('Tell them they have access', (close) => [h('p', {}, `${emails.length === 1 ? emails[0] + ' is' : emails.length + ' people are'} on the list. The email below is already written.`),
    h('div', { class: 'row', style: 'margin-top:1.25rem' }, h('a', { class: 'btn primary', href: 'https://mail.google.com/mail/?' + q, target: '_blank', rel: 'noopener', onclick: () => setTimeout(close) }, 'Open in Gmail'), h('button', { type: 'button', onclick: close }, 'Done'))])
}

// ── Start ──
async function start() {
  if (!localStorage.getItem(KEY)) return signIn()
  try { me = await call('me') } catch (e) { if (e.message !== 'signed-out') app.replaceChildren(h('p', { class: 'loading' }, e.message)); return }
  if (!location.hash && me.role === 'student' && !me.headline) location.hash = '#/profile'
  await route()
}
addEventListener('hashchange', () => { document.querySelectorAll('dialog').forEach((d) => d.close()); route() })
start()
