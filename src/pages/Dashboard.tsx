import { useEffect, useMemo, useRef, useState } from 'react'
import { sb, must, type Project, type Member } from '../lib/supabase'
import { TEMPLATES, type Template } from '../lib/templates'
import { createProject, importZip, copyProject, deleteProject } from '../lib/projects'
import { ago, initials, colorFor } from '../lib/util'
import type { Me } from '../lib/collab'

type Row = Project & { papers_members: Member[] }

export function Dashboard({ me, avatar }: { me: Me; avatar?: string }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<'all' | 'mine' | 'shared'>('all')
  const [newOpen, setNewOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const zipRef = useRef<HTMLInputElement>(null)

  async function load() {
    try {
      const data = await must(sb.from('papers_projects').select('*, papers_members(*)').order('updated_at', { ascending: false }))
      setRows(data as Row[])
    } catch (e: any) { setErr(e.message) }
  }
  useEffect(() => { load() }, [])

  const shown = useMemo(() => (rows ?? []).filter((r) => {
    const mine = r.papers_members.find((m) => m.email === me.email)?.role === 'owner'
    if (filter === 'mine' && !mine) return false
    if (filter === 'shared' && mine) return false
    return !q || r.name.toLowerCase().includes(q.toLowerCase())
  }), [rows, q, filter, me.email])

  async function run(label: string, f: () => Promise<void>) {
    setBusy(label); setErr('')
    try { await f() } catch (e: any) { setErr(e.message || String(e)) } finally { setBusy('') }
  }

  return (
    <div className="dash">
      <header className="dash-top">
        <a className="brand" href="#/"><span className="logo sm">W</span> Write</a>
        <div className="spacer" />
        <div className="who">
          {avatar ? <img className="avatar img" src={avatar} alt="" referrerPolicy="no-referrer" /> : <span className="avatar" style={{ background: me.color }}>{initials(me.name)}</span>}
          <span>{me.name}</span>
          <button className="link" onClick={() => sb.auth.signOut()}>Sign out</button>
        </div>
      </header>
      <div className="dash-body">
        <aside className="dash-side">
          <button className="btn primary block" onClick={() => setNewOpen(true)}>New project</button>
          <button className="btn block" onClick={() => zipRef.current?.click()}>Upload project (.zip)</button>
          <input ref={zipRef} type="file" accept=".zip" hidden onChange={(e) => {
            const f = e.target.files?.[0]; e.target.value = ''
            if (f) run('Importing ' + f.name + '…', async () => { const id = await importZip(f.name.replace(/\.zip$/i, ''), f); window.location.hash = `#/p/${id}` })
          }} />
          <nav className="side-nav">
            <button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All projects</button>
            <button className={filter === 'mine' ? 'on' : ''} onClick={() => setFilter('mine')}>Your projects</button>
            <button className={filter === 'shared' ? 'on' : ''} onClick={() => setFilter('shared')}>Shared with you</button>
          </nav>
          <p className="fine">Moving from Overleaf: in Overleaf use Menu › Download › Source, then Upload project here.</p>
        </aside>
        <main className="dash-main">
          <div className="dash-head">
            <h1>{filter === 'mine' ? 'Your projects' : filter === 'shared' ? 'Shared with you' : 'All projects'}</h1>
            <input className="search" placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {busy && <div className="notice">{busy}</div>}
          {err && <div className="notice bad">{err}</div>}
          {rows === null ? <p className="muted">Loading…</p> : shown.length === 0 ? (
            <div className="empty">
              <p>{rows.length ? 'No projects match.' : 'No projects yet.'}</p>
              {!rows.length && <button className="btn primary" onClick={() => setNewOpen(true)}>Start a paper from a template</button>}
            </div>
          ) : (
            <table className="projects">
              <thead><tr><th>Title</th><th>Owner</th><th>Co-authors</th><th>Last modified</th><th /></tr></thead>
              <tbody>
                {shown.map((r) => {
                  const owner = r.papers_members.find((m) => m.role === 'owner')
                  const myRole = r.papers_members.find((m) => m.email === me.email)?.role
                  return (
                    <tr key={r.id}>
                      <td><a className="pname" href={`#/p/${r.id}`}>{r.name}</a></td>
                      <td className="muted">{owner?.email === me.email ? 'You' : owner?.name || owner?.email}</td>
                      <td>
                        <div className="faces">
                          {r.papers_members.filter((m) => m.role !== 'owner').slice(0, 5).map((m) => (
                            <span key={m.email} className="face" title={`${m.name || m.email} (${m.role})`} style={{ background: colorFor(m.email) }}>{initials(m.name || m.email)}</span>
                          ))}
                        </div>
                      </td>
                      <td className="muted">{ago(r.updated_at)}</td>
                      <td className="acts">
                        <button className="icon" title="Copy" onClick={() => {
                          const n = prompt('Name for the copy', `Copy of ${r.name}`)
                          if (n) run('Copying…', async () => { await copyProject(r, n); await load() })
                        }}>⧉</button>
                        {myRole === 'owner' ? (
                          <button className="icon" title="Delete" onClick={() => {
                            if (confirm(`Delete “${r.name}” and all its files? This cannot be undone.`)) run('Deleting…', async () => { await deleteProject(r.id); await load() })
                          }}>🗑</button>
                        ) : (
                          <button className="icon" title="Leave project" onClick={() => {
                            if (confirm(`Leave “${r.name}”?`)) run('Leaving…', async () => { await must(sb.from('papers_members').delete().eq('project_id', r.id).eq('email', me.email)); await load() })
                          }}>⎋</button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </main>
      </div>
      {newOpen && <NewProject onClose={() => setNewOpen(false)} onCreate={(name, t) => run('Creating project…', async () => {
        const id = await createProject(name, t); window.location.hash = `#/p/${id}`
      })} />}
    </div>
  )
}

function NewProject({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string, t: Template) => void }) {
  const [name, setName] = useState('')
  const [tid, setTid] = useState('generic')
  const t = TEMPLATES.find((x) => x.id === tid)!
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>New project</h2>
        <label className="field">Project name<input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Agentic AI adoption in MSMEs" /></label>
        <div className="field-label">Template</div>
        <div className="gallery">
          {TEMPLATES.map((x) => (
            <button key={x.id} className={'tpl' + (x.id === tid ? ' on' : '')} onClick={() => setTid(x.id)}>
              <div className="tpl-page"><TplPreview t={x} /></div>
              <div className="tpl-name">{x.label}</div>
              <div className="tpl-sub">{x.id === 'blank' ? 'Empty article' : x.fmt === 'biblatex' ? 'biblatex + biber' : 'BibTeX'}</div>
            </button>
          ))}
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!name.trim()} onClick={() => { onClose(); onCreate(name.trim(), t) }}>Create</button>
        </div>
      </div>
    </div>
  )
}

function TplPreview({ t }: { t: Template }) {
  const two = /conference|sigconf|journal/.test(t.files['main.tex'])
  return (
    <div className={'mini' + (two ? ' two' : '')}>
      <div className="mini-title" />
      <div className="mini-auth" />
      <div className="mini-cols">
        <div>{Array.from({ length: 9 }, (_, i) => <i key={i} style={{ width: `${70 + ((i * 37) % 30)}%` }} />)}</div>
        {two && <div>{Array.from({ length: 9 }, (_, i) => <i key={i} style={{ width: `${65 + ((i * 53) % 35)}%` }} />)}</div>}
      </div>
    </div>
  )
}
