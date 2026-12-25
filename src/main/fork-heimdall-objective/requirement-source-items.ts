import {
  REQUIREMENTS_MAX,
  type RequirementKind,
  type RequirementLineRange
} from '../../shared/fork-heimdall-objective/requirement-contract'
import { scenariosIn, type Scenario } from '../../packages/plugin-sdk/scenario-text'
import { objectiveResultDigest } from './execution-context'

export type RequirementSourceItem = {
  itemId: string
  text: string
  kind: RequirementKind
  range: RequirementLineRange
}

export type RequirementSourceItems = {
  items: RequirementSourceItem[]
  uncaptured: RequirementLineRange[]
}

type DraftItem = {
  lines: string[]
  range: RequirementLineRange
  /** Set when the item is named by its heading instead of its first words. */
  scenario?: Scenario
}

const LIST_ITEM = /^(\s*)(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(\S.*)$/u
const HEADING = /^\s{0,3}#{1,6}\s/u
const THEMATIC_BREAK = /^ {0,3}([-*_])\1{2,}\s*$/u
const FENCE = /^\s*(?:```|~~~)/u
const EXPLICIT_ID = /^[[(]?([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*-\d+)[\])]?(?:[:.)]|\s|$)/u
const TITLE = /^\*{0,2}([^:*]{1,120}?)\*{0,2}:\s+\S/u
const TITLE_MAX_LENGTH = 120
const PRESERVE =
  /\b(?:must not|do not|don't|never|without (?:breaking|changing|losing)|preserve|keep(?:s)? working|remain(?:s)? unchanged|unchanged|backward[- ]compatible)\b/iu

function indentOf(line: string): number {
  return line.length - line.trimStart().length
}

/** Survives reordering and rewording: an explicit ID first, then a title, then the exact words. */
function itemIdentity(text: string): string {
  const explicit = EXPLICIT_ID.exec(text)?.[1]
  if (explicit !== undefined) {
    return `id:${explicit.toUpperCase()}`
  }
  const title = TITLE.exec(text)?.[1]?.trim().toLowerCase()
  return title ? `title:${title}` : wordingIdentity(text)
}

function wordingIdentity(text: string): string {
  return `text:${objectiveResultDigest(text).slice(0, 16)}`
}

function draftIdentity({ scenario }: DraftItem, text: string): string {
  if (!scenario) {
    return itemIdentity(text)
  }
  if (!scenario.id.startsWith('scenario:')) {
    return `id:${scenario.id}`
  }
  const { title } = scenario
  return title && title.length <= TITLE_MAX_LENGTH
    ? `title:${title.toLowerCase()}`
    : wordingIdentity(text)
}

/** Lines of neighbours, kept apart where a scenario would take the next item for a part of itself. */
function joinedLines(group: readonly DraftItem[]): string[] {
  const apart = new Set<number>()
  for (;;) {
    const lines: string[] = []
    const starts = group.map((item, at) => {
      lines.push(...(apart.has(at) ? ['', '---'] : []), ...item.lines)
      return lines.length - item.lines.length + 1
    })
    const taken = scenariosIn(lines.join('\n'))
      .map(({ range }) =>
        starts.findIndex((line) => line > range.startLine && line <= range.endLine)
      )
      .filter((at) => at !== -1 && !apart.has(at))
    if (taken.length === 0) {
      return lines
    }
    taken.forEach((at) => apart.add(at))
  }
}

/** Consecutive items share a requirement once there are too many, so none is ever left out. */
function groupWithinLimit(items: readonly DraftItem[], limit: number): DraftItem[] {
  if (items.length <= limit) {
    return [...items]
  }
  const size = Math.ceil(items.length / limit)
  const groups: DraftItem[] = []
  for (let start = 0; start < items.length; start += size) {
    const group = items.slice(start, start + size)
    groups.push({
      ...group[0],
      lines: joinedLines(group),
      range: {
        startLine: group[0].range.startLine,
        endLine: group.at(-1)!.range.endLine
      }
    })
  }
  return groups
}

function withinLimit(ranges: readonly RequirementLineRange[]): RequirementLineRange[] {
  const last = ranges.at(-1)
  return last && ranges.length > REQUIREMENTS_MAX
    ? [
        ...ranges.slice(0, REQUIREMENTS_MAX - 1),
        { startLine: ranges[REQUIREMENTS_MAX - 1].startLine, endLine: last.endLine }
      ]
    : [...ranges]
}

function identified(drafts: readonly DraftItem[]): RequirementSourceItem[] {
  const texts = drafts.map((draft) => draft.lines.join('\n').trim())
  const identities = drafts.map((draft, index) => draftIdentity(draft, texts[index]))
  const shared = new Set(
    identities.filter((identity, index) => identities.indexOf(identity) !== index)
  )
  const issued = new Set<string>()
  return drafts.map((draft, index) => {
    const text = texts[index]
    // a title or ID used twice names neither item, so both fall back to their exact words
    const base = shared.has(identities[index]) ? wordingIdentity(text) : identities[index]
    let itemId = base
    for (let copy = 2; issued.has(itemId); copy += 1) {
      itemId = `${base}#${copy}`
    }
    issued.add(itemId)
    return { itemId, text, kind: PRESERVE.test(text) ? 'preserve' : 'deliver', range: draft.range }
  })
}

/**
 * Splits a brief, plan or scenario list into one item per top-level list entry, nested lines
 * included. A heading that starts a complete scenario makes one item with all of its lines. Text
 * with neither is one item. Prose around the items is reported, never dropped quietly.
 */
export function readRequirementSourceItems(
  source: string,
  limit = REQUIREMENTS_MAX
): RequirementSourceItems {
  const lines = source.split(/\r?\n/u)
  const headed = new Map(
    scenariosIn(source)
      .filter(({ complete, range }) => complete && HEADING.test(lines[range.startLine - 1]))
      .map((scenario) => [scenario.range.startLine, scenario])
  )
  const drafts: DraftItem[] = []
  let scenarioEnd = 0
  const uncaptured: RequirementLineRange[] = []
  let listIndent: number | null = null
  let fenced = false
  let current: DraftItem | null = null
  let afterBlank = false

  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1
    if (lineNumber <= scenarioEnd) {
      continue
    }
    const scenario = headed.get(lineNumber)
    if (scenario) {
      const { range } = scenario
      scenarioEnd = range.endLine
      drafts.push({
        lines: lines.slice(index, scenarioEnd).map((text) => text.trimEnd()),
        range,
        scenario
      })
      current = null
      continue
    }
    const fence = FENCE.test(line)
    if (line.trim() === '') {
      afterBlank = true
      continue
    }
    const listed = fenced || fence ? null : LIST_ITEM.exec(line)
    const topLevel = listed !== null && (listIndent === null || listed[1].length <= listIndent)
    if (topLevel) {
      listIndent = listed[1].length
      current = { lines: [listed[2]], range: { startLine: lineNumber, endLine: lineNumber } }
      drafts.push(current)
    } else if (
      current !== null &&
      (fenced || (!HEADING.test(line) && (!afterBlank || indentOf(line) > (listIndent ?? 0))))
    ) {
      current.lines.push(line.trimEnd())
      current.range.endLine = lineNumber
    } else {
      current = null
      if (fenced || !(HEADING.test(line) || THEMATIC_BREAK.test(line))) {
        const last = uncaptured.at(-1)
        if (last && last.endLine === lineNumber - 1) {
          last.endLine = lineNumber
        } else {
          uncaptured.push({ startLine: lineNumber, endLine: lineNumber })
        }
      }
    }
    if (fence) {
      fenced = !fenced
    }
    afterBlank = false
  }

  if (drafts.length === 0) {
    const text = source.trim()
    return {
      items: text
        ? [
            {
              itemId: 'whole',
              text,
              kind: 'deliver',
              range: { startLine: 1, endLine: lines.length }
            }
          ]
        : [],
      uncaptured: []
    }
  }
  return {
    items: identified(groupWithinLimit(drafts, limit)),
    uncaptured: withinLimit(uncaptured)
  }
}
