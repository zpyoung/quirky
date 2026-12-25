import { AvatarHold } from '../../../src/main/avatar/avatar-hold'
import { AvatarHeldItemsFile } from '../../../src/main/avatar/avatar-hold-persistence'
import { NeedsYouLedger, setNeedsYouLedger } from '../../../src/main/needs-you/needs-you-ledger'
import {
  bindNeedsYouPluginApprovals,
  pluginApprovalAttention
} from '../../../src/main/needs-you/sources/plugin-approval'
import type { PluginOwnerApprovalBroker } from '../../../src/main/plugins/plugin-owner-approvals'
import { NEEDS_YOU_METHODS } from '../../../src/main/runtime/rpc/methods/needs-you'
import { DESKTOP_RPC_CALLER } from '../../../src/main/runtime/rpc/rpc-caller-identity'
import { holdKeyOf } from '../../../src/shared/avatar/avatar-hold-keys'
import { PAIRED_DEVICE } from './recovery-projects'

type Folder = { id: string; name: string; folderPath: string }

/** A headless host's Needs you ledger on one profile, showing the questions of its plugins. */
export class RecoveryNeedsYou {
  readonly ledger: NeedsYouLedger
  readonly port: ReturnType<typeof pluginApprovalAttention>
  private readonly hold: AvatarHold
  private readonly runtime: object

  constructor(
    profile: string,
    folders: readonly Folder[],
    approvals: PluginOwnerApprovalBroker,
    dispatchMobileNotification: (alert: unknown) => void
  ) {
    const held = new AvatarHeldItemsFile(() => profile)
    this.hold = new AvatarHold({
      hostId: 'local',
      persistence: held,
      deliver: async () => true,
      hasReceipt: () => false,
      warn: () => {}
    })
    this.hold.start()
    this.ledger = new NeedsYouLedger({ hold: this.hold, persistence: held, hostId: 'local' })
    setNeedsYouLedger(this.ledger)
    this.runtime = {
      dispatchMobileNotification,
      listProjects: () => [],
      listFolderWorkspaces: () => folders
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the approval source and `needsYou.answer` read only these runtime members.
    const approvalRuntime = this.runtime as never
    bindNeedsYouPluginApprovals(approvalRuntime, approvals)
    this.port = pluginApprovalAttention(approvalRuntime, approvals)
  }

  /** The card of a Workstreams question, as a client still showing it names it. */
  questionCard(projectKey: string, correlationId: string): string {
    const holdKey = holdKeyOf({
      kind: 'plugin-approval',
      hostId: 'local',
      pluginKey: 'quirky.workstreams',
      projectKey,
      correlationId
    })
    const itemId = this.ledger.newestItemId(holdKey)
    if (!itemId) {
      throw new Error(`No card for ${correlationId}`)
    }
    return itemId
  }

  /** Answers a card through `needsYou.answer`, as the desktop or the paired phone does. */
  async answer(
    itemId: string,
    optionId: string,
    from: 'desktop' | 'phone' = 'desktop',
    text?: string
  ): Promise<unknown> {
    const method = NEEDS_YOU_METHODS.find(({ name }) => name === 'needsYou.answer')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the caller and the runtime members given above.
    const context = {
      runtime: this.runtime,
      ...(from === 'phone'
        ? { caller: { kind: 'paired-device', deviceId: PAIRED_DEVICE }, clientKind: 'mobile' }
        : { caller: DESKTOP_RPC_CALLER })
    } as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the params match `needsYou.answer`, which a direct call does not parse.
    const params = { itemId, optionId, surface: from, ...(text ? { text } : {}) } as never
    return method?.handler(params, context, () => {})
  }

  close(): void {
    setNeedsYouLedger(null)
    this.ledger.dispose()
    this.hold.dispose()
  }
}
