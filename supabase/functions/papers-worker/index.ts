// Endpoint for the compile worker on Joben's Mac mini.
// Auth: header x-bridge-key must match papers_secrets.zotero_bridge.
//   POST {op:'next', worker, info}  -> long-polls up to 25 s, returns a job with its files
//   POST {op:'result', job_id, ok, pdf?, log}  -> stores the PDF and the log
import { createClient } from 'npm:@supabase/supabase-js@2'

function envKey(multi: string, legacy: string): string {
  try { const k = JSON.parse(Deno.env.get(multi) ?? '{}').default; if (k) return k as string } catch { /* fall back */ }
  return Deno.env.get(legacy) ?? ''
}
const db = createClient(Deno.env.get('SUPABASE_URL')!, envKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function fromB64(s: string): Uint8Array {
  const b = atob(s)
  const u = new Uint8Array(b.length)
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i)
  return u
}

Deno.serve(async (req) => {
  const key = req.headers.get('x-bridge-key') ?? ''
  const { data: sec } = await db.from('papers_secrets').select('value').eq('name', 'zotero_bridge').single()
  if (!sec || key.length < 32 || key !== sec.value) return json({ error: 'forbidden' }, 403)
  const b = await req.json().catch(() => ({}))

  if (b.op === 'next') {
    const worker = String(b.worker ?? 'mac')
    await db.from('papers_workers').upsert({ name: worker, seen_at: new Date().toISOString(), info: b.info ?? null })
    const start = Date.now()
    while (Date.now() - start < 25_000) {
      const { data: jid } = await db.rpc('papers_claim_job', { w: worker })
      if (jid) {
        const { data: job } = await db.from('papers_compile_jobs').select('project_id').eq('id', jid).single()
        const pid = job!.project_id
        const { data: p } = await db.from('papers_projects').select('main_file, compiler').eq('id', pid).single()
        const { data: files } = await db.from('papers_files').select('id, path, kind, content, updated_at').eq('project_id', pid)
        const out = []
        for (const f of files ?? []) {
          if (f.kind === 'text') out.push({ path: f.path, content: f.content ?? '' })
          else {
            const { data: s } = await db.storage.from('papers').createSignedUrl(`${pid}/files/${f.id}`, 600)
            if (s) out.push({ path: f.path, url: s.signedUrl, id: f.id, updated_at: f.updated_at })
          }
        }
        return json({ job: { id: jid, project_id: pid, main: p!.main_file, compiler: p!.compiler, files: out } })
      }
      await sleep(350)
      await db.from('papers_workers').update({ seen_at: new Date().toISOString() }).eq('name', worker)
    }
    return json({ job: null })
  }

  if (b.op === 'result') {
    const { data: job } = await db.from('papers_compile_jobs').select('project_id, status').eq('id', b.job_id).single()
    if (!job || job.status !== 'running') return json({ error: 'unknown job' }, 404)
    if (b.ok && b.pdf) {
      const { error } = await db.storage.from('papers').upload(`${job.project_id}/output/output.pdf`, fromB64(b.pdf), { upsert: true, contentType: 'application/pdf', cacheControl: '0' })
      if (error) {
        await db.from('papers_compile_jobs').update({ status: 'failed', error: 'Could not store the PDF', log: b.log ?? '', finished_at: new Date().toISOString() }).eq('id', b.job_id)
        return json({ ok: false })
      }
      await db.from('papers_compile_jobs').update({ status: 'done', log: String(b.log ?? '').slice(-200_000), finished_at: new Date().toISOString() }).eq('id', b.job_id)
    } else {
      await db.from('papers_compile_jobs').update({ status: 'failed', error: b.error ?? null, log: String(b.log ?? '').slice(-200_000), finished_at: new Date().toISOString() }).eq('id', b.job_id)
    }
    return json({ ok: true })
  }
  return json({ error: 'unknown op' }, 400)
})
