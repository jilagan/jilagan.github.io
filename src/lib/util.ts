const TZ = 'Asia/Manila'
export const fmtDateTime = (s?: string | null) => s ? new Date(s).toLocaleString('en-PH', { timeZone: TZ, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''

export function ago(s?: string | null) {
  if (!s) return ''
  const d = (Date.now() - new Date(s).getTime()) / 1000
  if (d < 60) return 'just now'
  if (d < 3600) return `${Math.floor(d / 60)} min ago`
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`
  if (d < 86400 * 30) return `${Math.floor(d / 86400)} d ago`
  return fmtDateTime(s)
}

export function toB64(u: Uint8Array): string {
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}
export function fromB64(s: string): Uint8Array {
  const b = atob(s)
  const u = new Uint8Array(b.length)
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i)
  return u
}

export const TEXT_EXT = /\.(tex|bib|cls|sty|bst|bbx|cbx|txt|md|csv|tsv|dat|clo|def|cfg|ltx|dtx|ins|latexmkrc|tikz|pgf|json|yaml|yml|lua|py|r)$/i
export const isTextPath = (p: string) => TEXT_EXT.test(p) || !/\.[^/]+$/.test(p)

export function cleanPath(p: string) {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').replace(/[^A-Za-z0-9_./ -]/g, '_').replace(/(^|\/)\.\.(?=\/|$)/g, '$1_')
}

const COLORS = ['#c2410c', '#0369a1', '#15803d', '#7e22ce', '#be123c', '#a16207', '#0f766e', '#4338ca']
export function colorFor(s: string) {
  let h = 0
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return COLORS[h % COLORS.length]
}
export function initials(name: string) {
  const parts = name.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts[1]?.[0] ?? '')).toUpperCase()
}
