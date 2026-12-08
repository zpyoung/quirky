import { z } from 'zod'
import { AVATAR_VERBS } from '../../shared/avatar/avatar-verbs'
import type { AvatarVerb } from '../../shared/avatar/avatar-verb-definition'

export const AVATAR_VERB_SEARCH_DEFAULT_LIMIT = 8
export const AVATAR_VERB_SEARCH_MAX_LIMIT = 15

export type AvatarVerbMatch = {
  name: string
  summary: string
  tier: 'core' | 'found'
  args: unknown
  floor: string
}

const NAME_TOKEN_SCORE = 5
const NAME_SUBSTRING_SCORE = 3
const KEYWORD_PHRASE_SCORE = 4
const KEYWORD_TOKEN_SCORE = 2
const SUMMARY_TOKEN_SCORE = 1

const FLOOR_BY_VERB: Readonly<Record<string, string>> = {
  'agent.message': 'Holds when you messaged that agent in the last 5 minutes or are viewing it.',
  'question.answer': 'Holds unless a confirmed rule of yours covers the question.',
  'approval.respond':
    'Deny runs; approve holds when what it approves would itself hold, unless a rule names it.',
  'settings.set': 'Always holds.',
  'avatar.check': 'Never holds.',
  'verbs.find': 'Never holds.'
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 1)
}

function describeFloor(verb: AvatarVerb): string {
  const known = FLOOR_BY_VERB[verb.name]
  if (known !== undefined) {
    return known
  }
  if (verb.effect === 'read') {
    return 'Never holds.'
  }
  if (verb.authority === 'free') {
    return 'Runs on its own, with a log row.'
  }
  if (verb.binding === 'rpc' && verb.destructive) {
    return 'Holds as destructive, unless a rule of yours allows it.'
  }
  return 'Holds when it acts outside what this turn is about, or starts work from the inbox.'
}

function scoreVerb(verb: AvatarVerb, wanted: readonly string[], phrase: string): number {
  const nameTokens = tokens(verb.name)
  const summaryTokens = new Set(tokens(verb.summary))
  const keywordTokens = new Set(verb.keywords.flatMap((keyword) => tokens(keyword)))
  let score = 0
  for (const token of wanted) {
    if (nameTokens.includes(token)) {
      score += NAME_TOKEN_SCORE
    } else if (verb.name.toLowerCase().includes(token)) {
      score += NAME_SUBSTRING_SCORE
    }
    if (keywordTokens.has(token)) {
      score += KEYWORD_TOKEN_SCORE
    }
    if (summaryTokens.has(token)) {
      score += SUMMARY_TOKEN_SCORE
    }
  }
  for (const keyword of verb.keywords) {
    if (phrase.includes(keyword.toLowerCase())) {
      score += KEYWORD_PHRASE_SCORE
    }
  }
  return score
}

function argsSchemaOf(verb: AvatarVerb): unknown {
  try {
    return z.toJSONSchema(verb.args, { unrepresentable: 'any' })
  } catch {
    return {}
  }
}

/**
 * The catalog verbs that best fit a need, by plain token scoring over name, summary and keywords.
 * Ties keep catalog order, so the same need always gives the same answer. No model is involved.
 */
export function findAvatarVerbs(need: string, limit?: number): AvatarVerbMatch[] {
  const wanted = [...new Set(tokens(need))]
  const phrase = need.toLowerCase()
  const cap = Math.min(limit ?? AVATAR_VERB_SEARCH_DEFAULT_LIMIT, AVATAR_VERB_SEARCH_MAX_LIMIT)
  return AVATAR_VERBS.map((verb, index) => ({
    verb,
    index,
    score: scoreVerb(verb, wanted, phrase)
  }))
    .filter((entry) => entry.score > 0)
    .toSorted((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, cap)
    .map(({ verb }) => ({
      name: verb.name,
      summary: verb.summary,
      tier: verb.tier,
      args: argsSchemaOf(verb),
      floor: describeFloor(verb)
    }))
}
