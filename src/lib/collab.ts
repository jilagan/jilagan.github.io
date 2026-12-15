// Live co-editing: one Yjs document per text file, synced over a private
// Supabase Realtime channel (papers:<project id>) and stored as an update log.
import * as Y from 'yjs'
import { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { sb, must } from './supabase'
import { toB64, fromB64 } from './util'

export type Me = { email: string; name: string; color: string }
export type Peer = { email: string; name: string; color: string; file?: string | null }

// The first state of a file is built with a fixed client id so two people
// who open a brand-new file at once build identical states.
export function initialState(content: string): string {
  const d = new Y.Doc()
  d.clientID = 1
  d.getText('t').insert(0, content)
  const s = toB64(Y.encodeStateAsUpdate(d))
  d.destroy()
  return s
}

export class OpenDoc {
  ydoc = new Y.Doc()
  text = this.ydoc.getText('t')
  awareness = new Awareness(this.ydoc)
  undo = new Y.UndoManager(this.text)
  private pending: Uint8Array[] = []
  private timer: number | undefined
  private saving: Promise<void> = Promise.resolve()
  dirty = false
  onSaved?: (ok: boolean) => void

  constructor(public room: ProjectRoom, public fileId: string) {}

  queueSave(u: Uint8Array) {
    this.pending.push(u)
    this.dirty = true
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.flush(), 700)
  }

  flush(): Promise<void> {
    clearTimeout(this.timer)
    this.saving = this.saving.then(async () => {
      if (!this.pending.length) return
      const batch = this.pending
      this.pending = []
      const merged = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch)
      try {
        await must(sb.from('papers_file_updates').insert({ file_id: this.fileId, project_id: this.room.projectId, update: toB64(merged) }))
        await must(sb.from('papers_files').update({ content: this.text.toString(), size: this.text.length }).eq('id', this.fileId))
        this.dirty = this.pending.length > 0
        this.onSaved?.(true)
      } catch {
        this.pending.unshift(merged)
        this.onSaved?.(false)
        this.timer = window.setTimeout(() => this.flush(), 4000)
      }
    })
    return this.saving
  }
}

export class ProjectRoom {
  channel: RealtimeChannel | null = null
  docs = new Map<string, OpenDoc>()
  peers: Peer[] = []
  currentFile: string | null = null
  private key = Math.random().toString(36).slice(2)

  constructor(
    public projectId: string,
    public me: Me,
    public canEdit: boolean,
    private onFiles: () => void,
    private onPeers: (p: Peer[]) => void,
    private onProject: () => void,
  ) {}

  async connect() {
    await sb.realtime.setAuth()
    const ch = sb.channel(`papers:${this.projectId}`, {
      config: { private: true, broadcast: { self: false }, presence: { key: this.key } },
    })
    ch.on('broadcast', { event: 'y' }, ({ payload }) => {
      const d = this.docs.get(payload.f)
      if (d) Y.applyUpdate(d.ydoc, fromB64(payload.u), 'remote')
    })
    ch.on('broadcast', { event: 'sv' }, ({ payload }) => {
      const d = this.docs.get(payload.f)
      if (!d || !this.canEdit) return
      const diff = Y.encodeStateAsUpdate(d.ydoc, fromB64(payload.sv))
      if (diff.length > 2) this.send('y', { f: payload.f, u: toB64(diff) })
      this.send('aw', { f: payload.f, u: toB64(encodeAwarenessUpdate(d.awareness, [d.ydoc.clientID])) })
    })
    ch.on('broadcast', { event: 'aw' }, ({ payload }) => {
      const d = this.docs.get(payload.f)
      if (d) applyAwarenessUpdate(d.awareness, fromB64(payload.u), 'remote')
    })
    ch.on('broadcast', { event: 'files' }, () => this.onFiles())
    ch.on('broadcast', { event: 'project' }, () => this.onProject())
    ch.on('presence', { event: 'sync' }, () => {
      const st = ch.presenceState() as Record<string, any[]>
      const seen = new Map<string, Peer>()
      for (const [k, arr] of Object.entries(st)) {
        if (k === this.key) continue
        const p = arr[arr.length - 1]
        if (p?.email) seen.set(k, { email: p.email, name: p.name, color: p.color, file: p.file })
      }
      this.peers = [...seen.values()]
      this.onPeers(this.peers)
    })
    ch.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        this.track()
        for (const d of this.docs.values()) this.requestSync(d)
      }
    })
    this.channel = ch
  }

  track() {
    if (!this.canEdit) return
    this.channel?.track({ email: this.me.email, name: this.me.name, color: this.me.color, file: this.currentFile }).catch(() => {})
  }

  send(event: string, payload: unknown) {
    if (!this.canEdit) return
    this.channel?.send({ type: 'broadcast', event, payload }).catch(() => {})
  }

  requestSync(d: OpenDoc) {
    this.send('sv', { f: d.fileId, sv: toB64(Y.encodeStateVector(d.ydoc)) })
  }

  async open(fileId: string): Promise<OpenDoc> {
    const have = this.docs.get(fileId)
    if (have) return have
    const d = new OpenDoc(this, fileId)
    const row = await must(sb.from('papers_files').select('content, ystate').eq('id', fileId).single())
    const ups = await must(sb.from('papers_file_updates').select('id, update').eq('file_id', fileId).order('id'))
    Y.applyUpdate(d.ydoc, fromB64(row.ystate ?? initialState(row.content ?? '')), 'load')
    for (const u of ups) Y.applyUpdate(d.ydoc, fromB64(u.update), 'load')
    if (this.canEdit && (ups.length > 60 || !row.ystate)) {
      // Fold the update log into the stored state.
      const maxId = ups.length ? ups[ups.length - 1].id : 0
      const state = toB64(Y.encodeStateAsUpdate(d.ydoc))
      const { error } = await sb.from('papers_files').update({ ystate: state, content: d.text.toString() }).eq('id', fileId)
      if (!error && maxId) await sb.from('papers_file_updates').delete().eq('file_id', fileId).lte('id', maxId)
    }
    d.ydoc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'remote' || origin === 'load') return
      this.send('y', { f: fileId, u: toB64(u) })
      d.queueSave(u)
    })
    d.awareness.setLocalStateField('user', { name: this.me.name, color: this.me.color, colorLight: this.me.color + '33' })
    d.awareness.on('update', ({ added, updated, removed }: any, origin: unknown) => {
      if (origin === 'remote') return
      const changed = [...added, ...updated, ...removed]
      this.send('aw', { f: fileId, u: toB64(encodeAwarenessUpdate(d.awareness, changed)) })
    })
    this.docs.set(fileId, d)
    this.requestSync(d)
    return d
  }

  async close(fileId: string) {
    const d = this.docs.get(fileId)
    if (!d) return
    await d.flush()
    removeAwarenessStates(d.awareness, [d.ydoc.clientID], 'local')
    this.docs.delete(fileId)
    d.undo.destroy()
    d.awareness.destroy()
    d.ydoc.destroy()
  }

  async flushAll() {
    await Promise.all([...this.docs.values()].map((d) => d.flush()))
  }

  async destroy() {
    for (const id of [...this.docs.keys()]) await this.close(id)
    if (this.channel) await sb.removeChannel(this.channel)
    this.channel = null
  }
}
