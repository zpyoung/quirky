import type {
  LedgerEntry,
  LensRoundExtraMember,
  LensRoundMode,
  LensSpec
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { effectiveSeverity } from './rulings-ledger'

export type LensBriefInput = {
  lens: LensSpec
  skillPointer: string | null
  depth: 'standard' | 'deep'
  round: number
  mode: LensRoundMode
  rangeBase: string
  rangeHead: string
  memberKey?: string
  memberPath?: string
  extraMembers?: readonly LensRoundExtraMember[]
  criteria: string
  dismissed: readonly LedgerEntry[]
  closureOpen: readonly LedgerEntry[]
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function describeFinding(entry: LedgerEntry): string {
  const { finding } = entry
  const where = finding.location ? ` at ${finding.location}` : ''
  return `${finding.id}: ${oneLine(finding.title)} [${finding.category}]${where}`
}

/**
 * Builds a lens session's brief from the lens definition, the range, the criteria and the ledger.
 * It takes no implementer report or orchestrator text, so none can reach a reviewer.
 */
export function buildLensBrief(input: LensBriefInput): string {
  const { lens } = input
  const extras = input.extraMembers ?? []
  const primary =
    extras.length > 0 && input.memberKey && input.memberPath
      ? ` (${input.memberKey} at ${input.memberPath})`
      : ''
  const lines: string[] = [
    `You are the "${lens.name}" review lens (lens id ${lens.id}). You are a read-only reviewer: do not edit files, commit, or change repository state.`,
    `Round ${input.round} (${input.mode}), depth: ${input.depth}.`,
    `Review range${primary}: git diff ${input.rangeBase}..${input.rangeHead}`
  ]
  if (extras.length > 0) {
    lines.push('Also review every one of these members, running each diff in its own checkout:')
    for (const extra of extras) {
      lines.push(
        `- ${extra.memberKey} at ${extra.memberPath}: git diff ${extra.rangeBase}..${extra.rangeHead}`
      )
    }
  }
  if (input.skillPointer) {
    lines.push(`Skill to load: ${input.skillPointer}`)
  }
  if (lens.prompt) {
    lines.push('', 'Lens instructions:', lens.prompt)
  }
  lines.push('', 'Criteria (verbatim):', input.criteria)

  if (input.dismissed.length > 0) {
    lines.push(
      '',
      'Dismissed findings. Do not report these again; never reuse one of these ids for a different finding:'
    )
    for (const entry of input.dismissed) {
      lines.push(`- ${describeFinding(entry)} -- dismissed: ${oneLine(entry.ruling?.reason ?? '')}`)
    }
  }

  if (input.mode === 'closure') {
    lines.push(
      '',
      'Verify these earlier findings of yours. Re-report each one that is still present, under its original id; leave out any that is fixed.'
    )
    for (const entry of input.closureOpen) {
      lines.push(`- ${describeFinding(entry)} (severity ${effectiveSeverity(entry)})`)
    }
    if (input.closureOpen.length === 0) {
      lines.push('- (none open)')
    }
  }

  lines.push(
    '',
    `Report with \`quirky workstream stage lens-report --file <path>\`. The file is JSON: { lensId: "${lens.id}", sessionId, status: "reported" | "not-reviewable", findings, suppressedCount, contestedCount, advisoryCount }.`,
    `Each finding: { id, lensId, title, detail, severity: CRITICAL | HIGH | MEDIUM | LOW, confidence: HIGH | MEDIUM | LOW, category, location, evidence: string[] }. Finding ids must start with "${lens.idPrefix}" (for example ${lens.idPrefix}1).`,
    'Use status "not-reviewable" when you could not review the range.'
  )
  return lines.join('\n')
}
