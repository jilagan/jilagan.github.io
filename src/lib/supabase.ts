import { createClient } from '@supabase/supabase-js'

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY as string
export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storageKey: 'write-papers-auth' },
})

export async function must<T>(p: PromiseLike<{ data: T; error: any }>): Promise<NonNullable<T>> {
  const { data, error } = await p
  if (error) throw new Error(error.message || String(error))
  return data as NonNullable<T>
}

export function appUrl() {
  return window.location.origin + import.meta.env.BASE_URL
}

export async function signInWithGoogle() {
  await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: 'https://jgsom-requests.pages.dev/write-auth.html', queryParams: { hd: 'ateneo.edu', prompt: 'select_account' } },
  })
}

export async function callFn(name: string, body: unknown): Promise<Response> {
  const { data } = await sb.auth.getSession()
  const token = data.session?.access_token
  return fetch(`${SUPABASE_URL}/functions/v1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
}

export type Project = {
  id: string; name: string; owner: string; template: string | null; main_file: string; compiler: string
  zotero_library: string | null; zotero_collection: string | null; zotero_format: string
  zotero_requested_at: string | null; zotero_synced_at: string | null; zotero_error: string | null
  created_at: string; updated_at: string
}
export type Member = { project_id: string; email: string; role: 'owner' | 'editor' | 'viewer'; name: string | null; created_at: string }
export type FileRow = {
  id: string; project_id: string; path: string; kind: 'text' | 'binary'; managed: string | null
  size: number | null; updated_at: string
}
