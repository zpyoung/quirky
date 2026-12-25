import type { ObjectiveAction } from './objective-actions'

type DispatchNodeAction = Extract<ObjectiveAction, { kind: 'dispatch-node' }>

/** Another try at the same approved work, with the spec and agent its owner chose. */
export function retriedNodeDispatch(
  {
    revisionId,
    taskKey,
    depsOrchestrationIds,
    retryOf,
    evidenceKey,
    approvedContentIdentity,
    ownerAmendedSpec,
    ownerAgent
  }: DispatchNodeAction,
  contentIdentity: string,
  retryOrdinal: number
): DispatchNodeAction {
  return {
    kind: 'dispatch-node',
    capability: 'implement',
    visibility: 'local',
    contentIdentity,
    evidenceKey: `${revisionId}:${taskKey}:r${retryOrdinal}`,
    revisionId,
    taskKey,
    depsOrchestrationIds,
    retryOf: retryOf ?? evidenceKey,
    ...(approvedContentIdentity === undefined ? {} : { approvedContentIdentity }),
    ...(ownerAmendedSpec === undefined ? {} : { ownerAmendedSpec }),
    ...(ownerAgent === undefined ? {} : { ownerAgent })
  }
}
