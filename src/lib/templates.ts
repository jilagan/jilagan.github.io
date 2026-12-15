import data from './templates.json'
export type Template = { id: string; label: string; fmt: 'bibtex' | 'biblatex'; files: Record<string, string> }
export const TEMPLATES = data as Template[]
