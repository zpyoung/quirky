// Which of a project's entries a chat's next request gets: the ones about what it is working on, and
// no more than a few. Pure, so the inspector and the request can't disagree.

import {
  KNOWLEDGE_CONFIDENCES,
  KNOWLEDGE_LIMITS
} from '../../../shared/project-knowledge/project-knowledge'
import type { KnowledgeFocus } from '../../../shared/harness-bridge/project-knowledge-contract'
import { objectiveWords } from './objective-words'
import { matchesAnyGlob } from '../check-plan/check-policy'
import type { StoredKnowledge } from './knowledge-records'

/** One shared word is a coincidence more often than a topic. */
const FEWEST_WORDS = 2
const SYMBOL_SCORE = 100
const PATH_SCORE = 60
const WORD_SCORE = 10
/** A preference about the whole project applies to all of its work. */
const PREFERENCE_SCORE = 5

type Scored = { entry: StoredKnowledge; score: number; matched: string[] }

export function isInScope(path: string, scope: readonly string[]): boolean {
  return (
    scope.some((each) => path === each || path.startsWith(`${each}/`)) ||
    matchesAnyGlob(path, scope)
  )
}

function scored(entry: StoredKnowledge, focus: KnowledgeFocus, objective: Set<string>): Scored {
  const { scope, kind, text } = entry
  const files = focus.files.filter((file) => isInScope(file, scope.paths))
  const symbols = scope.symbols.filter((symbol) => focus.symbols.includes(symbol))
  const shared = objectiveWords([text, ...scope.symbols, ...scope.paths].join(' ')).filter((word) =>
    objective.has(word)
  )
  const words = shared.length >= FEWEST_WORDS ? shared : []
  const everywhere = scope.paths.length + scope.symbols.length === 0
  return {
    entry,
    score:
      symbols.length * SYMBOL_SCORE +
      files.length * PATH_SCORE +
      words.length * WORD_SCORE +
      (kind === 'preference' && everywhere ? PREFERENCE_SCORE : 0),
    matched: [...new Set([...symbols, ...files, ...words])].slice(0, 12)
  }
}

/** The entries about this work, best first, then those the last request held: taking one out makes a
 *  prompt cache read the whole chat again. Whether each may be sent is for its standing to say. */
export function relevantKnowledge(
  entries: readonly StoredKnowledge[],
  focus: KnowledgeFocus,
  goal: string | null,
  lastSent: ReadonlySet<string> = new Set()
): Scored[] {
  const objective = new Set(objectiveWords([...focus.words, goal ?? ''].join(' ')))
  const trust = ({ entry }: Scored): number =>
    (entry.basis === 'approved' ? 10 : 0) + KNOWLEDGE_CONFIDENCES.indexOf(entry.confidence)
  return entries
    .filter(({ status }) => status === 'active')
    .map((entry) => scored(entry, focus, objective))
    .filter(({ entry, score }) => score > 0 || lastSent.has(entry.id))
    .toSorted(
      (one, other) =>
        other.score - one.score ||
        trust(other) - trust(one) ||
        Number(lastSent.has(other.entry.id)) - Number(lastSent.has(one.entry.id)) ||
        one.entry.id.localeCompare(other.entry.id)
    )
}

/** Of `relevant` entries that may be sent, the first that fit together. */
export function boundedKnowledge<Entry extends { entry: StoredKnowledge }>(
  relevant: readonly Entry[],
  tokensOf: (text: string) => number
): Entry[] {
  const chosen: Entry[] = []
  let used = 0
  for (const each of relevant) {
    const tokens = tokensOf(each.entry.text)
    if (
      chosen.length < KNOWLEDGE_LIMITS.selected &&
      used + tokens <= KNOWLEDGE_LIMITS.selectedTokens
    ) {
      chosen.push(each)
      used += tokens
    }
  }
  return chosen
}
