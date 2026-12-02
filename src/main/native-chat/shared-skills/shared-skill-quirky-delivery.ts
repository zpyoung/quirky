import type {
  SharedSkillEngineView,
  SharedSkillLaunch
} from '../../../shared/native-chat-shared-skills'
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

/** True when the launch was due a filtered set of Quirky skills and none could be delivered. */
export function quirkyDeliveryFailed(
  launch: Pick<SharedSkillLaunch, 'bundle' | 'quirkyFiltered'>
): boolean {
  return launch.quirkyFiltered === true && !launch.bundle?.quirky
}

/** Quirky's delivered entries become pick-to-use, for a launch whose filtered Quirky bundle could
 *  not be built and so hands the engine none of them. */
export function withoutQuirkyDelivery(view: SharedSkillEngineView): SharedSkillEngineView {
  return {
    ...view,
    entries: view.entries.map((entry) =>
      entry.state === 'delivered' && entry.skill.source.kind === 'quirky'
        ? { ...entry, state: 'pickToUse' as const }
        : entry
    )
  }
}
