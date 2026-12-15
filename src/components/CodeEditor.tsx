import { useEffect, useRef } from 'react'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view'
import { EditorState, Compartment, type Extension } from '@codemirror/state'
import { defaultKeymap, indentWithTab, history, historyKeymap } from '@codemirror/commands'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { StreamLanguage, syntaxHighlighting, defaultHighlightStyle, bracketMatching, foldGutter, indentOnInput } from '@codemirror/language'
import { closeBrackets, closeBracketsKeymap, autocompletion, type CompletionContext } from '@codemirror/autocomplete'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next'
import type { OpenDoc } from '../lib/collab'

const COMMANDS = [
  'section', 'subsection', 'subsubsection', 'paragraph', 'textbf', 'textit', 'emph', 'underline', 'cite', 'citep', 'citet',
  'parencite', 'textcite', 'autocite', 'ref', 'eqref', 'autoref', 'cref', 'label', 'includegraphics', 'caption', 'centering',
  'begin', 'end', 'item', 'footnote', 'url', 'href', 'input', 'include', 'usepackage', 'newcommand', 'renewcommand',
  'frac', 'sqrt', 'sum', 'int', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'lambda', 'mu', 'sigma', 'theta', 'hline',
  'toprule', 'midrule', 'bottomrule', 'multicolumn', 'multirow', 'textwidth', 'linewidth', 'maketitle', 'tableofcontents',
  'printbibliography', 'bibliography', 'bibliographystyle', 'addbibresource', 'noindent', 'newline', 'clearpage', 'appendix',
]
const ENVS = ['figure', 'table', 'tabular', 'itemize', 'enumerate', 'description', 'equation', 'align', 'abstract', 'center', 'quote', 'minipage', 'verbatim', 'lstlisting']

export type CiteKey = { key: string; title: string }

function latexCompletions(getKeys: () => CiteKey[]) {
  return (ctx: CompletionContext) => {
    const cite = ctx.matchBefore(/\\(?:[a-zA-Z]*cite[a-zA-Z]*\*?|nocite)(?:\[[^\]]*\])*\{[^}]*/)
    if (cite) {
      const start = Math.max(cite.text.lastIndexOf('{'), cite.text.lastIndexOf(',')) + 1
      return {
        from: cite.from + start + (cite.text[start] === ' ' ? 1 : 0),
        options: getKeys().map((k) => ({ label: k.key, detail: k.title.slice(0, 70), type: 'text' })),
        validFor: /^[^,}\s]*$/,
      }
    }
    const env = ctx.matchBefore(/\\(?:begin|end)\{[a-zA-Z*]*/)
    if (env) return { from: env.from + env.text.indexOf('{') + 1, options: ENVS.map((e) => ({ label: e, type: 'type' })) }
    const cmd = ctx.matchBefore(/\\[a-zA-Z]*/)
    if (cmd && (cmd.from < cmd.to || ctx.explicit)) return { from: cmd.from + 1, options: COMMANDS.map((c) => ({ label: c, type: 'keyword' })) }
    return null
  }
}

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '14px' },
  '.cm-scroller': { fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace", lineHeight: '1.55' },
  '.cm-content': { padding: '8px 0' },
  '.cm-gutters': { background: '#f7f8fa', borderRight: '1px solid #e3e6ea', color: '#98a0aa' },
  '.cm-activeLine': { background: '#f3f6fb' },
  '.cm-activeLineGutter': { background: '#eaeff6' },
  '.cm-ySelectionInfo': { fontFamily: 'IBM Plex Sans, system-ui, sans-serif', fontSize: '11px', padding: '1px 4px', opacity: 1, top: '-1.3em' },
})

function base(extra: Extension[], onSave: () => void, getKeys: () => CiteKey[], wrap: boolean): Extension[] {
  return [
    lineNumbers(), highlightActiveLineGutter(), foldGutter(), drawSelection(), highlightActiveLine(), indentOnInput(),
    bracketMatching(), closeBrackets(), highlightSelectionMatches(),
    StreamLanguage.define(stex), syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    autocompletion({ override: [latexCompletions(getKeys)] }),
    wrap ? EditorView.lineWrapping : [],
    keymap.of([
      { key: 'Mod-s', run: () => { onSave(); return true } },
      { key: 'Mod-Enter', run: () => { onSave(); return true } },
      ...closeBracketsKeymap, ...searchKeymap, indentWithTab, ...defaultKeymap,
    ]),
    theme,
    ...extra,
  ]
}

export function CodeEditor(props: {
  doc?: OpenDoc | null
  staticText?: string
  readOnly: boolean
  onCompile: () => void
  getKeys: () => CiteKey[]
  wrap: boolean
  jumpTo?: { line: number; n: number } | null
  onCursor?: (line: number) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const compileRef = useRef(props.onCompile)
  compileRef.current = props.onCompile
  const keysRef = useRef(props.getKeys)
  keysRef.current = props.getKeys
  const cursorRef = useRef(props.onCursor)
  cursorRef.current = props.onCursor

  useEffect(() => {
    const ro = new Compartment()
    const doc = props.doc
    const extra: Extension[] = [
      ro.of([EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly)]),
      EditorView.updateListener.of((u) => {
        if (u.selectionSet) cursorRef.current?.(u.state.doc.lineAt(u.state.selection.main.head).number)
      }),
    ]
    if (doc) extra.push(yCollab(doc.text, doc.awareness, { undoManager: doc.undo }), keymap.of(yUndoManagerKeymap))
    else extra.push(history(), keymap.of(historyKeymap))
    const state = EditorState.create({
      doc: doc ? doc.text.toString() : props.staticText ?? '',
      extensions: base(extra, () => compileRef.current(), () => keysRef.current(), props.wrap),
    })
    const v = new EditorView({ state, parent: host.current! })
    view.current = v
    v.focus()
    return () => { v.destroy(); view.current = null }
  }, [props.doc, props.staticText, props.readOnly, props.wrap])

  useEffect(() => {
    const v = view.current
    if (!v || !props.jumpTo) return
    const ln = Math.min(Math.max(props.jumpTo.line, 1), v.state.doc.lines)
    const pos = v.state.doc.line(ln).from
    v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
    v.focus()
  }, [props.jumpTo])

  return <div className="cm-host" ref={host} />
}
