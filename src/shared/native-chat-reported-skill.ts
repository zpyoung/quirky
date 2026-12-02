import type { DiscoveredSkill } from './skills'
import type { NativeChatSessionSkill } from './native-chat-slash-commands'
import type { NativeChatPickerItem } from './native-chat-picker-items'
import { stripUnsafeDisplayCharacters } from './skill-display-text'

/** The picker row for a session-reported skill with its file. A unified catalog row (one carrying
 *  `source`) is already the host's merged answer, so it keeps its own description and tags. */
export function locatedPickerSkill(
  skill: NativeChatSessionSkill,
  path: string,
  scanned: DiscoveredSkill | undefined,
  skillSigil: '/' | '$',
  duplicate: boolean
): Extract<NativeChatPickerItem, { kind: 'skill' }> {
  const description = skill.description ?? scanned?.description
  return {
    kind: 'skill',
    id: `skill:${path}`,
    name: skill.name,
    token: `${skillSigil}${skill.name}`,
    description: description ? stripUnsafeDisplayCharacters(description).slice(0, 240) : null,
    sources: scanned ? [{ sourceKind: scanned.sourceKind, skillFilePath: path }] : [],
    path,
    ...(skill.source ? { source: skill.source } : {}),
    ...(skill.clash ? { clash: skill.clash } : {}),
    ...(skill.pickToUse ? { pickToUse: skill.pickToUse } : {}),
    ...(skill.pending ? { pending: skill.pending } : {}),
    ...(duplicate ? { location: stripUnsafeDisplayCharacters(path).slice(0, 4096) } : {})
  }
}
