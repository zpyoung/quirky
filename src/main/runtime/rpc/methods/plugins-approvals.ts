import { defineMethod, type RpcContext } from '../core'
import type { PluginService } from '../../../plugins/plugin-service'
import type { PluginApprovalOutcome } from '../../../../shared/plugins/plugin-approval'
import {
  PluginApprovalsParams,
  PluginDecideApprovalParams
} from '../../../../shared/rpc-contract/plugins-params'
import { decidePluginApproval } from '../../../plugins/plugin-agent-running-chats'

/** Only the CLI a person runs: paired devices, the avatar and agents never approve anything. */
export function refuseAllButLocalPerson(context: RpcContext): void {
  const evidence = context.orchestrationCompatibilityEvidence
  if (
    context.caller?.kind !== 'local-cli' ||
    evidence?.agentSessionId ||
    context.runtime.verifiedTerminalAgent(evidence)
  ) {
    throw new Error('scope_denied')
  }
}

/** The approval routes `quirky plugin approve` uses; they decide only on `quirkyd` or `quirky serve`
 *  with no window open. */
export function pluginApprovalMethods(serviceForCall: () => PluginService) {
  return [
    defineMethod({
      name: 'plugins.approvals',
      permission: 'host-admin',
      params: PluginApprovalsParams,
      handler: async (params, context) => {
        refuseAllButLocalPerson(context)
        const service = serviceForCall()
        await service.whenReady()
        const rows = await service.approvals.rows()
        return params?.extensions
          ? rows
          : rows.filter(({ subject }) => subject.kind !== 'extension')
      }
    }),
    defineMethod({
      name: 'plugins.decideApproval',
      permission: 'host-admin',
      params: PluginDecideApprovalParams,
      handler: async (decision, context): Promise<PluginApprovalOutcome> => {
        refuseAllButLocalPerson(context)
        const service = serviceForCall()
        await service.whenReady()
        const { pluginKey, subject } = decision
        // An agent's shell looks like yours here, so only a headless host with no window decides.
        if (context.runtime.openPluginApproval({ pluginKey, subject })) {
          return { kind: 'opened-in-app' }
        }
        // Views are approved on the desktop that shows them, and this host shows none.
        if (subject.kind === 'view') {
          throw new Error('plugin_approval_unavailable')
        }
        return { kind: 'decided', row: await decidePluginApproval(service.approvals, decision) }
      }
    })
  ]
}
