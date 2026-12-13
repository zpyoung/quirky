// The tools that let a Mercury profile's chats save notes and propose skills, added to their grant
// only once you opt that profile in. Nothing a profile learned, imported or was delegated ever adds
// a tool here: a skill's requested tool access is shown for review and granted by nothing.

import type { MercuryLearningOptIns } from '../../shared/mercury-learning'
import {
  emptyMercuryPolicyGrant,
  type MercuryPolicyGrant,
  type MercuryToolGrant
} from '../mercury/mercury-execution-policy'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'

/** Not required, so an owner that withholds one still binds the chat, without it. */
export const MERCURY_NOTE_WRITE_TOOL: MercuryToolGrant = {
  name: 'memory',
  source: 'memory',
  required: false
}
export const MERCURY_SKILL_DRAFT_TOOL: MercuryToolGrant = {
  name: 'skill_manage',
  source: 'builtin',
  required: false
}

/** `grant` with the tools `optIns` turn on added; unchanged, including undefined, when none are. */
export function withLearningGrants(
  ref: MercuryProfileRef,
  grant: MercuryPolicyGrant | undefined,
  optIns: MercuryLearningOptIns
): MercuryPolicyGrant | undefined {
  const wanted = [
    ...(optIns.noteWrites ? [MERCURY_NOTE_WRITE_TOOL] : []),
    ...(optIns.skillDrafts ? [MERCURY_SKILL_DRAFT_TOOL] : [])
  ]
  if (wanted.length === 0) {
    return grant
  }
  const base = grant ?? emptyMercuryPolicyGrant(ref.role)
  const named = new Set(base.tools.map((tool) => `${tool.source}\u0000${tool.name}`))
  const added = wanted.filter((tool) => !named.has(`${tool.source}\u0000${tool.name}`))
  return { ...base, revision: base.revision + 1, tools: [...base.tools, ...added] }
}
