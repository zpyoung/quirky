import type { SharedSkillLaunch } from '../../../shared/native-chat-shared-skills'
import type { NativeChatVisualsSkillLocation } from '../native-chat-visuals-skill-location'

/**
 * Where an engine finds Quirky's own skills for this launch. The folder they ship in while every
 * one is shared; once the owner has switched one off, the links the launch's bundle holds to only
 * the ones still shared. Null when a filtered set was due but the bundle could not be built, so
 * the engine gets no Quirky skills rather than ones the owner switched off.
 */
export function quirkySkillDelivery(
  shipped: NativeChatVisualsSkillLocation,
  shared: Pick<SharedSkillLaunch, 'bundle' | 'quirkyFiltered'> | null
): NativeChatVisualsSkillLocation | null {
  if (!shared?.quirkyFiltered) {
    return shipped
  }
  const filtered = shared.bundle?.quirky
  return filtered ? { pluginDir: filtered.pluginDir, skillsRoot: filtered.skillRoot } : null
}
