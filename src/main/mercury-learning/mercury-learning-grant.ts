// The tools that let a Mercury profile's chats save notes, propose skills and use approved ones,
// added to a chat's bind only once you opt that profile in. Nothing a profile learned, imported or
// was delegated ever adds a tool here: a skill's requested tool access is shown for review and
// granted by nothing, and a delegated child gets at most what its parent was granted.

import { join } from 'node:path'
import type { MercuryLearningOptIns } from '../../shared/mercury-learning'
import type { MercuryToolGrant } from '../mercury/mercury-execution-policy'
import { mercuryProfileKey } from '../mercury/mercury-profile-store'
import { bindMercuryGrantContributor } from '../mercury-tools/mercury-tool-host'
import { mercuryLearningSettings } from './mercury-learning-settings'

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
export const MERCURY_SKILL_USE_TOOL: MercuryToolGrant = {
  name: 'skill_view',
  source: 'builtin',
  required: false
}

/** Exactly the tools `optIns` turn on, and nothing else. */
export function mercuryLearningTools(optIns: MercuryLearningOptIns): MercuryToolGrant[] {
  return [
    ...(optIns.noteWrites ? [MERCURY_NOTE_WRITE_TOOL] : []),
    ...(optIns.skillDrafts ? [MERCURY_SKILL_DRAFT_TOOL] : []),
    ...(optIns.skillUse ? [MERCURY_SKILL_USE_TOOL] : [])
  ]
}

/** Adds your opt-ins to every bind the tool bridge plans; a toggle applies at the chat's next bind. */
export function bindMercuryLearningGrants(dataDirectory: string): void {
  const settings = mercuryLearningSettings(join(dataDirectory, 'mercury'))
  bindMercuryGrantContributor((ref) =>
    mercuryLearningTools(settings.optInsNow(mercuryProfileKey(ref)))
  )
}
