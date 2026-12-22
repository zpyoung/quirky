import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import {
  isAgentChatPermissionMode,
  newChatPermissionModeForSettings
} from '../../../shared/agent-chat-permission-mode'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { nativeChatPermissionModeLabel } from '@/components/native-chat/native-chat-permission-mode-labels'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'

/** Why a paired host may not run this chat: it would not apply the permission mode asked for. */
export function hostPermissionRefusedText(
  agentLabel: string,
  kind: 'refused' | 'unverified',
  requested: unknown = useAppStore.getState().settings?.nativeChatPermissionMode
): string {
  return kind === 'unverified'
    ? translate(
        'components.native-chat.hostPermission.unverified',
        "Quirky couldn't confirm the host's permissions for {{value0}}.",
        { value0: agentLabel }
      )
    : translate(
        'components.native-chat.hostPermission.outdatedHost',
        'This host runs an older Quirky that ignores chat permissions, so {{value0}} would run here without asking. Update Quirky on this host to use {{value1}}.',
        {
          value0: agentLabel,
          value1: nativeChatPermissionModeLabel(
            isAgentChatPermissionMode(requested) ? requested : 'ask'
          )
        }
      )
}

export function notifyHostPermissionRefused(
  agent: StructuredAgentId,
  kind: 'refused' | 'unverified',
  executionHostId: string
): void {
  const agentLabel = structuredAgentLabel(agent, executionHostId)
  toast.error(
    translate(
      'components.native-chat.hostPermission.launchRefused',
      'Quirky did not start a {{value0}} chat',
      { value0: agentLabel }
    ),
    {
      description: hostPermissionRefusedText(
        agentLabel,
        kind,
        newChatPermissionModeForSettings(agent, useAppStore.getState().settings, executionHostId)
      )
    }
  )
}
