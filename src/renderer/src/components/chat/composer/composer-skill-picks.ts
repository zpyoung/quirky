import { MAX_SKILL_REFS } from '../../../../../shared/rpc-contract/structured-agent-session-message-params'
import type { AgentJournalSkillRef } from '../../../../../shared/agent-session-journal-types'
import { isCatalogSkill, type ComposerCommand } from './composer-commands'
import { parsePills } from './editor/pills'

/**
 * The skills a draft picks: each `/<name> ` that names a catalog skill the chat lists, once per
 * file. A skill the chat only lists as arriving at its next start is not pickable yet.
 */
export function skillPicksIn(
  text: string,
  commands: readonly ComposerCommand[]
): AgentJournalSkillRef[] {
  const catalog = new Map<string, string>()
  for (const command of commands) {
    if (isCatalogSkill(command) && command.pending !== 'added') {
      catalog.set(command.name, command.path)
    }
  }
  if (catalog.size === 0) {
    return []
  }
  const picks = new Map<string, AgentJournalSkillRef>()
  for (const { pill } of parsePills(text, catalog)) {
    if (pill.kind === 'skill' && !picks.has(pill.path)) {
      picks.set(pill.path, { name: pill.name, path: pill.path })
    }
  }
  return [...picks.values()].slice(0, MAX_SKILL_REFS)
}
