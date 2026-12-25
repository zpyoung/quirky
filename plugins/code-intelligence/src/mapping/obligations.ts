import { scenariosAcross, type Scenario } from '@quirky/plugin-sdk/scenario-text'
import { digestOf } from '../content-digest'
import type { StaleReason } from './mapping-contract'
import type { StoredMapping } from './mapping-store'
import type { ApprovedScope } from './requirement-provider'

const FENCE = /^\s*(?:```|~~~)/
const HEADING = /^ {0,3}#{1,6}\s/
const THEMATIC_BREAK = /^ {0,3}([-*_])\1{2,}\s*$/

type Requirement = ApprovedScope['requirements'][number]
type LineRange = { startLine: number; endLine: number }

/** One scenario, or what a requirement says outside its complete scenarios. */
export type Obligation = {
  /** Names it within one approved revision, because the ID of its requirement can change. */
  id: string
  requirement: Omit<Requirement, 'text'>
  scenario: Omit<Scenario, 'complete'> | null
  /** Approved text that no complete scenario covers, so that nobody loses sight of it. */
  rest: {
    reason: 'other_text' | 'incomplete_scenario'
    text: string
    ranges: LineRange[]
  } | null
  /** Covers what a link was made for, and nothing next to it. */
  digest: string
}

/** What the current approval says about the obligation a link was made for. */
export type Standing =
  | { state: 'same' | 'unread' | 'unavailable' }
  | { state: 'changed' | 'gone'; reason: StaleReason }

type Named = { requirementId: string; scenarioId: string | null }

function covers({ requirement, scenario }: Obligation, named: Named): boolean {
  return named.scenarioId === null
    ? scenario === null && requirement.id === named.requirementId
    : scenario?.id === named.scenarioId
}

function restOf(text: string, scenarios: readonly Scenario[]): Obligation['rest'] {
  const complete = scenarios.filter((one) => one.complete)
  const covered = (line: number) =>
    complete.some(({ range }) => line >= range.startLine && line <= range.endLine)
  let fenced = false
  const lines = text.split(/\r?\n/).map((words, at) => {
    const fence = FENCE.test(words)
    const blank = words.trim() === '' || (!fenced && THEMATIC_BREAK.test(words))
    const bare = blank || (!fenced && !fence && HEADING.test(words))
    fenced = fence ? !fenced : fenced
    return { words, line: at + 1, blank, bare, covered: covered(at + 1) }
  })
  const left = lines.filter((one) => !one.covered)
  // A title on its own asks for nothing, unless it is all that the owner approved.
  if (left.every(({ bare }) => bare) && complete.length > 0) {
    return null
  }
  const ranges: LineRange[] = []
  for (const { line } of left.filter(({ blank }) => !blank)) {
    const last = ranges.at(-1)
    const joined = last && lines.slice(last.endLine, line - 1).every((one) => !one.covered)
    if (last && joined) {
      last.endLine = line
    } else {
      ranges.push({ startLine: line, endLine: line })
    }
  }
  return {
    reason: scenarios.length > complete.length ? 'incomplete_scenario' : 'other_text',
    text: ranges
      .map(({ startLine, endLine }) =>
        lines
          .slice(startLine - 1, endLine)
          .map(({ words }) => words.trimEnd())
          .join('\n')
      )
      .join('\n\n'),
    ranges
  }
}

/** Everything the owner approved for one objective, in the approved order, with nothing left out. */
export class ApprovedObligations {
  readonly list: Obligation[]
  private readonly requirementIds: ReadonlySet<string>

  constructor(private readonly scope: ApprovedScope) {
    const { requirements } = scope
    const scenarios = scenariosAcross(requirements.map(({ text }) => text))
    this.requirementIds = new Set(requirements.map(({ id }) => id))
    this.list = requirements.flatMap(({ text, ...requirement }, at): Obligation[] => {
      const found = scenarios[at] ?? []
      const complete = new Map(
        // Two scenarios with the same words ask for the same thing.
        found.filter((one) => one.complete).map((one) => [one.id, one])
      )
      const rest = restOf(text, found)
      return [
        ...[...complete.values()].map(({ complete: _complete, ...scenario }) => ({
          id: digestOf([requirement.id, scenario.id]),
          requirement,
          scenario,
          rest: null,
          digest: digestOf([scenario.title, scenario.given, scenario.when, scenario.outcome])
        })),
        ...(rest
          ? [
              {
                id: digestOf([requirement.id, null]),
                requirement,
                scenario: null,
                rest,
                digest: digestOf(rest.text)
              }
            ]
          : [])
      ]
    })
  }

  find(named: Named): Obligation | null {
    const found = this.list.filter((one) => covers(one, named))
    return (
      found.find(({ requirement }) => requirement.id === named.requirementId) ?? found[0] ?? null
    )
  }

  knowsRequirement(id: string): boolean {
    return this.requirementIds.has(id)
  }

  /** Whether a link belongs beside this obligation. Each link belongs beside one at most. */
  isFor(mapping: StoredMapping, { id }: Pick<Obligation, 'id'>): boolean {
    return this.find(mapping)?.id === id
  }

  standingOf(mapping: StoredMapping): Standing {
    const { scenarioId, requirementId, obligationDigest } = mapping
    const known = this.find(mapping)
    if (known) {
      return known.digest === obligationDigest
        ? { state: 'same' }
        : {
            state: 'changed',
            reason: scenarioId === null ? 'requirement_changed' : 'scenario_changed'
          }
    }
    const listed = this.requirementIds.has(requirementId)
    // A scenario keeps its ID when it moves to another requirement, which can be one nobody read.
    if (!this.scope.complete && (scenarioId !== null || !listed)) {
      return { state: 'unread' }
    }
    return {
      state: 'gone',
      reason: !listed
        ? 'requirement_retired'
        : scenarioId === null
          ? 'requirement_changed'
          : 'scenario_gone'
    }
  }
}
