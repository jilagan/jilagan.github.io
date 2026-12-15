import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { sb, must, callFn, type Project, type Member, type FileRow } from '../lib/supabase'
import { ProjectRoom, type OpenDoc, type Me, type Peer } from '../lib/collab'
import { CodeEditor, type CiteKey } from '../components/CodeEditor'
import { addAnyFile, addTextFile, downloadZip, saveBlob, slug } from '../lib/projects'
import { ago, cleanPath, colorFor, initials, fmtDateTime } from '../lib/util'

type LogItem = { file: string | null; line: number | null; msg: string; level: 'error' | 'warning' }

function parseLog(log: string): LogItem[] {
  const out: LogItem[] = []
  const lines = log.split('\n')
  const stack: string[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    for (const m of l.matchAll(/\((\.\/[^\s()]+\.(?:tex|bib|sty|cls))|(\))/g)) {
      if (m[1]) stack.push(m[1].slice(2)); else if (m[2]) stack.pop()
    }
    if (l.startsWith('! ')) {
      let line: number | null = null
      for (let j = i + 1; j < Math.min(i + 25, lines.length); j++) {
        const mm = lines[j].match(/^l\.(\d+)/)
        if (mm) { line = +mm[1]; break }
      }
      out.push({ file: stack[stack.length - 1] ?? null, line, msg: l.slice(2), level: 'error' })
    } else {
      const w = l.match(/^(?:LaTeX|Package \w+) Warning: (.*?)(?: on input line (\d+))?\.?$/)
      if (w && !/Label\(s\) may have changed|There were undefined/.test(w[1])) out.push({ file: stack[stack.length - 1] ?? null, line: w[2] ? +w[2] : null, msg: w[1], level: 'warning' })
    }
  }
  return out.slice(0, 200)
}

function parseBib(text: string): CiteKey[] {
  const out: CiteKey[] = []
  const re = /@(\w+)\s*\{\s*([^,\s]+)\s*,([\s\S]*?)(?=\n@|$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (/^(comment|string|preamble)$/i.test(m[1])) continue
    const t = m[3].match(/\btitle\s*=\s*[{"]([\s\S]*?)[}"]\s*,?\s*\n/i)
    out.push({ key: m[2], title: (t?.[1] ?? '').replace(/[{}]/g, '').replace(/\s+/g, ' ') })
  }
  return out
}

export function EditorPage({ projectId, me }: { projectId: string; me: Me }) {
  const [project, setProject] = useState<Project | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [files, setFiles] = useState<FileRow[]>([])
  const [error, setError] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const [doc, setDoc] = useState<OpenDoc | null>(null)
  const [staticText, setStaticText] = useState<string | undefined>(undefined)
  const [binaryUrl, setBinaryUrl] = useState<string | null>(null)
  const [peers, setPeers] = useState<Peer[]>([])
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'offline'>('saved')
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const [pdfAt, setPdfAt] = useState<string | null>(null)
  const [compiling, setCompiling] = useState(false)
  const [log, setLog] = useState<{ items: LogItem[]; raw: string } | null>(null)
  const [showLog, setShowLog] = useState(false)
  const [modal, setModal] = useState<'' | 'share' | 'zotero' | 'settings'>('')
  const [cite, setCite] = useState<CiteKey[]>([])
  const [jump, setJump] = useState<{ line: number; n: number } | null>(null)
  const [wrap, setWrap] = useState(localStorage.getItem('write-wrap') !== '0')
  const [splitPct, setSplitPct] = useState(+(localStorage.getItem('write-split') || 50))
  const [treeW] = useState(220)
  const room = useRef<ProjectRoom | null>(null)
  const pdfBlobUrl = useRef<string | null>(null)

  const myRole = members.find((m) => m.email === me.email)?.role
  const canEdit = myRole === 'owner' || myRole === 'editor'
  const active = files.find((f) => f.id === activeId) ?? null

  const loadProject = useCallback(async () => {
    const p = await must(sb.from('papers_projects').select('*').eq('id', projectId).maybeSingle())
    if (!p) { setError('This project does not exist or is not shared with you.'); return null }
    setProject(p as Project)
    setMembers(await must(sb.from('papers_members').select('*').eq('project_id', projectId).order('created_at')) as Member[])
    return p as Project
  }, [projectId])

  const loadFiles = useCallback(async () => {
    const f = await must(sb.from('papers_files').select('id, project_id, path, kind, managed, size, updated_at').eq('project_id', projectId).order('path'))
    setFiles(f as FileRow[])
    const bibs = await must(sb.from('papers_files').select('content').eq('project_id', projectId).like('path', '%.bib'))
    setCite(bibs.flatMap((b: any) => parseBib(b.content ?? '')))
    return f as FileRow[]
  }, [projectId])

  const loadPdf = useCallback(async () => {
    const { data } = await sb.storage.from('papers').createSignedUrl(`${projectId}/output/output.pdf`, 3600)
    if (data?.signedUrl) {
      const r = await fetch(data.signedUrl)
      if (r.ok) {
        const b = await r.blob()
        if (pdfBlobUrl.current) URL.revokeObjectURL(pdfBlobUrl.current)
        pdfBlobUrl.current = URL.createObjectURL(new Blob([b], { type: 'application/pdf' }))
        setPdfUrl(pdfBlobUrl.current)
        setPdfAt(r.headers.get('last-modified'))
        return r.headers.get('last-modified') ?? new Date(0).toUTCString()
      }
    }
    return null
  }, [projectId])

  // Load the project, open the main file, join the live channel.
  useEffect(() => {
    let dead = false
    ;(async () => {
      try {
        const p = await loadProject()
        if (!p || dead) return
        const f = await loadFiles()
        const mem = await must(sb.from('papers_members').select('role, name').eq('project_id', projectId).eq('email', me.email).maybeSingle())
        const role = mem?.role
        if (mem && !mem.name && me.name !== me.email) sb.from('papers_members').update({ name: me.name }).eq('project_id', projectId).eq('email', me.email).then(() => {})
        const r = new ProjectRoom(projectId, me, role === 'owner' || role === 'editor', () => loadFiles(), setPeers, () => { loadProject(); loadPdf() })
        room.current = r
        await r.connect()
        const last = localStorage.getItem(`write-last-${projectId}`)
        const first = f.find((x) => x.id === last) ?? f.find((x) => x.path === p.main_file) ?? f.find((x) => x.kind === 'text')
        if (first && !dead) setActiveId(first.id)
        // Compile on open when there is no PDF yet or files changed since the last one.
        const at = await loadPdf()
        const newest = Math.max(0, ...f.map((x) => new Date(x.updated_at).getTime()))
        if (!dead && f.length && (!at || new Date(at).getTime() < newest - 2000)) compileRef.current()
      } catch (e: any) { setError(e.message) }
    })()
    return () => { dead = true; room.current?.destroy(); room.current = null }
  }, [projectId])

  // Open the selected file.
  useEffect(() => {
    let dead = false
    const r = room.current
    if (!activeId || !r) return
    const f = files.find((x) => x.id === activeId)
    if (!f) return
    localStorage.setItem(`write-last-${projectId}`, activeId)
    r.currentFile = f.path
    r.track()
    setDoc(null); setStaticText(undefined); setBinaryUrl(null)
    ;(async () => {
      if (f.kind === 'binary') {
        const { data } = await sb.storage.from('papers').createSignedUrl(`${projectId}/files/${f.id}`, 3600)
        if (!dead) setBinaryUrl(data?.signedUrl ?? null)
      } else if (f.managed || !canEdit) {
        const row = await must(sb.from('papers_files').select('content').eq('id', f.id).single())
        if (!dead) setStaticText(row.content ?? '')
      } else {
        const d = await r.open(f.id)
        d.onSaved = (ok) => setSaveState(ok ? (d.dirty ? 'saving' : 'saved') : 'offline')
        d.ydoc.on('update', (_u: Uint8Array, origin: unknown) => { if (origin !== 'remote' && origin !== 'load') setSaveState('saving') })
        if (!dead) setDoc(d)
      }
    })().catch((e) => setError(e.message))
    return () => {
      dead = true
      if (f.kind === 'text' && !f.managed) r.close(f.id)
    }
  }, [activeId, canEdit, files.find((x) => x.id === activeId)?.managed])

  async function compile() {
    if (!project || compiling) return
    setCompiling(true)
    try {
      await room.current?.flushAll()
      const res = await callFn('papers-compile', { project_id: projectId })
      const j = await res.json().catch(() => ({ ok: false, error: `Compile failed (${res.status})` }))
      const raw: string = j.log ?? ''
      const items = parseLog(raw)
      if (j.ok) {
        await loadPdf()
        setPdfAt(new Date().toISOString())
        setLog({ items, raw })
        setShowLog(items.some((i) => i.level === 'error'))
        room.current?.send('project', {})
      } else {
        if (!items.some((i) => i.level === 'error')) items.unshift({ file: null, line: null, msg: j.error || 'Compile failed', level: 'error' })
        setLog({ items, raw })
        setShowLog(true)
      }
    } catch (e: any) {
      setLog({ items: [{ file: null, line: null, msg: e.message, level: 'error' }], raw: '' })
      setShowLog(true)
    } finally { setCompiling(false) }
  }

  const compileRef = useRef(compile)
  compileRef.current = compile

  function openAt(item: LogItem) {
    const f = files.find((x) => x.path === (item.file ?? project?.main_file))
    if (f) { setActiveId(f.id); if (item.line) setTimeout(() => setJump({ line: item.line!, n: Date.now() }), 300) }
  }

  async function newFile(folder = '') {
    const name = prompt('File name (e.g. sections/related-work.tex)', folder ? folder + '/' : '')
    if (!name) return
    const path = cleanPath(name)
    if (files.some((f) => f.path === path)) return alert('A file with that name already exists.')
    try {
      const r = await addTextFile(projectId, path, path.endsWith('.tex') ? '' : '')
      await loadFiles(); setActiveId(r.id); room.current?.send('files', {})
    } catch (e: any) { alert(e.message) }
  }

  async function upload(list: FileList | null, folder = '') {
    if (!list?.length) return
    for (const file of Array.from(list)) {
      const path = cleanPath((folder ? folder + '/' : '') + file.name)
      const old = files.find((f) => f.path === path)
      if (old) {
        if (!confirm(`Replace ${path}?`)) continue
        await removeFile(old, true)
      }
      try { await addAnyFile(projectId, path, new Uint8Array(await file.arrayBuffer())) } catch (e: any) { alert(`${file.name}: ${e.message}`) }
    }
    await loadFiles(); room.current?.send('files', {})
  }

  async function removeFile(f: FileRow, quiet = false) {
    if (!quiet && !confirm(`Delete ${f.path}?`)) return
    if (f.kind === 'binary') await sb.storage.from('papers').remove([`${projectId}/files/${f.id}`])
    await sb.from('papers_files').delete().eq('id', f.id)
    if (activeId === f.id) setActiveId(null)
    if (!quiet) { await loadFiles(); room.current?.send('files', {}) }
  }

  async function renameFile(f: FileRow) {
    const n = prompt('Rename to', f.path)
    if (!n || n === f.path) return
    const path = cleanPath(n)
    const { error } = await sb.from('papers_files').update({ path }).eq('id', f.id)
    if (error) return alert(error.message)
    if (project?.main_file === f.path) await sb.from('papers_projects').update({ main_file: path }).eq('id', projectId)
    await loadFiles(); await loadProject(); room.current?.send('files', {})
  }

  async function setMain(f: FileRow) {
    await sb.from('papers_projects').update({ main_file: f.path }).eq('id', projectId)
    await loadProject(); room.current?.send('project', {})
  }

  async function rename() {
    if (!project || !canEdit) return
    const n = prompt('Project name', project.name)
    if (!n?.trim()) return
    await sb.from('papers_projects').update({ name: n.trim() }).eq('id', projectId)
    await loadProject(); room.current?.send('project', {})
  }

  // Drag the divider between editor and PDF.
  const dragging = useRef(false)
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!dragging.current) return
      const w = window.innerWidth - treeW
      const pct = Math.min(80, Math.max(20, ((e.clientX - treeW) / w) * 100))
      setSplitPct(pct)
    }
    const up = () => { if (dragging.current) { dragging.current = false; document.body.classList.remove('dragging'); localStorage.setItem('write-split', String(Math.round(splitPct))) } }
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [splitPct, treeW])

  // Ctrl/Cmd+S anywhere recompiles.
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'Enter')) { e.preventDefault(); compile() } }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  if (error) return <div className="center"><p>{error}</p><a href="#/">Back to projects</a></div>
  if (!project) return <div className="center muted">Opening project…</div>

  const errors = log?.items.filter((i) => i.level === 'error').length ?? 0
  const warnings = log?.items.filter((i) => i.level === 'warning').length ?? 0

  return (
    <div className="ed">
      <header className="ed-top">
        <a className="home" href="#/" title="All projects"><span className="logo sm">W</span></a>
        <button className="pname-btn" onClick={rename} disabled={!canEdit} title={canEdit ? 'Rename' : ''}>{project.name}</button>
        {!canEdit && <span className="tag">View only</span>}
        <span className={'save ' + saveState}>{saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving…' : 'Offline, retrying'}</span>
        <div className="spacer" />
        <div className="peers">
          {peers.map((p, i) => <span key={i} className="face" style={{ background: p.color }} title={`${p.name}${p.file ? ' · ' + p.file : ''}`}>{initials(p.name || p.email)}</span>)}
        </div>
        <button className="btn ghost" onClick={() => setModal('zotero')}>Zotero</button>
        <button className="btn ghost" onClick={() => setModal('settings')}>Settings</button>
        <div className="dd">
          <button className="btn ghost">Download ▾</button>
          <div className="dd-menu">
            <button disabled={!pdfUrl} onClick={() => pdfUrl && fetch(pdfUrl).then((r) => r.blob()).then((b) => saveBlob(b, `${slug(project.name)}.pdf`))}>PDF</button>
            <button onClick={() => downloadZip(project, files)}>Source (.zip)</button>
          </div>
        </div>
        <button className="btn share" onClick={() => setModal('share')}>Share</button>
      </header>
      <div className="ed-body" style={{ gridTemplateColumns: `${treeW}px ${splitPct}fr 6px ${100 - splitPct}fr` }}>
        <FileTree files={files} activeId={activeId} mainFile={project.main_file} canEdit={canEdit} peers={peers}
          onOpen={setActiveId} onNew={newFile} onUpload={upload} onDelete={removeFile} onRename={renameFile} onMain={setMain} />
        <section className="pane-editor">
          <div className="pane-bar">
            <span className="crumb">{active?.path ?? ''}{active?.managed === 'zotero' && <span className="tag">From Zotero, read only</span>}</span>
            <div className="spacer" />
            <label className="tiny"><input type="checkbox" checked={wrap} onChange={(e) => { setWrap(e.target.checked); localStorage.setItem('write-wrap', e.target.checked ? '1' : '0') }} /> Wrap</label>
          </div>
          {active?.kind === 'binary' ? (
            <div className="binary">{binaryUrl && /\.(png|jpe?g|gif|svg|webp)$/i.test(active.path) ? <img src={binaryUrl} alt={active.path} /> : binaryUrl && /\.pdf$/i.test(active.path) ? <iframe src={binaryUrl} title={active.path} /> : <p className="muted">{active.path} · {Math.round((active.size ?? 0) / 1024)} KB</p>}</div>
          ) : doc || staticText !== undefined ? (
            <CodeEditor doc={doc} staticText={doc ? undefined : staticText} readOnly={!doc} onCompile={compile} getKeys={() => cite} wrap={wrap} jumpTo={jump} />
          ) : <div className="muted pad">{activeId ? 'Opening…' : 'Pick a file on the left.'}</div>}
        </section>
        <div className="divider" onMouseDown={() => { dragging.current = true; document.body.classList.add('dragging') }} />
        <section className="pane-pdf">
          <div className="pane-bar">
            <button className="btn primary" onClick={compile} disabled={compiling}>{compiling ? 'Compiling…' : 'Recompile'}</button>
            <span className="tiny muted">{navigator.platform.includes('Mac') ? '⌘S' : 'Ctrl+S'}</span>
            {log && (
              <button className={'btn ghost logs ' + (errors ? 'bad' : warnings ? 'warn' : '')} onClick={() => setShowLog(!showLog)}>
                {errors ? `${errors} error${errors > 1 ? 's' : ''}` : warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : 'Logs'}
              </button>
            )}
            <div className="spacer" />
            {pdfAt && <span className="tiny muted" title={fmtDateTime(pdfAt)}>Compiled {ago(pdfAt)}</span>}
          </div>
          {showLog && log ? (
            <div className="logs-pane">
              {log.items.length === 0 && <p className="muted">No errors or warnings.</p>}
              {log.items.map((it, i) => (
                <button key={i} className={'log-item ' + it.level} onClick={() => openAt(it)}>
                  <b>{it.file ?? project.main_file}{it.line ? `, line ${it.line}` : ''}</b>
                  <span>{it.msg}</span>
                </button>
              ))}
              {log.raw && <details><summary>Raw log</summary><pre>{log.raw}</pre></details>}
            </div>
          ) : pdfUrl ? (
            <iframe className="pdf" src={pdfUrl + '#view=FitH'} title="PDF preview" />
          ) : (
            <div className="pdf-empty"><p>No PDF yet.</p><button className="btn primary" onClick={compile} disabled={compiling}>{compiling ? 'Compiling…' : 'Compile'}</button></div>
          )}
        </section>
      </div>
      {modal === 'share' && <ShareModal project={project} members={members} me={me} canManage={myRole === 'owner'} onClose={() => setModal('')} reload={loadProject} />}
      {modal === 'zotero' && <ZoteroModal project={project} me={me} canEdit={canEdit} onClose={() => setModal('')} reload={async () => { await loadProject(); room.current?.send('project', {}) }} />}
      {modal === 'settings' && <SettingsModal project={project} files={files} canEdit={canEdit} onClose={() => setModal('')} reload={async () => { await loadProject(); room.current?.send('project', {}) }} />}
    </div>
  )
}

function FileTree(props: {
  files: FileRow[]; activeId: string | null; mainFile: string; canEdit: boolean; peers: Peer[]
  onOpen: (id: string) => void; onNew: (folder?: string) => void; onUpload: (l: FileList | null, folder?: string) => void
  onDelete: (f: FileRow) => void; onRename: (f: FileRow) => void; onMain: (f: FileRow) => void
}) {
  const up = useRef<HTMLInputElement>(null)
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  const [menu, setMenu] = useState<string | null>(null)
  const tree = useMemo(() => {
    const rows: { kind: 'dir' | 'file'; path: string; depth: number; file?: FileRow }[] = []
    const seen = new Set<string>()
    const sorted = [...props.files].sort((a, b) => {
      const ad = a.path.split('/').length > 1, bd = b.path.split('/').length > 1
      return a.path.localeCompare(b.path, undefined, { numeric: true }) + (ad === bd ? 0 : 0)
    })
    for (const f of sorted) {
      const parts = f.path.split('/')
      let hidden = false
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/')
        if (!seen.has(dir) && !hidden) { seen.add(dir); rows.push({ kind: 'dir', path: dir, depth: i - 1 }) }
        if (closed[dir]) hidden = true
      }
      if (!hidden) rows.push({ kind: 'file', path: f.path, depth: parts.length - 1, file: f })
    }
    return rows
  }, [props.files, closed])

  return (
    <aside className="tree" onClick={() => setMenu(null)}>
      <div className="tree-bar">
        <span>Files</span>
        <div className="spacer" />
        {props.canEdit && <>
          <button className="icon" title="New file" onClick={() => props.onNew()}>＋</button>
          <button className="icon" title="Upload files" onClick={() => up.current?.click()}>⇪</button>
          <input ref={up} type="file" multiple hidden onChange={(e) => { props.onUpload(e.target.files); e.target.value = '' }} />
        </>}
      </div>
      <div className="tree-list">
        {tree.map((r) => r.kind === 'dir' ? (
          <div key={'d' + r.path} className="tree-row dir" style={{ paddingLeft: 10 + r.depth * 14 }} onClick={() => setClosed({ ...closed, [r.path]: !closed[r.path] })}>
            <span className="caret">{closed[r.path] ? '▸' : '▾'}</span> {r.path.split('/').pop()}
          </div>
        ) : (
          <div key={r.file!.id} className={'tree-row' + (r.file!.id === props.activeId ? ' on' : '')} style={{ paddingLeft: 22 + r.depth * 14 }}
            onClick={() => props.onOpen(r.file!.id)}>
            <span className="fname">{r.path.split('/').pop()}</span>
            {r.path === props.mainFile && <span className="main-badge" title="Main document">main</span>}
            {props.peers.filter((p) => p.file === r.path).map((p, i) => <span key={i} className="dot" style={{ background: p.color }} title={p.name} />)}
            {props.canEdit && <button className="icon more" onClick={(e) => { e.stopPropagation(); setMenu(menu === r.file!.id ? null : r.file!.id) }}>⋯</button>}
            {menu === r.file!.id && (
              <div className="row-menu" onClick={(e) => e.stopPropagation()}>
                <button onClick={() => { setMenu(null); props.onRename(r.file!) }}>Rename / move</button>
                {/\.tex$/.test(r.path) && r.path !== props.mainFile && <button onClick={() => { setMenu(null); props.onMain(r.file!) }}>Set as main document</button>}
                <button className="bad" onClick={() => { setMenu(null); props.onDelete(r.file!) }}>Delete</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>
  )
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className={'modal' + (wide ? ' wide' : '')} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><h2>{title}</h2><button className="icon" onClick={onClose}>✕</button></div>
        {children}
      </div>
    </div>
  )
}

function ShareModal({ project, members, me, canManage, onClose, reload }: { project: Project; members: Member[]; me: Me; canManage: boolean; onClose: () => void; reload: () => Promise<unknown> }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'editor' | 'viewer'>('editor')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const link = `${window.location.origin}${import.meta.env.BASE_URL}#/p/${project.id}`

  async function invite() {
    const e = email.trim().toLowerCase()
    if (!/^[^@\s]+@(student\.)?ateneo\.edu$/.test(e)) { setMsg('Use an @ateneo.edu or @student.ateneo.edu address.'); return }
    if (members.some((m) => m.email === e)) { setMsg('Already a member.'); return }
    setBusy(true); setMsg('')
    try {
      await must(sb.from('papers_members').insert({ project_id: project.id, email: e, role }))
      const r = await callFn('papers-invite', { project_id: project.id, email: e })
      setMsg(r.ok ? `Invited ${e}. They got an email with the link.` : `Added ${e}. The email did not send, so share the link below.`)
      setEmail('')
      await reload()
    } catch (err: any) { setMsg(err.message) } finally { setBusy(false) }
  }

  return (
    <Modal title="Share project" onClose={onClose}>
      {canManage && (
        <div className="invite">
          <input placeholder="Co-author's Ateneo email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && invite()} />
          <select value={role} onChange={(e) => setRole(e.target.value as any)}><option value="editor">Can edit</option><option value="viewer">Can view</option></select>
          <button className="btn primary" disabled={busy || !email} onClick={invite}>Invite</button>
        </div>
      )}
      {msg && <p className="fine">{msg}</p>}
      <ul className="members">
        {members.map((m) => (
          <li key={m.email}>
            <span className="face" style={{ background: colorFor(m.email) }}>{initials(m.name || m.email)}</span>
            <div className="mwho"><b>{m.name || m.email}{m.email === me.email ? ' (you)' : ''}</b><small>{m.email}</small></div>
            {canManage && m.role !== 'owner' ? (
              <>
                <select value={m.role} onChange={async (e) => { await sb.from('papers_members').update({ role: e.target.value }).eq('project_id', project.id).eq('email', m.email); reload() }}>
                  <option value="editor">Can edit</option><option value="viewer">Can view</option>
                </select>
                <button className="icon" title="Remove" onClick={async () => { if (confirm(`Remove ${m.email}?`)) { await sb.from('papers_members').delete().eq('project_id', project.id).eq('email', m.email); reload() } }}>✕</button>
              </>
            ) : <span className="muted role">{m.role === 'owner' ? 'Owner' : m.role === 'editor' ? 'Can edit' : 'Can view'}</span>}
          </li>
        ))}
      </ul>
      <div className="linkrow"><input readOnly value={link} onFocus={(e) => e.target.select()} /><button className="btn" onClick={() => navigator.clipboard.writeText(link)}>Copy link</button></div>
      <p className="fine">Only people added here can open the link. They sign in with their Ateneo Google account.</p>
    </Modal>
  )
}

type ZLib = { id: string; name: string; collections: { key: string; name: string; parent: string | null }[] }

function ZoteroModal({ project, me, canEdit, onClose, reload }: { project: Project; me: Me; canEdit: boolean; onClose: () => void; reload: () => Promise<void> }) {
  const [libs, setLibs] = useState<ZLib[] | null>(null)
  const [lib, setLib] = useState(project.zotero_library ?? 'users/0')
  const [coll, setColl] = useState(project.zotero_collection ?? '')
  const [fmt, setFmt] = useState(project.zotero_format)
  const [saved, setSaved] = useState('')
  useEffect(() => {
    sb.from('papers_zotero_libs').select('libraries').eq('owner_email', me.email).maybeSingle().then(({ data }) => setLibs((data?.libraries as ZLib[]) ?? []))
  }, [me.email])
  useEffect(() => {
    if (project.zotero_requested_at && (!project.zotero_synced_at || project.zotero_synced_at < project.zotero_requested_at)) {
      const t = setInterval(reload, 10000)
      return () => clearInterval(t)
    }
  }, [project.zotero_requested_at, project.zotero_synced_at])

  const current = libs?.find((l) => l.id === lib)
  const flat = useMemo(() => {
    const out: { key: string; label: string }[] = []
    const cs = current?.collections ?? []
    const walk = (parent: string | null, depth: number) => {
      for (const c of cs.filter((x) => (x.parent || null) === parent).sort((a, b) => a.name.localeCompare(b.name))) {
        out.push({ key: c.key, label: ' '.repeat(depth) + c.name }); walk(c.key, depth + 1)
      }
    }
    walk(null, 0)
    return out
  }, [current])

  async function save(syncNow: boolean) {
    await must(sb.from('papers_projects').update({
      zotero_library: coll ? lib : null, zotero_collection: coll || null, zotero_format: fmt,
      ...(syncNow ? { zotero_requested_at: new Date().toISOString() } : {}),
    }).eq('id', project.id))
    setSaved(syncNow ? 'Sync requested. refs.bib updates within about two minutes.' : 'Saved.')
    await reload()
  }

  const pending = project.zotero_requested_at && (!project.zotero_synced_at || project.zotero_synced_at < project.zotero_requested_at)
  return (
    <Modal title="Zotero references" onClose={onClose}>
      <p className="fine">Pick a Zotero collection. Its items are written to <code>refs.bib</code> in this project and kept in sync by Joben's Mac mini every few hours, or now with Sync. Cite them by key, e.g. <code>\cite{'{key}'}</code>; typing <code>\cite{'{'}</code> lists the keys.</p>
      {libs && libs.length > 0 ? (
        <>
          <label className="field">Library
            <select value={lib} disabled={!canEdit} onChange={(e) => { setLib(e.target.value); setColl('') }}>
              {libs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <label className="field">Collection
            <select value={coll} disabled={!canEdit} onChange={(e) => setColl(e.target.value)}>
              <option value="">None (no Zotero sync)</option>
              {flat.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          </label>
        </>
      ) : (
        <>
          <label className="field">Library (users/0 for My Library, or groups/ID)<input value={lib} disabled={!canEdit} onChange={(e) => setLib(e.target.value)} /></label>
          <label className="field">Collection key<input value={coll} disabled={!canEdit} onChange={(e) => setColl(e.target.value.trim())} placeholder="e.g. MCF25E2I" /></label>
        </>
      )}
      <label className="field">Format
        <select value={fmt} disabled={!canEdit} onChange={(e) => setFmt(e.target.value)}>
          <option value="biblatex">BibLaTeX (biber, e.g. APA style)</option>
          <option value="bibtex">BibTeX (IEEE, ACM, Elsevier, Springer)</option>
        </select>
      </label>
      <div className="zstatus">
        {project.zotero_synced_at && <span>Last synced {ago(project.zotero_synced_at)}.</span>}
        {pending && <span> Sync pending…</span>}
        {project.zotero_error && <span className="bad"> {project.zotero_error}</span>}
      </div>
      {saved && <p className="fine">{saved}</p>}
      {canEdit && (
        <div className="modal-actions">
          <button className="btn" onClick={() => save(false)}>Save</button>
          <button className="btn primary" disabled={!coll} onClick={() => save(true)}>Save and sync now</button>
        </div>
      )}
    </Modal>
  )
}

function SettingsModal({ project, files, canEdit, onClose, reload }: { project: Project; files: FileRow[]; canEdit: boolean; onClose: () => void; reload: () => Promise<void> }) {
  const [main, setMain] = useState(project.main_file)
  const [compiler, setCompiler] = useState(project.compiler)
  return (
    <Modal title="Project settings" onClose={onClose}>
      <label className="field">Main document
        <select value={main} disabled={!canEdit} onChange={(e) => setMain(e.target.value)}>
          {files.filter((f) => /\.tex$/.test(f.path)).map((f) => <option key={f.id}>{f.path}</option>)}
        </select>
      </label>
      <label className="field">Compiler
        <select value={compiler} disabled={!canEdit} onChange={(e) => setCompiler(e.target.value)}>
          <option value="pdflatex">pdfLaTeX</option><option value="xelatex">XeLaTeX</option><option value="lualatex">LuaLaTeX</option>
        </select>
      </label>
      <p className="fine">Compiles run on TeX Live 2026 with latexmk, so BibTeX and biber run automatically.</p>
      {canEdit && <div className="modal-actions"><button className="btn primary" onClick={async () => {
        await must(sb.from('papers_projects').update({ main_file: main, compiler }).eq('id', project.id)); await reload(); onClose()
      }}>Save</button></div>}
    </Modal>
  )
}
