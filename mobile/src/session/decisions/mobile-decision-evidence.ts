import {
  asItems,
  asNumber,
  asString,
  asStrings,
  type NodeProps
} from '../../../../src/shared/view-spec/view-prop-readers'
import type { ViewNode, ViewNodeType } from '../../../../src/shared/view-spec/view-spec-types'
import type { Translate } from '../../i18n/mobile-i18n'

export type DecisionEvidenceTone = 'neutral' | 'good' | 'warn' | 'bad'

export type DecisionEvidenceRow = {
  label: string
  /** Read after the label, each on its own line. */
  lines: { text: string; strong?: true }[]
  tone?: DecisionEvidenceTone
}

/** What one content node of a decision says, in a shape a narrow screen can hold. */
export type DecisionEvidence =
  | { kind: 'markdown'; text: string }
  | { kind: 'note'; text: string; tone: DecisionEvidenceTone }
  | { kind: 'rows'; rows: DecisionEvidenceRow[] }
  | { kind: 'code'; title: string; text: string; notes: DecisionEvidenceRow[] }
  /** Drawn on the desktop only: its name, and its own words for itself when it has some. */
  | { kind: 'desktop-only'; name: string; words: string }

const row = (
  label: string,
  texts: readonly string[],
  tone?: DecisionEvidenceTone
): DecisionEvidenceRow => ({
  label,
  lines: texts.filter((text) => text !== '').map((text) => ({ text })),
  ...(tone ? { tone } : {})
})

const withUnit = (value: unknown, unit: unknown): string =>
  [asString(value), asString(unit)].filter((part) => part !== '').join(' ')

function toneOf(value: unknown): DecisionEvidenceTone {
  return value === 'good' || value === 'warn' || value === 'bad' ? value : 'neutral'
}

function stateWords(state: unknown, t: Translate): { word: string; tone: DecisionEvidenceTone } {
  switch (state) {
    case 'ok':
      return { word: t('session.decision.state.ok', 'OK'), tone: 'good' }
    case 'done':
      return { word: t('session.decision.state.done', 'Done'), tone: 'good' }
    case 'warn':
      return { word: t('session.decision.state.warn', 'Warning'), tone: 'warn' }
    case 'bad':
    case 'failed':
      return { word: t('session.decision.state.failed', 'Failed'), tone: 'bad' }
    case 'active':
      return { word: t('session.decision.state.active', 'In progress'), tone: 'neutral' }
    default:
      return { word: t('session.decision.state.pending', 'Pending'), tone: 'neutral' }
  }
}

function fileWords(status: unknown, t: Translate): string {
  switch (status) {
    case 'added':
      return t('session.decision.file.added', 'Added')
    case 'modified':
      return t('session.decision.file.modified', 'Modified')
    case 'deleted':
      return t('session.decision.file.deleted', 'Deleted')
    case 'renamed':
      return t('session.decision.file.renamed', 'Renamed')
    default:
      return t('session.decision.file.touched', 'Touched')
  }
}

/** Each table row as its first cell, then every other cell under the name of its column. */
function tableRows(props: NodeProps): DecisionEvidenceRow[] {
  const columns = asStrings(props.columns)
  const rows = Array.isArray(props.rows) ? props.rows : []
  return rows.map((cells) => {
    const [first = '', ...rest] = asStrings(cells)
    return row(
      columns.length > 1 ? `${columns[0]}: ${first}` : first,
      rest.map((cell, index) => `${columns[index + 1] ?? ''}: ${cell}`)
    )
  })
}

function matrixRows(props: NodeProps): DecisionEvidenceRow[] {
  const columns = asStrings(props.columns)
  return asItems(props.rows).map((entry) => {
    const highlighted = new Set(asStrings(entry.highlight))
    return {
      label: asString(entry.label),
      lines: asStrings(entry.cells).map((cell, index) => {
        const column = columns[index] ?? ''
        return {
          text: `${column}: ${cell}`,
          ...(highlighted.has(column) ? { strong: true as const } : {})
        }
      })
    }
  })
}

function plotRows(props: NodeProps, t: Translate): DecisionEvidenceRow[] {
  return asItems(props.series).map((series) => {
    const ys = asItems(series.points).flatMap((point) => asNumber(point.y) ?? [])
    return row(asString(series.label), [
      t('session.decision.plotRange', '{{count}} points, from {{low}} to {{high}} {{unit}}', {
        count: ys.length,
        low: ys.reduce((low, y) => Math.min(low, y), Number.POSITIVE_INFINITY),
        high: ys.reduce((high, y) => Math.max(high, y), Number.NEGATIVE_INFINITY),
        unit: asString(props.yLabel)
      }).trim()
    ])
  })
}

const rowsOf = (rows: DecisionEvidenceRow[]): DecisionEvidence => ({ kind: 'rows', rows })

type EvidenceNodeType = Exclude<ViewNodeType, 'stack' | 'columns' | 'section' | 'button' | 'field'>

/** Null for a layout or control node, which the card draws itself. */
export function decisionEvidence(node: ViewNode, t: Translate): DecisionEvidence | null {
  switch (node.type) {
    case 'stack':
    case 'columns':
    case 'section':
    case 'button':
    case 'field':
      return null
    default:
      return evidenceOf(node.type, node.props ?? {}, t)
  }
}

function evidenceOf(type: EvidenceNodeType, props: NodeProps, t: Translate): DecisionEvidence {
  switch (type) {
    case 'markdown':
      return { kind: 'markdown', text: asString(props.text) }
    case 'callout':
      return { kind: 'note', text: asString(props.text), tone: toneOf(props.tone) }
    case 'kv':
      return rowsOf(
        asItems(props.items).map((item) => row(asString(item.key), [asString(item.value)]))
      )
    case 'stat':
      return rowsOf([
        row(
          asString(props.label),
          [asString(props.value), asString(props.delta)],
          toneOf(props.tone)
        )
      ])
    case 'status-list':
      return rowsOf(
        asItems(props.items).map((item) => {
          const { word, tone } = stateWords(item.state, t)
          return row(asString(item.label), [word, asString(item.detail)], tone)
        })
      )
    case 'steps':
      return rowsOf(
        asItems(props.items).map((item) => {
          const { word, tone } = stateWords(item.state, t)
          return row(asString(item.text), [word], tone)
        })
      )
    case 'table':
      return rowsOf(tableRows(props))
    case 'matrix':
      return rowsOf(matrixRows(props))
    case 'bar-chart':
      return rowsOf(
        asItems(props.series).map((entry) =>
          row(asString(entry.label), [withUnit(entry.value, props.unit)])
        )
      )
    case 'line-chart':
      return rowsOf(
        asItems(props.points).map((point) =>
          row(asString(point.x), [withUnit(point.y, props.unit)])
        )
      )
    case 'plot':
      return rowsOf(plotRows(props, t))
    case 'timeline':
      return rowsOf(
        asItems(props.items).map((item) =>
          row(
            asString(item.label),
            [[asString(item.start), asString(item.end)].filter((part) => part !== '').join(' – ')],
            toneOf(item.tone)
          )
        )
      )
    case 'board':
      return rowsOf(
        asItems(props.columns).map((column) =>
          row(
            asString(column.title),
            asItems(column.cards).map((card) =>
              [asString(card.title), asString(card.detail)].filter((part) => part !== '').join(': ')
            )
          )
        )
      )
    case 'file-map':
      return rowsOf(
        asItems(props.entries).map((entry) =>
          row(asString(entry.path), [fileWords(entry.status, t), asString(entry.note)])
        )
      )
    case 'code':
      return { kind: 'code', title: '', text: asString(props.text), notes: [] }
    case 'file-diff':
      return { kind: 'code', title: asString(props.path), text: asString(props.diff), notes: [] }
    case 'annotated-code':
      return {
        kind: 'code',
        title: '',
        text: asString(props.code),
        notes: asItems(props.notes).map((note) =>
          row(t('session.decision.codeLines', 'Lines {{lines}}', { lines: asString(note.lines) }), [
            asString(note.note)
          ])
        )
      }
    case 'diagram':
      return {
        kind: 'desktop-only',
        name: t('session.decision.kind.diagram', 'Diagram'),
        words: asString(props.caption)
      }
    case 'image':
      return {
        kind: 'desktop-only',
        name: t('session.decision.kind.image', 'Image'),
        words: [asString(props.alt), asString(props.caption)]
          .filter((part) => part !== '')
          .join('. ')
      }
    case 'sketch':
      return {
        kind: 'desktop-only',
        name: t('session.decision.kind.sketch', 'Sketch'),
        words: asItems(props.shapes)
          .map((shape) => asString(shape.label))
          .filter((label) => label !== '')
          .join(', ')
      }
    case 'html':
    case 'live-preview':
      return {
        kind: 'desktop-only',
        name: t('session.decision.kind.preview', 'Preview'),
        words: asString(props.caption)
      }
  }
}

const DESKTOP_ONLY: ReadonlySet<ViewNodeType> = new Set([
  'diagram',
  'image',
  'sketch',
  'html',
  'live-preview'
])

/** Whether some of what the decision shows is not drawn here. */
export function hasDesktopOnlyEvidence(node: ViewNode): boolean {
  return DESKTOP_ONLY.has(node.type) || (node.children ?? []).some(hasDesktopOnlyEvidence)
}
