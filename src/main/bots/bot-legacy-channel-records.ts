import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import { INBOX_ITEM_STATE_VALUES, type InboxItem } from '../../shared/avatar/avatar-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type {
  BotLegacyRecord,
  BotsLegacyRecordsResult
} from '../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { getAvatarHold } from '../avatar/avatar-hold'
import type { AvatarInboxStore } from '../avatar/avatar-inbox-store'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { BotRuntime } from './bot-runtime'

export class BotLegacyChannelRecords {
  constructor(
    private readonly runtime: QuirkyRuntimeService,
    private readonly bots: BotRuntime,
    private readonly inbox: AvatarInboxStore
  ) {}

  private isUnattributedAsk(item: InboxItem): boolean {
    if (
      item.hostId !== LOCAL_EXECUTION_HOST_ID ||
      item.kind !== 'ask' ||
      item.source.botItemId !== undefined
    ) {
      return false
    }
    const key = parseHoldKey(item.holdKey)
    return key?.kind === 'ask' && this.runtime.getAskServices().db.getAsk(key.askId) == null
  }

  async list(): Promise<BotsLegacyRecordsResult> {
    await this.runtime.ensureStructuredAgentSessionHost()
    const host = getStructuredAgentSessionHost()
    if (!host) {
      throw new Error('The chat history store is not ready.')
    }
    const records: BotLegacyRecord[] = []
    for (const id of this.bots.store.listLegacyRetiredSessionIds()) {
      const record = host.deps.store.getRecord(id)
      if (record === null) {
        continue
      }
      const { workspaceKind, workspaceId } = record.location
      records.push({
        kind: 'session',
        id,
        title: record.conversationName ?? id,
        worktreeId:
          workspaceKind === 'folder' && !workspaceId.startsWith('folder:')
            ? folderWorkspaceKey(workspaceId)
            : workspaceId
      })
    }
    for (const item of this.inbox.listByState(INBOX_ITEM_STATE_VALUES)) {
      if (this.isUnattributedAsk(item)) {
        records.push({
          kind: 'ask',
          id: item.id,
          title: item.title ?? item.originalText.split('\n')[0] ?? item.id
        })
      }
    }
    return { records }
  }

  async purge(kind: BotLegacyRecord['kind'], id: string): Promise<boolean> {
    if (kind === 'session') {
      if (!this.bots.store.stageLegacySessionPurge(id)) {
        return false
      }
      await this.bots.retryChannelSessionPurges()
      return true
    }
    const item = this.inbox.get(id)
    const hold = getAvatarHold()
    if (item === null || hold === null || !this.isUnattributedAsk(item)) {
      return false
    }
    hold.purgeItems((candidate) => candidate.id === item.id)
    return true
  }
}
