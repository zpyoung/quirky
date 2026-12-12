import type {
  AvatarLogEntry,
  AvatarRule,
  AvatarSessionState,
  InboxItem
} from '../../../../shared/avatar/avatar-types'
import { countNeedsYou, needsYouItemView } from '../../../../shared/needs-you/needs-you-types'
import type { AvatarStateResult } from '../../../../shared/rpc-contract/avatar-params'

export function avatarSession(overrides: Partial<AvatarSessionState> = {}): AvatarSessionState {
  return {
    status: 'running',
    downReason: null,
    sessionId: 'avatar-session',
    providerSessionId: null,
    tabId: 'avatar-tab',
    homeWorkspaceKey: 'folder:avatar-home',
    engine: 'claude',
    fallbackUntil: null,
    restarts: [],
    turnOriginsByTurnId: {},
    pendingWakes: {},
    updatedAt: 1,
    ...overrides
  }
}

export function inboxItem(overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id: 'itm_1',
    kind: 'loop-cap',
    source: { kind: 'loop', id: 'loop-1' },
    originalText: 'Billing loop hit its 20-iteration cap.',
    floor: null,
    blocked: false,
    informational: false,
    holdKey: 'loop:loop-1:cap-reached',
    directNotice: null,
    hostId: 'runtime:desktop',
    remoteItemId: null,
    summary: null,
    deadlineAt: 0,
    state: 'held',
    batchId: null,
    settledBy: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

export function avatarState(
  overrides: { session?: Partial<AvatarSessionState>; items?: InboxItem[] } = {}
): AvatarStateResult {
  const items = overrides.items ?? []
  return {
    session: avatarSession(overrides.session),
    needsYou: countNeedsYou(items.map(needsYouItemView)),
    items
  }
}

export function avatarRule(overrides: Partial<AvatarRule> = {}): AvatarRule {
  return {
    id: 'arule_1',
    text: 'Never merge in acme/payments',
    kind: 'action',
    action: { verb: 'hostedReview.merge', effect: 'refuse' },
    scope: { kind: 'repo', id: 'repo-payments' },
    coversKinds: null,
    state: 'active',
    createdBy: 'user',
    createdAt: Date.UTC(2026, 10, 28, 12),
    confirmedAt: Date.UTC(2026, 10, 28, 12),
    removedAt: null,
    ...overrides
  }
}

export function logEntry(overrides: Partial<AvatarLogEntry> = {}): AvatarLogEntry {
  return { seq: 1, id: 'log_1', at: 1, kind: 'action', target: null, body: {}, ...overrides }
}
