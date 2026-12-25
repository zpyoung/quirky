import { NEEDS_YOU_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import {
  ensureLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilitiesKnown
} from '@/runtime/local-runtime-capabilities'
import { subscribeRuntimeRpc } from '@/runtime/runtime-rpc-subscribe'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { AskCardModel } from '@/store/slices/fork-ask-question-tool/asks'
import type {
  NeedsYouHostRef,
  NeedsYouHostState
} from '@/store/slices/needs-you/needs-you-host-state'
import { isTerminalAskStatus } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { AskRegistryEvent } from '../../../../shared/fork-ask-question-tool/ask-question-schema'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host'
import {
  needsYouItemView,
  worktreeKeysWaiting,
  type NeedsYouItem
} from '../../../../shared/needs-you/needs-you-types'
import { needsYouStreamFrameSchema } from '../../../../shared/rpc-contract/needs-you-params'
import { runtimeHostContactForEntry } from '../../../../shared/runtime-host-contact'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { readNeedsYouSnapshot } from './needs-you-client'

const REOPEN_DELAY_MS = 1_000
const REOPEN_DELAY_MAX_MS = 30_000
const OLDER_HOST_ASK_POLL_MS = 5_000

type HostController = { stop: () => void }

function hasEnded(item: Pick<NeedsYouItem, 'state'>): boolean {
  return item.state === 'resolved' || item.state === 'settled'
}

function hostState(
  host: NeedsYouHostRef,
  items: readonly NeedsYouItem[],
  endedRevision: number
): Extract<NeedsYouHostState, { mode: 'ledger' }> {
  const waitingWorktreeIds = worktreeKeysWaiting(items)
  return { ...host, mode: 'ledger', items, waitingWorktreeIds, endedRevision }
}

/**
 * Follows one ledger host's `needsYou.subscribe` stream and keeps its slot in the store current.
 * A stream with no cursor replays every open item before `ready`, so that replay replaces what was
 * held; a resumed one applies its changes on top. A cursor is kept only once the replay is
 * complete, so an interrupted replay starts over instead of resuming past items it never published.
 * After a `gap` it rereads the snapshot and
 * subscribes again from scratch.
 */
function followLedgerHost(host: NeedsYouHostRef, target: RuntimeClientTarget): HostController {
  const publish = (items: Iterable<NeedsYouItem>): void => {
    useAppStore.getState().setNeedsYouHost(hostState(host, [...items], endedRevision))
  }
  let endedRevision = 0
  let disposed = false
  let handle: { unsubscribe: () => void } | null = null
  let items = new Map<string, NeedsYouItem>()
  let replay: Map<string, NeedsYouItem> | null = null
  let cursor: string | undefined
  let reopenDelay = REOPEN_DELAY_MS
  let reopenTimer: ReturnType<typeof setTimeout> | null = null
  let generation = 0

  const close = (): void => {
    generation += 1
    handle?.unsubscribe()
    handle = null
  }

  const scheduleReopen = (): void => {
    if (disposed || reopenTimer !== null) {
      return
    }
    reopenTimer = setTimeout(() => {
      reopenTimer = null
      void open()
    }, reopenDelay)
    reopenDelay = Math.min(reopenDelay * 2, REOPEN_DELAY_MAX_MS)
  }

  const recover = async (): Promise<void> => {
    close()
    cursor = undefined
    try {
      items = new Map((await readNeedsYouSnapshot(host)).map((item) => [item.id, item]))
      if (!disposed) {
        publish(items.values())
      }
    } catch {
      // the resubscribe below replays the open items anyway
    }
    if (!disposed) {
      void open()
    }
  }

  const receive = (streamGeneration: number, raw: unknown): void => {
    const parsed = needsYouStreamFrameSchema.safeParse(raw)
    if (!parsed.success || streamGeneration !== generation) {
      return
    }
    const frame = parsed.data
    if (frame.type === 'gap') {
      void recover()
      return
    }
    if (replay === null || frame.type === 'ready') {
      cursor = frame.cursor
    }
    if (frame.type === 'ready') {
      reopenDelay = REOPEN_DELAY_MS
      if (replay !== null) {
        items = replay
        replay = null
      }
      // a replay never resends what ended while the stream was down
      endedRevision += 1
      publish(items.values())
      return
    }
    const bucket = replay ?? items
    if (hasEnded(frame.item)) {
      endedRevision += 1
      bucket.delete(frame.item.id)
    } else {
      bucket.set(frame.item.id, frame.item)
    }
    if (replay === null) {
      publish(items.values())
    }
  }

  const open = async (): Promise<void> => {
    close()
    const streamGeneration = generation
    replay = cursor === undefined ? new Map() : null
    try {
      const opened = await subscribeRuntimeRpc(
        target,
        'needsYou.subscribe',
        cursor === undefined ? {} : { after: cursor },
        {
          onEvent: (result) => receive(streamGeneration, result),
          onError: () => {
            if (streamGeneration === generation) {
              scheduleReopen()
            }
          },
          onClose: () => {
            if (streamGeneration === generation) {
              scheduleReopen()
            }
          }
        }
      )
      if (disposed || streamGeneration !== generation) {
        opened.unsubscribe()
        return
      }
      handle = opened
    } catch {
      scheduleReopen()
    }
  }

  void open()
  return {
    stop: () => {
      disposed = true
      if (reopenTimer !== null) {
        clearTimeout(reopenTimer)
      }
      close()
    }
  }
}

function askCardOf(event: AskRegistryEvent): AskCardModel | null {
  if (event.spec === undefined || isTerminalAskStatus(event.status)) {
    return null
  }
  return {
    askId: event.askId,
    paneKey: event.paneKey,
    worktreeId: event.worktreeId ?? null,
    createdAt: event.createdAt,
    status: event.status,
    spec: event.spec,
    partial: event.partial ?? {},
    ...(event.result === undefined ? {} : { result: event.result })
  }
}

/** A pending ask from a host without a ledger, shaped as an item so the list counts and orders it. */
function legacyAskItem(host: NeedsYouHostRef, card: AskCardModel, now: number): NeedsYouItem {
  const question = card.spec?.questions[0]?.question ?? ''
  const createdAt = card.createdAt === undefined ? now : Date.parse(card.createdAt) || now
  return {
    ...needsYouItemView({
      kind: 'ask',
      source: {
        kind: 'ask',
        id: card.askId,
        ...(card.worktreeId ? { worktreeId: card.worktreeId } : {})
      },
      originalText: question,
      floor: null,
      blocked: true,
      informational: false,
      holdKey: `ask:${card.askId}`,
      directNotice: null,
      title: question,
      origin: {
        hostLabel: host.label,
        projectLabel: null,
        workspaceLabel: null,
        workspaceKind: null,
        worktreeId: card.worktreeId ?? null,
        paneKey: card.paneKey,
        workstreamId: null,
        workstreamLabel: null,
        loopLabel: null,
        agentLabel: null
      },
      id: `legacy-ask:${card.askId}`,
      hostId: host.hostKey,
      remoteItemId: null,
      summary: null,
      deadlineAt: 0,
      state: 'direct',
      batchId: null,
      settledBy: null,
      createdAt,
      updatedAt: now
    }),
    answerShape: 'none'
  }
}

/** Polls an older host's `ask.snapshot`, the only part of it a ledger-less host can show. */
function followOlderHost(
  host: NeedsYouHostRef,
  target: RuntimeClientTarget,
  version: string | null
): HostController {
  let disposed = false
  const read = async (): Promise<void> => {
    try {
      const snapshot = await callRuntimeRpc<{ asks: AskRegistryEvent[] }>(
        target,
        'ask.snapshot',
        {}
      )
      if (disposed) {
        return
      }
      const now = Date.now()
      const cards = snapshot.asks.flatMap((event) => {
        const card = askCardOf(event)
        return card === null ? [] : [card]
      })
      useAppStore.getState().setNeedsYouHost({
        ...host,
        mode: 'older-version',
        version,
        items: cards.map((card) => legacyAskItem(host, card, now)),
        asksById: new Map(cards.map((card) => [card.askId, card]))
      })
    } catch {
      // the next poll tries again; the banner still tells the user what this host can show
    }
  }
  useAppStore.getState().setNeedsYouHost({
    ...host,
    mode: 'older-version',
    version,
    items: [],
    asksById: new Map()
  })
  void read()
  const timer = setInterval(() => void read(), OLDER_HOST_ASK_POLL_MS)
  return {
    stop: () => {
      disposed = true
      clearInterval(timer)
    }
  }
}

type HostPlan =
  | { kind: 'ledger'; host: NeedsYouHostRef; target: RuntimeClientTarget }
  | {
      kind: 'older-version'
      host: NeedsYouHostRef
      target: RuntimeClientTarget
      version: string | null
    }
  | { kind: 'no-contact'; host: NeedsYouHostRef }

function planKey(plan: HostPlan): string {
  return plan.kind === 'older-version'
    ? `older-version:${plan.version ?? ''}`
    : `${plan.kind}:${plan.host.label}`
}

/** What each paired host should be read as right now; hosts not yet probed have no plan. */
function planHosts(state: AppState, lastContactAt: Map<string, number>, now: number): HostPlan[] {
  const plans: HostPlan[] = []
  const localCapabilities = readLocalRuntimeCapabilitiesOrUnknown()
  if (localCapabilities?.includes(NEEDS_YOU_CAPABILITY) === true) {
    plans.push({
      kind: 'ledger',
      host: {
        hostKey: LOCAL_EXECUTION_HOST_ID,
        environmentId: null,
        label: translate('components.needsYou.host.thisComputer', 'This computer')
      },
      target: { kind: 'local' }
    })
  }
  for (const environment of state.runtimeEnvironments) {
    const host: NeedsYouHostRef = {
      hostKey: toRuntimeExecutionHostId(environment.id),
      environmentId: environment.id,
      label: environment.name
    }
    const contact = runtimeHostContactForEntry(
      state.runtimeStatusByEnvironmentId.get(environment.id)
    )
    if (contact.verdict === 'live') {
      lastContactAt.set(host.hostKey, now)
      const target: RuntimeClientTarget = { kind: 'environment', environmentId: environment.id }
      plans.push(
        contact.status.capabilities?.includes(NEEDS_YOU_CAPABILITY) === true
          ? { kind: 'ledger', host, target }
          : { kind: 'older-version', host, target, version: contact.status.appVersion ?? null }
      )
      continue
    }
    const neverReached =
      contact.verdict === 'unverifiable' &&
      (contact.reason === 'never-asked' ||
        contact.reason === 'checking' ||
        contact.reason === 'transport-connecting')
    if (contact.verdict !== 'retired' && (!neverReached || lastContactAt.has(host.hostKey))) {
      plans.push({ kind: 'no-contact', host })
    }
  }
  return plans
}

function runNeedsYouSync(): () => void {
  const controllers = new Map<string, { key: string; controller: HostController | null }>()
  const lastContactAt = new Map<string, number>()
  let stopped = false

  const reconcile = (): void => {
    if (stopped) {
      return
    }
    const state = useAppStore.getState()
    const plans = planHosts(state, lastContactAt, Date.now())
    const wanted = new Set<string>(plans.map((plan) => plan.host.hostKey))
    for (const [hostKey, running] of controllers) {
      if (!wanted.has(hostKey)) {
        running.controller?.stop()
        controllers.delete(hostKey)
      }
    }
    for (const plan of plans) {
      const key = planKey(plan)
      const running = controllers.get(plan.host.hostKey)
      if (running?.key === key) {
        continue
      }
      running?.controller?.stop()
      if (plan.kind === 'no-contact') {
        state.setNeedsYouHost({
          ...plan.host,
          mode: 'no-contact',
          lastContactAt: lastContactAt.get(plan.host.hostKey) ?? null
        })
        controllers.set(plan.host.hostKey, { key, controller: null })
        continue
      }
      controllers.set(plan.host.hostKey, {
        key,
        controller:
          plan.kind === 'ledger'
            ? followLedgerHost(plan.host, plan.target)
            : followOlderHost(plan.host, plan.target, plan.version)
      })
    }
    state.retainNeedsYouHosts(wanted)
  }

  const stopCapabilityWatch = subscribeLocalRuntimeCapabilitiesKnown(reconcile)
  const stopStoreWatch = useAppStore.subscribe((state, previous) => {
    if (
      state.runtimeEnvironments !== previous.runtimeEnvironments ||
      state.runtimeStatusByEnvironmentId !== previous.runtimeStatusByEnvironmentId
    ) {
      reconcile()
    }
  })
  void ensureLocalRuntimeCapabilities().then(reconcile)
  reconcile()
  return () => {
    stopped = true
    stopCapabilityWatch()
    stopStoreWatch()
    for (const running of controllers.values()) {
      running.controller?.stop()
    }
    controllers.clear()
  }
}

let readers = 0
let stopSync: (() => void) | null = null

/**
 * Starts following every host's Needs you list while any caller holds it; the last release stops
 * every stream. The titlebar count holds it for the life of the window.
 */
export function retainNeedsYouSync(): () => void {
  readers += 1
  if (readers === 1) {
    stopSync = runNeedsYouSync()
  }
  return () => {
    readers -= 1
    if (readers === 0) {
      stopSync?.()
      stopSync = null
    }
  }
}
