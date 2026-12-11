import type { AgentJournalSkillRef } from '../../../src/shared/agent-session-journal-types'
import type { AgentSessionSlashCommand } from '../../../src/shared/agent-session-wire'

/**
 * The skill a message leads with, by the file the host's catalog lists it under. Only a unified
 * catalog row (one carrying `source`) counts: it is the one the host translates for the engine,
 * and its `path` is what the host matches the ref to. A skill that arrives at the next start is
 * not pickable, so it never leads a send.
 */
export function sharedSkillRefsForSend(
  text: string,
  catalog: readonly AgentSessionSlashCommand[] | undefined
): AgentJournalSkillRef[] {
  const token = text.trimStart().split(/\s/, 1)[0] ?? ''
  if ((token[0] !== '/' && token[0] !== '$') || !catalog) {
    return []
  }
  const name = token.slice(1)
  const row = catalog.find(
    (entry) =>
      entry.kind === 'skill' &&
      entry.source !== undefined &&
      entry.path !== undefined &&
      entry.pending !== 'added' &&
      entry.name === name
  )
  return row?.path ? [{ name: row.name, path: row.path }] : []
}

export function withoutLeadingSharedSkill(text: string, skill: AgentJournalSkillRef): string {
  const trimmed = text.trimStart()
  return trimmed.slice(skill.name.length + 1).trimStart()
}
