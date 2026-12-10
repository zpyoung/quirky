import { GitBranch } from 'lucide-react-native'
import type { ActionSheetAction } from '../components/ActionSheetModal'
import { colors } from '../theme/mobile-theme'
import { MOBILE_AI_VAULT_CAPABILITY } from './agent-history-capability'
import { MobileAgentSessionHistoryIcon } from './MobileAgentSessionHistoryIcon'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import type { ExecutionHostId } from '../../../src/shared/execution-host'

type Args = {
  hostId: string
  worktreeId: string
  worktreeName: string
  hostCapabilities: readonly string[]
  executionHost?: ExecutionHostId
  historyUnavailableHint?: string
  worktreeUnavailableHint?: string
  navigate: (target: string) => void
  onDone: () => void
}

// Why: builds the per-worktree "navigate to a screen" action-sheet actions
// (Source Control + Agent Session History). The Agent Session History action is
// included only on hosts advertising the aiVault.v1 capability, so we never
// navigate to a screen that would call a missing RPC method. Extracted from the
// host index action sheet to keep that file under its max-lines budget.
export function buildWorktreeNavigationActions(args: Args): ActionSheetAction[] {
  const actions: ActionSheetAction[] = [
    {
      label: 'Source Control',
      icon: GitBranch,
      ...(args.worktreeUnavailableHint
        ? { disabled: true, hint: args.worktreeUnavailableHint }
        : {}),
      onPress: () => {
        const params = new URLSearchParams({ name: args.worktreeName, origin: 'host' })
        args.navigate(
          workspaceRouteHref(
            `/h/${encodeURIComponent(args.hostId)}/source-control/${encodeURIComponent(args.worktreeId)}?${params.toString()}`,
            args.executionHost
          )
        )
        args.onDone()
      }
    }
  ]
  const historyUnavailableHint = args.historyUnavailableHint ?? args.worktreeUnavailableHint
  if (historyUnavailableHint || args.hostCapabilities.includes(MOBILE_AI_VAULT_CAPABILITY)) {
    actions.push({
      label: 'Agent Session History',
      renderIcon: () =>
        MobileAgentSessionHistoryIcon({ size: 16, color: colors.textSecondary, strokeWidth: 2 }),
      ...(historyUnavailableHint ? { disabled: true, hint: historyUnavailableHint } : {}),
      onPress: () => {
        const params = new URLSearchParams({ name: args.worktreeName })
        args.navigate(
          workspaceRouteHref(
            `/h/${encodeURIComponent(args.hostId)}/agent-history/${encodeURIComponent(args.worktreeId)}?${params.toString()}`,
            args.executionHost
          )
        )
        args.onDone()
      }
    })
  }
  return actions
}
