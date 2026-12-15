// Bridge for the Zotero sync on Joben's Mac mini (Zotero local API).
// Auth: header x-bridge-key must match papers_secrets.zotero_bridge.
//   GET               -> projects whose refs.bib needs a sync
//   POST {kind:'bib', project_id, bib?, error?}  -> writes refs.bib
//   POST {kind:'libs', owner_email, libraries}   -> stores the library and collection list
import { createClient } from 'npm:@supabase/supabase-js@2'

function envKey(multi: string, legacy: string): string {
  try { const k = JSON.parse(Deno.env.get(multi) ?? '{}').default; if (k) return k as string } catch { /* fall back */ }
  return Deno.env.get(legacy) ?? ''
}
const db = createClient(Deno.env.get('SUPABASE_URL')!, envKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } })

Deno.serve(async (req) => {
  const key = req.headers.get('x-bridge-key') ?? ''
  const { data: sec } = await db.from('papers_secrets').select('value').eq('name', 'zotero_bridge').single()
  if (!sec || key.length < 32 || key !== sec.value) return json({ error: 'forbidden' }, 403)

  if (req.method === 'GET') {
    const { data } = await db.from('papers_projects').select('id, zotero_library, zotero_collection, zotero_format, zotero_requested_at, zotero_synced_at').not('zotero_collection', 'is', null)
    const stale = Date.now() - 3 * 3600_000
    const due = (data ?? []).filter((p) => !p.zotero_synced_at || new Date(p.zotero_synced_at).getTime() < stale ||
      (p.zotero_requested_at && p.zotero_requested_at > p.zotero_synced_at))
    return json(due.map((p) => ({ id: p.id, library: p.zotero_library ?? 'users/0', collection: p.zotero_collection, format: p.zotero_format })))
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405)
  const b = await req.json()
  if (b.kind === 'libs') {
    await db.from('papers_zotero_libs').upsert({ owner_email: String(b.owner_email).toLowerCase(), libraries: b.libraries ?? [], updated_at: new Date().toISOString() })
    return json({ ok: true })
  }
  if (b.kind === 'bib') {
    const now = new Date().toISOString()
    if (b.error) {
      await db.from('papers_projects').update({ zotero_error: String(b.error).slice(0, 300), zotero_synced_at: now }).eq('id', b.project_id)
      return json({ ok: true })
    }
    const bib = String(b.bib ?? '')
    const { data: f } = await db.from('papers_files').select('id, content').eq('project_id', b.project_id).eq('path', 'refs.bib').maybeSingle()
    if (f) {
      if (f.content !== bib) await db.from('papers_files').update({ content: bib, managed: 'zotero', ystate: null, size: bib.length }).eq('id', f.id)
      else await db.from('papers_files').update({ managed: 'zotero' }).eq('id', f.id)
      await db.from('papers_file_updates').delete().eq('file_id', f.id)
    } else {
      await db.from('papers_files').insert({ project_id: b.project_id, path: 'refs.bib', kind: 'text', managed: 'zotero', content: bib, size: bib.length, updated_by: null })
    }
    await db.from('papers_projects').update({ zotero_synced_at: now, zotero_error: null }).eq('id', b.project_id)
    return json({ ok: true })
  }
  return json({ error: 'unknown kind' }, 400)
})
