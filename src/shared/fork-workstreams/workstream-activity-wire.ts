import { LIAISON_ACTIVITY_KIND_VALUES, PIPELINE_ACTIVITY_KIND_VALUES } from './workstream-schema'
import type { PipelineActivityKind } from './workstream-pipeline-types'
import type { ActivityEntry, LiaisonActivityKind, Workstream } from './workstream-types'
function isLiaisonActivityKind(kind: string): kind is LiaisonActivityKind {
  return LIAISON_ACTIVITY_KIND_VALUES.some((candidate) => candidate === kind)
}

function isPipelineActivityKind(kind: string): kind is PipelineActivityKind {
  return PIPELINE_ACTIVITY_KIND_VALUES.some((candidate) => candidate === kind)
}

/**
 * Wire form of an activity entry: a liaison kind travels as `milestone` plus `liaisonKind`, so a
 * client that predates the liaison never receives a kind it has no glyph for. Storage keeps the
 * real kind.
 */
export function projectActivityForWire(entry: ActivityEntry): ActivityEntry {
  if (isLiaisonActivityKind(entry.kind)) {
    return { ...entry, kind: 'milestone', liaisonKind: entry.kind }
  }
  if (isPipelineActivityKind(entry.kind)) {
    return { ...entry, kind: 'milestone', pipelineKind: entry.kind }
  }
  return entry
}

export function projectWorkstreamForWire(workstream: Workstream): Workstream {
  const { pipelineHistory: _outbox, ...visible } = workstream
  return { ...visible, activity: workstream.activity.map(projectActivityForWire) }
}
