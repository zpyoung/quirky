import type { AskCardModel } from '@/components/fork-ask-question-tool/ask-card-model'
import type { NeedsYouHostState } from '@/store/slices/needs-you/needs-you-host-state'
import { needsYouItemView, type NeedsYouItem } from '../../../src/shared/needs-you/needs-you-types'
import type { InboxItem } from '../../../src/shared/avatar/avatar-types'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'

export const releaseAsk: AskCardModel = {
  askId: 'release-questions',
  status: 'pending',
  partial: {},
  spec: {
    questions: [
      {
        id: 'channel',
        type: 'select',
        question: 'Choose a release channel.',
        required: true,
        options: [
          { value: 'canary', label: 'Canary' },
          { value: 'stable', label: 'Stable' }
        ]
      },
      {
        id: 'platforms',
        type: 'multiselect',
        question: 'Which platforms should be checked?',
        options: [
          { value: 'mac', label: 'macOS' },
          { value: 'linux', label: 'Linux' }
        ]
      },
      {
        id: 'owner',
        type: 'text',
        header: 'Owner email',
        question: 'Who owns the release?',
        format: 'email',
        required: true
      },
      { id: 'notes', type: 'text', question: 'Release notes', multiline: true },
      { id: 'replicas', type: 'number', question: 'Replica count', integer: true, min: 1, max: 5 },
      { id: 'date', type: 'date', question: 'Release date' },
      { id: 'announce', type: 'confirm', question: 'Notify the support team?' }
    ]
  }
}

export const followupAsk: AskCardModel = {
  askId: 'followup',
  status: 'pending',
  partial: {},
  spec: { questions: [{ id: 'owner', type: 'text', question: 'Who will own the follow-up?' }] }
}

export function needsYouFixture(
  now: number,
  item: Pick<InboxItem, 'id' | 'kind' | 'originalText'> & Partial<InboxItem>
): NeedsYouItem {
  return needsYouItemView({
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: now,
    updatedAt: now,
    deadlineAt: now + 600_000,
    source: { kind: 'ask', id: item.id },
    floor: null,
    blocked: false,
    informational: false,
    holdKey: `ask:local:${item.id}`,
    directNotice: { channel: 'native', request: null },
    ...item
  })
}

export function localLedger(items: readonly NeedsYouItem[]): NeedsYouHostState {
  return {
    hostKey: 'local',
    environmentId: null,
    label: 'This computer',
    mode: 'ledger',
    items,
    waitingWorktreeIds: new Set(),
    endedRevision: 0
  }
}

export function rpcSuccess(result: unknown): RuntimeRpcResponse<unknown> {
  return { id: 'storybook', ok: true, result, _meta: { runtimeId: 'storybook' } }
}

export function installAskRuntime(call: Window['api']['runtime']['call']): () => void {
  const previous = Object.getOwnPropertyDescriptor(window, 'api')
  const api = window.api
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ...api, runtime: { ...api?.runtime, call } }
  })
  return () => {
    if (previous) {
      Object.defineProperty(window, 'api', previous)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}
