// Compiles a paper for a project member.
// Main engine: the compile worker on Joben's Mac mini (TeX Live + latexmk), which
// long-polls papers-worker for jobs. If no worker picks the job up within a few
// seconds, the public LaTeX-On-HTTP service is used as a backup.
// The PDF is stored at papers/<project>/output/output.pdf; the response is JSON.
import { createClient } from 'npm:@supabase/supabase-js@2'

function envKey(multi: string, legacy: string): string {
  try { const k = JSON.parse(Deno.env.get(multi) ?? '{}').default; if (k) return k as string } catch { /* fall back */ }
  return Deno.env.get(legacy) ?? ''
}
const URL_ = Deno.env.get('SUPABASE_URL')!
const db = createClient(URL_, envKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const publicKey = envKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY')
const BACKUP_URL = 'https://latex.ytotech.com/builds/sync'
const ORIGINS = ['https://jobenilagan.com', 'https://jilagan.github.io', 'http://localhost:5173']
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function b64(u: Uint8Array): string {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}

async function backup(pid: string, project: { main_file: string; compiler: string }) {
  const { data: files } = await db.from('papers_files').select('id, path, kind, content').eq('project_id', pid)
  const resources: Record<string, unknown>[] = []
  for (const f of files ?? []) {
    if (f.kind === 'text') resources.push(f.path === project.main_file ? { main: true, path: f.path, content: f.content ?? '' } : { path: f.path, content: f.content ?? '' })
    else {
      const { data } = await db.storage.from('papers').download(`${pid}/files/${f.id}`)
      if (data) resources.push({ path: f.path, file: b64(new Uint8Array(await data.arrayBuffer())) })
    }
  }
  const res = await fetch(BACKUP_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ compiler: project.compiler, resources, options: { compiler: { bibliography: true, halt_on_error: false } } }),
    signal: AbortSignal.timeout(120_000),
  })
  if (res.ok && (res.headers.get('content-type') ?? '').includes('pdf')) {
    await db.storage.from('papers').upload(`${pid}/output/output.pdf`, new Uint8Array(await res.arrayBuffer()), { upsert: true, contentType: 'application/pdf', cacheControl: '0' })
    return { ok: true, log: '', engine: 'backup' }
  }
  const text = await res.text()
  if (res.status === 429) return { ok: false, error: 'The backup compile service is busy and the Mac mini compiler is offline. Try again in a minute.', log: '', engine: 'backup' }
  let log = text
  try { const j = JSON.parse(text); log = typeof j.logs === 'string' ? j.logs : JSON.stringify(j.logs ?? j, null, 1) } catch { /* text */ }
  return { ok: false, error: 'LaTeX could not build the PDF', log: log.slice(-200_000), engine: 'backup' }
}

Deno.serve(async (req) => {
  const o = req.headers.get('origin') ?? ''
  const h = {
    'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin', 'Content-Type': 'application/json',
  }
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h })
  const reply = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: h })
  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return reply({ ok: false, error: 'Sign in first' }, 401)
  const user = createClient(URL_, publicKey, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
  let body: { project_id?: string }
  try { body = await req.json() } catch { return reply({ ok: false, error: 'Bad request' }, 400) }
  const pid = body.project_id ?? ''
  const { data: role } = await user.rpc('papers_role', { p: pid })
  if (!role) return reply({ ok: false, error: 'Not a member of this project' }, 403)
  const { data: project } = await db.from('papers_projects').select('main_file, compiler').eq('id', pid).single()
  if (!project) return reply({ ok: false, error: 'Project not found' }, 404)
  const { data: main } = await db.from('papers_files').select('id').eq('project_id', pid).eq('path', project.main_file).eq('kind', 'text').maybeSingle()
  if (!main) return reply({ ok: false, error: `Main document ${project.main_file} not found. Pick one in Settings.` }, 400)

  const { data: live } = await db.from('papers_workers').select('name').gt('seen_at', new Date(Date.now() - 90_000).toISOString()).limit(1)
  if (!live?.length) {
    try { return reply(await backup(pid, project)) } catch (e) { return reply({ ok: false, error: `Compile failed (${(e as Error).message})` }, 502) }
  }
  const { data: job } = await db.from('papers_compile_jobs').insert({ project_id: pid }).select('id').single()
  const start = Date.now()
  while (Date.now() - start < 140_000) {
    await sleep(300)
    const { data: j } = await db.from('papers_compile_jobs').select('status, log, error').eq('id', job!.id).single()
    if (!j) break
    if (j.status === 'done') return reply({ ok: true, log: j.log ?? '', engine: 'mac' })
    if (j.status === 'failed') return reply({ ok: false, error: j.error || 'LaTeX could not build the PDF', log: j.log ?? '', engine: 'mac' })
    if (j.status === 'queued' && Date.now() - start > 6000) {
      const { data: took } = await db.rpc('papers_fallback_job', { j: job!.id })
      if (took) {
        try { return reply(await backup(pid, project)) } catch (e) { return reply({ ok: false, error: `Compile failed (${(e as Error).message})` }, 502) }
      }
    }
  }
  return reply({ ok: false, error: 'The compile took longer than two minutes.' }, 504)
})
