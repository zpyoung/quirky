import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type {
  AvatarCoverableKind,
  InboxItem,
  InboxItemFloor
} from '../../../../../shared/avatar/avatar-types'
import { parseExecutionHostId } from '../../../../../shared/execution-host'

export function avatarItemKindLabel(kind: AvatarCoverableKind): string {
  switch (kind) {
    case 'workstream-decision':
      return translate('components.avatar.blocks.kind.workstreamDecision', 'Workstream decision')
    case 'workstream-escalation':
      return translate(
        'components.avatar.blocks.kind.workstreamEscalation',
        'Workstream escalation'
      )
    case 'heimdall-approval':
      return translate('components.avatar.blocks.kind.heimdallApproval', 'Watcher approval')
    case 'heimdall-escalation':
      return translate('components.avatar.blocks.kind.heimdallEscalation', 'Watcher escalation')
    case 'loop-needs-you':
      return translate('components.avatar.blocks.kind.loopNeedsYou', 'Loop needs you')
    case 'loop-paused':
      return translate('components.avatar.blocks.kind.loopPaused', 'Loop paused')
    case 'loop-cap':
      return translate('components.avatar.blocks.kind.loopCap', 'Loop reached its cap')
    case 'ask':
      return translate('components.avatar.blocks.kind.ask', 'Question')
    case 'failed':
      return translate('components.avatar.blocks.kind.failed', 'Failed')
    case 'finished':
      return translate('components.avatar.blocks.kind.finished', 'Finished')
    case 'reopened':
      return translate('components.avatar.blocks.kind.reopened', 'Reopened')
    case 'orchestration-gate':
      return translate('components.avatar.blocks.kind.orchestrationGate', 'Orchestration gate')
    case 'agent-tool-request':
      return translate('components.avatar.blocks.kind.agentToolRequest', 'Agent tool request')
    // the avatar never sees these kinds; Needs you labels them itself
    case 'permission':
    case 'chat-prompt':
    case 'approval':
    case 'agent-finished':
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      return kind
  }
}

export function avatarFloorReason(floor: InboxItemFloor): string {
  switch (floor) {
    case 'scope-change':
      return translate('components.avatar.floor.reason.scopeChange', 'changes scope')
    case 'irreversible':
      return translate('components.avatar.floor.reason.irreversible', 'can’t be undone')
    case 'approval':
      return translate('components.avatar.floor.reason.approval', 'needs your approval')
    case 'required-stage':
      return translate('components.avatar.floor.reason.requiredStage', 'required pipeline stage')
  }
}

/** "Always comes to you · <reason>": why the avatar could not settle this one. */
export function avatarFloorBadgeText(floor: InboxItemFloor): string {
  return translate('components.avatar.floor.badge', 'Always comes to you · {{reason}}', {
    reason: avatarFloorReason(floor)
  })
}

/** The item's one-line title: the avatar's summary, else the first line of the original words. */
export function avatarItemTitle(item: Pick<InboxItem, 'summary' | 'originalText'>): string {
  const summary = item.summary?.trim()
  if (summary) {
    return summary
  }
  return item.originalText.trim().split('\n')[0] ?? ''
}

/** The name of the thing an item came from: its workstream's name, else the source's own id. */
export function useAvatarItemSourceName(
  source: Pick<InboxItem['source'], 'id' | 'workstreamId'>
): string {
  const workstreamName = useAppStore((state) =>
    source.workstreamId ? (state.workstreamsById[source.workstreamId]?.name ?? null) : null
  )
  return workstreamName ?? source.workstreamId ?? source.id
}

/** The paired host's name for a remote item, or null for an item on this machine. */
export function useAvatarHostName(hostId: string): string | null {
  const parsed = parseExecutionHostId(hostId)
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const name = useAppStore((state) =>
    environmentId === null
      ? null
      : (state.runtimeEnvironments.find((environment) => environment.id === environmentId)?.name ??
        null)
  )
  if (parsed?.kind === 'local') {
    return null
  }
  return name ?? translate('components.avatar.blocks.pairedHost', 'paired host')
}
