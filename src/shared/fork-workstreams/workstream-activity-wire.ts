import { LIAISON_ACTIVITY_KIND_VALUES } from './workstream-schema'
import type { ActivityEntry, LiaisonActivityKind, Workstream } from './workstream-types'

function isLiaisonActivityKind(kind: string): kind is LiaisonActivityKind {
  return LIAISON_ACTIVITY_KIND_VALUES.some((candidate) => candidate === kind)
}

/**
 * Wire form of an activity entry: a liaison kind travels as `milestone` plus `liaisonKind`, so a
 * client that predates the liaison never receives a kind it has no glyph for. Storage keeps the
 * real kind.
 */
export function projectActivityForWire(entry: ActivityEntry): ActivityEntry {
  if (!isLiaisonActivityKind(entry.kind)) {
    return entry
  }
  return { ...entry, kind: 'milestone', liaisonKind: entry.kind }
}

export function projectWorkstreamForWire(workstream: Workstream): Workstream {
  return { ...workstream, activity: workstream.activity.map(projectActivityForWire) }
}
