import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { sb, signInWithGoogle } from './lib/supabase'
import { colorFor } from './lib/util'
import type { Me } from './lib/collab'
import { Dashboard } from './pages/Dashboard'
import { EditorPage } from './pages/Editor'

function useHash() {
  const [h, setH] = useState(window.location.hash)
  useEffect(() => {
    const f = () => setH(window.location.hash)
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  return h
}

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const hash = useHash()

  useEffect(() => {
    sb.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = sb.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    // Return to the paper link that was opened before sign-in.
    if (session && sessionStorage.getItem('write-return')) {
      const r = sessionStorage.getItem('write-return')!
      sessionStorage.removeItem('write-return')
      if (r.startsWith('#/')) window.location.hash = r
    }
    if (session && window.location.search.includes('code=')) history.replaceState(null, '', window.location.pathname + window.location.hash)
  }, [session])

  if (session === undefined) return <div className="center muted">Loading…</div>
  if (!session) return <Login />

  const u = session.user
  const email = (u.email ?? '').toLowerCase()
  const me: Me = { email, name: (u.user_metadata?.full_name || u.user_metadata?.name || email) as string, color: colorFor(email) }

  const m = hash.match(/^#\/p\/([0-9a-f-]{36})/)
  if (m) return <EditorPage key={m[1]} projectId={m[1]} me={me} />
  return <Dashboard me={me} avatar={u.user_metadata?.avatar_url as string | undefined} />
}

function Login() {
  const err = new URLSearchParams(window.location.search).get('error_description') || new URLSearchParams(window.location.hash.slice(1)).get('error_description')
  return (
    <div className="login">
      <div className="login-card">
        <div className="logo">W</div>
        <h1>Write</h1>
        <p className="muted">LaTeX papers with live PDF preview, co-authors and Zotero references.</p>
        {err && <p className="error">{err.includes('Ateneo') ? 'Sign in with your Ateneo Google account.' : err}</p>}
        <button className="google" onClick={() => {
          if (window.location.hash.startsWith('#/p/')) sessionStorage.setItem('write-return', window.location.hash)
          signInWithGoogle()
        }}>
          <svg width="18" height="18" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" /><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" /><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" /><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" /></svg>
          Sign in with Google
        </button>
        <p className="fine">Use your Ateneo Google account.</p>
      </div>
    </div>
  )
}
