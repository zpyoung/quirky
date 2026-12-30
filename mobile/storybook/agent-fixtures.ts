import type { AvatarRule, InboxItem } from '../../src/shared/avatar/avatar-types'
import { needsYouItemView, type NeedsYouItem } from '../../src/shared/needs-you/needs-you-types'
import type { AvatarStateResult } from '../../src/shared/rpc-contract/avatar-params'
import type { BotListViewValue } from '../src/bots/MobileBotsScreen'
import { buildNeedsYouView } from '../src/needs-you/needs-you-view'
import type { RpcClient } from '../src/transport/rpc-client'

export const now = Date.UTC(2026, 11, 15, 10)
const hostId = 'studio-mac'
const recent = now - 6 * 60_000

function item(id: string, kind: InboxItem['kind'], title: string, text: string): InboxItem {
  return {
    id,
    kind,
    title,
    originalText: text,
    source: { kind: 'workstream', id: 'release' },
    floor: null,
    blocked: kind === 'ask',
    informational: kind !== 'ask',
    holdKey: `hold:${id}`,
    directNotice: null,
    hostId: 'local',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'direct',
    batchId: null,
    settledBy: null,
    createdAt: recent,
    updatedAt: recent
  }
}

export const releaseDecision = needsYouItemView({
  ...item(
    'release-decision',
    'ask',
    'Review the release candidate',
    'Should I stage the release candidate today?'
  ),
  answerOptions: [
    { id: 'stage', label: 'Stage it' },
    { id: 'hold', label: 'Hold the release' }
  ]
})

export const releaseUpdate = needsYouItemView(
  item(
    'release-checks',
    'pr-ready',
    'Release checks passed',
    'The staging build passed its checks.'
  )
)

export function attentionView(items: readonly NeedsYouItem[], available: boolean) {
  return buildNeedsYouView(
    [
      {
        hostId,
        name: 'Studio Mac',
        lastConnectedAt: recent,
        olderAsks: [],
        feed: {
          connection: available ? 'connected' : 'disconnected',
          support: 'ledger',
          appVersion: null,
          hasAskRegistry: false,
          hostLabel: 'Studio Mac',
          loaded: true,
          items,
          settling: [],
          lastContactAt: recent
        }
      }
    ],
    now
  )
}

export function avatarState(disabled: boolean, items: readonly NeedsYouItem[]): AvatarStateResult {
  return {
    session: {
      status: disabled ? 'down' : 'starting',
      downReason: disabled ? 'disabled' : null,
      sessionId: null,
      providerSessionId: null,
      tabId: null,
      homeWorkspaceKey: null,
      engine: 'claude',
      fallbackUntil: null,
      restarts: [],
      turnOriginsByTurnId: {},
      pendingWakes: {},
      updatedAt: now
    },
    needsYou: items.length,
    items: [...items]
  }
}

const proposal: AvatarRule = {
  id: 'arule_release_checks',
  text: 'Summarize green checks without interrupting me',
  kind: 'judgment',
  action: null,
  scope: { kind: 'global', id: null },
  coversKinds: ['pr-ready'],
  state: 'proposed',
  createdBy: 'avatar',
  createdAt: recent,
  confirmedAt: null,
  removedAt: null
}

export function rulesClient(state: string): RpcClient {
  let rule = state === 'rules-populated' ? proposal : null
  const idle = () => {}
  return {
    async sendRequest(method, params) {
      switch (method) {
        case 'avatar.rules':
          if (state === 'rules-loading') {
            return new Promise(() => {})
          }
          return { id: method, ok: true, result: { rules: rule ? [rule] : [] } }
        case 'avatar.ruleConfirm':
        case 'avatar.ruleRemove':
          if (
            rule &&
            typeof params === 'object' &&
            params !== null &&
            'ruleId' in params &&
            params.ruleId === rule.id
          ) {
            if (method === 'avatar.ruleConfirm') {
              rule = { ...rule, state: 'active', confirmedAt: now }
              return { id: method, ok: true, result: { rule } }
            }
            rule = null
            return { id: method, ok: true, result: null }
          }
          break
      }
      return {
        id: method,
        ok: false,
        error: { code: 'method_not_found', message: 'Not served by this fixture.' }
      }
    },
    subscribe: () => idle,
    updateTerminalSubscriptionViewport: idle,
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => now,
    onStateChange: () => idle,
    notifyForeground: idle,
    close: idle
  }
}

export const emptyBots: BotListViewValue = { bots: [], allPaused: false, drafts: [] }

export const releaseBots: BotListViewValue = {
  ...emptyBots,
  bots: [
    {
      bot: {
        id: 'release-steward',
        name: 'Release steward',
        instructions: 'Watch staging and ask me before publishing a release.',
        channels: ['home'],
        schedule: null,
        template: null,
        model: null,
        paused: false,
        createdAt: recent,
        updatedAt: now,
        deletedAt: null
      },
      openItems: 2,
      needsYou: 1,
      newestLine: null
    }
  ]
}
