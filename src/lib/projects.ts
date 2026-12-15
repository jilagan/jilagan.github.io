import { unzipSync, zipSync, strToU8 } from 'fflate'
import { sb, must, type Project, type FileRow } from './supabase'
import { initialState } from './collab'
import { cleanPath, isTextPath } from './util'
import type { Template } from './templates'

export async function addTextFile(projectId: string, path: string, content: string) {
  return must(sb.from('papers_files').insert({
    project_id: projectId, path, kind: 'text', content, ystate: initialState(content), size: content.length,
  }).select('id').single())
}

export async function addBinaryFile(projectId: string, path: string, data: Blob | Uint8Array) {
  const row = await must(sb.from('papers_files').insert({ project_id: projectId, path, kind: 'binary', size: data instanceof Blob ? data.size : data.length }).select('id').single())
  const body = data instanceof Blob ? data : new Blob([data as BlobPart])
  const { error } = await sb.storage.from('papers').upload(`${projectId}/files/${row.id}`, body, { upsert: true, contentType: 'application/octet-stream' })
  if (error) { await sb.from('papers_files').delete().eq('id', row.id); throw new Error(error.message) }
  return row
}

export async function addAnyFile(projectId: string, path: string, data: Uint8Array) {
  if (isTextPath(path)) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(data)
    if (!text.includes('\u0000')) return addTextFile(projectId, path, text)
  }
  return addBinaryFile(projectId, path, data)
}

export async function createProject(name: string, template: Template | null): Promise<string> {
  const p = await must(sb.from('papers_projects').insert({ name, template: template?.id ?? null }).select('id').single())
  if (template) {
    for (const [path, content] of Object.entries(template.files)) await addTextFile(p.id, path, content)
  }
  return p.id
}

export async function importZip(name: string, file: File): Promise<string> {
  const all = unzipSync(new Uint8Array(await file.arrayBuffer()))
  let entries = Object.entries(all).filter(([k]) => !k.endsWith('/') && !k.startsWith('__MACOSX') && !/(^|\/)\.DS_Store$/.test(k))
  if (!entries.length) throw new Error('The zip file is empty.')
  // Strip a single top folder, as Overleaf and GitHub zips have.
  const tops = new Set(entries.map(([k]) => k.split('/')[0]))
  if (tops.size === 1 && entries.every(([k]) => k.includes('/'))) entries = entries.map(([k, v]) => [k.slice(k.indexOf('/') + 1), v])
  entries = entries.filter(([k]) => !/\.(aux|log|out|bbl|blg|bcf|run\.xml|fls|fdb_latexmk|synctex\.gz|toc|lof|lot)$/i.test(k) && !k.startsWith('.git/'))
  const p = await must(sb.from('papers_projects').insert({ name }).select('id').single())
  let main: string | null = null
  for (const [k, v] of entries) {
    const path = cleanPath(k)
    await addAnyFile(p.id, path, v)
    if (/\.tex$/i.test(path) && !main) {
      const t = new TextDecoder().decode(v)
      if (/\\documentclass/.test(t)) main = path
    }
  }
  if (entries.some(([k]) => k === 'main.tex')) main = 'main.tex'
  if (main && main !== 'main.tex') await sb.from('papers_projects').update({ main_file: main }).eq('id', p.id)
  return p.id
}

export async function copyProject(src: Project, newName: string): Promise<string> {
  const p = await must(sb.from('papers_projects').insert({ name: newName, template: src.template, main_file: src.main_file, compiler: src.compiler }).select('id').single())
  const files = await must(sb.from('papers_files').select('id, path, kind, content').eq('project_id', src.id))
  for (const f of files) {
    if (f.kind === 'text') await addTextFile(p.id, f.path, f.content ?? '')
    else {
      const { data } = await sb.storage.from('papers').download(`${src.id}/files/${f.id}`)
      if (data) await addBinaryFile(p.id, f.path, data)
    }
  }
  return p.id
}

export async function deleteProject(id: string) {
  const files = await must(sb.from('papers_files').select('id, kind').eq('project_id', id))
  const paths = files.filter((f) => f.kind === 'binary').map((f) => `${id}/files/${f.id}`)
  paths.push(`${id}/output/output.pdf`)
  await sb.storage.from('papers').remove(paths)
  await must(sb.from('papers_projects').delete().eq('id', id))
}

export async function downloadZip(project: Project, files: FileRow[]) {
  const out: Record<string, Uint8Array> = {}
  const texts = await must(sb.from('papers_files').select('path, content').eq('project_id', project.id).eq('kind', 'text'))
  for (const t of texts) out[t.path] = strToU8(t.content ?? '')
  for (const f of files.filter((f) => f.kind === 'binary')) {
    const { data } = await sb.storage.from('papers').download(`${project.id}/files/${f.id}`)
    if (data) out[f.path] = new Uint8Array(await data.arrayBuffer())
  }
  const zip = zipSync(out)
  saveBlob(new Blob([zip as BlobPart], { type: 'application/zip' }), `${slug(project.name)}.zip`)
}

export function saveBlob(b: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(b)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'paper'
