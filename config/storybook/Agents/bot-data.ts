import { useLayoutEffect, useState } from 'react'
import { useBotsStore, type BotsPanelView } from '@/components/bots/use-bots-state'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  setLocalRuntimeCapabilitiesForTests
} from '@/runtime/local-runtime-capabilities'
import { useAppStore } from '@/store'
import { BOTS_CAPABILITY } from '../../../src/shared/bots/bot-capability'
import type { BotAssignmentView } from '../../../src/shared/bots/bot-assignment-types'
import type { BotDraft, BotSchedule } from '../../../src/shared/bots/bot-types'
import {
  BotsCreateParams,
  BotsUpdateParams,
  type BotsGetResult,
  type BotsItemResult,
  type BotsListResult
} from '../../../src/shared/rpc-contract/bots-params'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import type { StoryEnvironment } from '../environment'

export const sampleTime = Date.UTC(2026, 11, 29, 10)
export const itemTitle = 'Review release readiness'
export const itemQuestion = 'Should I include the billing migration?'
export const localBotName = 'Release Watcher'
export const scheduleSummary = 'Weekdays at 09:00 UTC'
const botId = 'release-watcher'
const itemId = 'release-review'
const runtimeId = 'storybook-agents'

const schedule: BotSchedule = {
  rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9',
  timezone: 'UTC',
  summary: scheduleSummary,
  confirmedAt: null,
  nextRunAt: null
}

export type BotScenario =
  | 'home'
  | 'first-run'
  | 'paused'
  | 'all-paused'
  | 'unselected'
  | 'draft'
  | 'create'
  | 'template'
  | 'create-failure'
  | 'creating'
  | 'item'
  | 'item-loading'
  | 'item-outsider'
  | 'item-waiting'
  | 'item-done'
  | 'settings'
  | 'scheduled'
  | 'no-schedule'
  | 'connected'
  | 'connection-failure'
  | 'assignments'

export function installAgentBridge(api: {
  [K in 'runtime' | 'skills' | 'shell' | 'ui']?: Partial<Window['api'][K]>
}): () => void {
  const previous = Object.getOwnPropertyDescriptor(window, 'api')
  const bridge = { ...window.api }
  for (const key of ['runtime', 'skills', 'shell', 'ui'] as const) {
    if (api[key]) {
      Object.assign(bridge, { [key]: { ...bridge[key], ...api[key] } })
    }
  }
  Object.defineProperty(window, 'api', { configurable: true, value: bridge })
  return () => {
    if (window.api !== bridge) {
      return
    }
    if (previous) {
      Object.defineProperty(window, 'api', previous)
    } else {
      Reflect.deleteProperty(window, 'api')
    }
  }
}

let pendingAgentCleanup: (() => void) | undefined

export function useAgentFixture(install: () => () => void): boolean {
  const [setup] = useState(() => install)
  const [ready, setReady] = useState(false)
  useLayoutEffect(() => {
    pendingAgentCleanup?.()
    const cleanup = setup()
    setReady(true)
    return () => {
      // Keep the bridge until nested unmount, but restore it before another fixture starts.
      const restore = (): void => {
        if (pendingAgentCleanup === restore) {
          pendingAgentCleanup = undefined
          cleanup()
        }
      }
      pendingAgentCleanup = restore
      queueMicrotask(restore)
    }
  }, [setup])
  return ready
}

export function rpcSuccess(result: unknown): RuntimeRpcResponse<unknown> {
  return { id: 'fixture', ok: true, result, _meta: { runtimeId } }
}

export function rpcFailure(message: string): RuntimeRpcResponse<unknown> {
  return { id: 'fixture', ok: false, error: { code: 'fixture-unavailable', message } }
}

export function installBotFixture(
  scenario: BotScenario,
  environment: StoryEnvironment
): () => void {
  const previous = useBotsStore.getState()
  const { rightSidebarOpen, rightSidebarTab, rightSidebarExplorerView } = useAppStore.getState()
  const previousCapabilities = readLocalRuntimeCapabilitiesOrUnknown()
  setLocalRuntimeCapabilitiesForTests([BOTS_CAPABILITY])
  const name =
    environment.content === 'longNames'
      ? 'Release Readiness and Operational Follow-up Watcher'
      : environment.content === 'unicode'
        ? 'Release Watcher · 東京'
        : localBotName
  const draft: BotDraft = {
    id: 'draft-release-watcher',
    name,
    instructions: 'Summarize open release checks and ask before changing the rollout.',
    channels: ['home', 'avatar', 'timers'],
    schedule,
    template: null,
    createdAt: sampleTime,
    state: 'pending'
  }
  let item: BotsItemResult['item'] = {
    id: itemId,
    botId,
    number: 12,
    title: itemTitle,
    askedBy: scenario === 'item-outsider' ? 'outsider' : 'owner',
    status:
      scenario === 'item-waiting' ? 'waiting' : scenario === 'item-done' ? 'done' : 'needs-you',
    waitingOn: scenario === 'item-waiting' ? 'smoke tests finish' : null,
    question: scenario === 'item-waiting' || scenario === 'item-done' ? null : itemQuestion,
    chatId: null,
    turns: 3,
    rewakes: 1,
    cappedAt: scenario === 'item' ? sampleTime : null,
    closeNote: scenario === 'item-done' ? 'Ready for the release owner.' : null,
    createdAt: sampleTime,
    updatedAt: sampleTime,
    closedAt: scenario === 'item-done' ? sampleTime : null
  }
  const empty = scenario === 'first-run' || (scenario === 'home' && environment.data === 'empty')
  const connected = scenario === 'connected'
  let detail: BotsGetResult = {
    bot: {
      id: botId,
      name,
      instructions: draft.instructions,
      channels: [...draft.channels],
      schedule:
        scenario === 'no-schedule'
          ? null
          : scenario === 'scheduled'
            ? { ...schedule, confirmedAt: sampleTime, nextRunAt: sampleTime + 86_400_000 }
            : { ...schedule },
      template: null,
      model: null,
      paused: scenario === 'paused',
      createdAt: sampleTime,
      updatedAt: sampleTime,
      deletedAt: null
    },
    allPaused: scenario === 'all-paused',
    items: empty ? [] : [item],
    chats: [],
    waits: empty
      ? []
      : [
          {
            id: 'reminder',
            botId,
            itemId: null,
            chatId: null,
            kind: 'reminder',
            note: 'Confirm the rollout window',
            dueAt: sampleTime + 86_400_000,
            expiryOnly: false,
            state: 'pending',
            createdAt: sampleTime,
            firedAt: null
          }
        ],
    usage: { botId, turns: 7, wakes: 2, updatedAt: sampleTime },
    memory: 'The release owner reviews any changes to the rollout window.',
    journal: [],
    history: [],
    queued: 0,
    tidyUp: null,
    homeChatId: null,
    slack: {
      binding: connected
        ? {
            id: '9bd29d96-4799-4322-a9b6-c1f9939bf236',
            workspaceId: 'TRELEASE',
            channelId: 'CRELEASE',
            allowedUsers: ['URELEASE'],
            startsAt: sampleTime
          }
        : null,
      connections: connected
        ? [{ workspaceId: 'TRELEASE', ownerUserId: 'URELEASE', botUserId: 'UWATCHER' }]
        : []
    },
    gmail: {
      accountEmail: connected ? 'release@example.test' : null,
      binding: connected
        ? {
            id: '3a9750b9-79fd-4430-8582-8dae50d96346',
            accountEmail: 'release@example.test',
            filter: { label: 'Release' },
            allowedSenders: ['owner@example.test']
          }
        : null,
      sendingRules: connected ? [{ id: 'release-recipient', recipient: 'owner@example.test' }] : []
    }
  }
  let list: BotsListResult = {
    bots: [],
    allPaused: detail.allPaused,
    drafts: scenario === 'draft' || scenario === 'creating' ? [draft] : []
  }
  const rootAssignment: BotAssignmentView = {
    assignmentId: 'readiness',
    botId,
    itemId,
    title: 'Collect release checks',
    kind: 'triage',
    executor: { kind: 'bot', botId },
    owner: 'release-owner',
    workstreamId: null,
    parentAssignmentId: null,
    rootAssignmentId: 'readiness',
    depth: 0,
    acceptance: ['Record the outcome of each release check.'],
    permittedActions: ['read'],
    deadlineAt: null,
    budgetRef: null,
    reviewOf: null,
    state: 'open',
    revision: 1,
    attempt: 1,
    headSha: null,
    blockers: ['children-open'],
    result: null,
    evidence: [],
    usage: { turns: 2, rewakes: 0 },
    cancelReason: null,
    createdAt: sampleTime,
    updatedAt: sampleTime
  }
  let assignments: BotAssignmentView[] =
    scenario === 'assignments'
      ? [
          rootAssignment,
          {
            ...rootAssignment,
            assignmentId: 'verify',
            title: 'Verify the smoke report',
            parentAssignmentId: rootAssignment.assignmentId,
            depth: 1,
            executor: { kind: 'worker', agent: 'Claude' },
            blockers: ['worker-disconnected']
          }
        ]
      : []
  const buildItem = (): BotsItemResult => ({
    item,
    waits:
      scenario === 'item-waiting'
        ? [
            {
              id: 'smoke-tests',
              botId,
              itemId,
              chatId: null,
              kind: 'wait',
              note: 'Smoke tests finish',
              dueAt: sampleTime + 3_600_000,
              expiryOnly: false,
              state: 'pending',
              createdAt: sampleTime,
              firedAt: null
            }
          ]
        : [],
    activity: [
      { id: 'opened', itemId, at: sampleTime, kind: 'opened', text: 'Started the release review.' },
      ...(scenario === 'item-done'
        ? [
            {
              id: 'journal',
              itemId,
              at: sampleTime,
              kind: 'journal',
              text: 'Smoke tests passed. Handoff sent to the release owner.'
            } satisfies BotsItemResult['activity'][number]
          ]
        : [])
    ],
    ...(scenario === 'item-outsider'
      ? { outsider: { sender: 'owner@example.test', text: 'Can you check release readiness?' } }
      : {})
  })
  const isItem = scenario === 'item' || scenario.startsWith('item-')
  const isNew = ['create', 'template', 'create-failure', 'creating'].includes(scenario)
  const isSettings = [
    'settings',
    'scheduled',
    'no-schedule',
    'connected',
    'connection-failure',
    'assignments'
  ].includes(scenario)
  const view: BotsPanelView = isItem
    ? { kind: 'item', itemId }
    : isNew
      ? { kind: 'new', template: scenario === 'template' ? 'release-watcher' : null }
      : isSettings
        ? { kind: 'settings' }
        : { kind: 'home' }
  const selected = !isNew && scenario !== 'draft' && scenario !== 'unselected'
  let failCreate = scenario === 'create-failure'
  const pendingCreate = scenario === 'creating' ? Promise.withResolvers<void>() : null
  const restoreBridge = installAgentBridge({
    runtime: {
      getStatus: async () => ({
        runtimeId,
        rendererGraphEpoch: 0,
        graphStatus: 'ready',
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        capabilities: [BOTS_CAPABILITY]
      }),
      call: async ({ method, params }) => {
        switch (method) {
          case 'bots.list':
            return rpcSuccess(list)
          case 'bots.get':
            return rpcSuccess(detail)
          case 'bots.item':
            return scenario === 'item-loading'
              ? rpcFailure('Item not available yet.')
              : rpcSuccess(buildItem())
          case 'bots.homeChat':
            return rpcFailure('Home chat is still starting.')
          case 'bots.draftCancel':
            list = { ...list, drafts: [] }
            return rpcSuccess({ ok: true })
          case 'bots.create': {
            const parsed = BotsCreateParams.safeParse(params)
            if (!parsed.success) {
              return rpcFailure('A name and instructions are required.')
            }
            if (failCreate) {
              failCreate = false
              return rpcFailure('Bot could not be saved. Try again.')
            }
            if (pendingCreate) {
              await pendingCreate.promise
              return rpcFailure('The preview was closed before the bot was created.')
            }
            const { name: newName, instructions, channels, template } = parsed.data
            detail = {
              ...detail,
              bot: {
                ...detail.bot,
                name: newName,
                instructions,
                channels,
                template: template ?? null
              },
              items: []
            }
            list = { ...list, drafts: [] }
            return rpcSuccess({ bot: detail.bot })
          }
          case 'bots.update': {
            const parsed = BotsUpdateParams.safeParse(params)
            if (!parsed.success || !parsed.data.channels) {
              return rpcFailure('Choose the channels that can wake this bot.')
            }
            detail = { ...detail, bot: { ...detail.bot, channels: parsed.data.channels } }
            return rpcSuccess({ bot: detail.bot })
          }
          case 'bots.setPaused':
            if (
              !params ||
              typeof params !== 'object' ||
              !('paused' in params) ||
              typeof params.paused !== 'boolean'
            ) {
              return rpcFailure('Choose whether the bot is paused.')
            }
            detail = { ...detail, bot: { ...detail.bot, paused: params.paused } }
            return rpcSuccess({ ok: true })
          case 'bots.itemResume':
            item = { ...item, status: 'working', cappedAt: null, question: null }
            detail = { ...detail, items: [item] }
            return rpcSuccess({ ok: true })
          case 'bots.scheduleConfirm':
            if (!detail.bot.schedule) {
              return rpcFailure('No schedule to confirm.')
            }
            detail = {
              ...detail,
              bot: {
                ...detail.bot,
                schedule: {
                  ...detail.bot.schedule,
                  confirmedAt: sampleTime,
                  nextRunAt: sampleTime + 86_400_000
                }
              }
            }
            return rpcSuccess({ ok: true })
          case 'bots.scheduleClear':
            detail = { ...detail, bot: { ...detail.bot, schedule: null } }
            return rpcSuccess({ ok: true })
          case 'bots.assignments':
            return rpcSuccess({ assignments })
          case 'bots.assignmentAction': {
            if (
              !params ||
              typeof params !== 'object' ||
              !('assignmentId' in params) ||
              !('action' in params)
            ) {
              return rpcFailure('Choose an assignment action.')
            }
            assignments = assignments.map((assignment) =>
              assignment.assignmentId !== params.assignmentId
                ? assignment
                : params.action === 'retry'
                  ? {
                      ...assignment,
                      attempt: assignment.attempt + 1,
                      blockers: ['awaiting-result']
                    }
                  : { ...assignment, state: 'canceled' }
            )
            return rpcSuccess({ ok: true })
          }
          case 'bots.gmailConnect': {
            if (scenario === 'connection-failure') {
              return rpcFailure('Gmail authorization was not granted.')
            }
            const accountEmail = 'release@example.test'
            detail = { ...detail, gmail: { accountEmail, binding: null, sendingRules: [] } }
            return rpcSuccess({ accountEmail })
          }
          case 'bots.gmailDisconnect':
            detail = { ...detail, gmail: { accountEmail: null, binding: null, sendingRules: [] } }
            return rpcSuccess({ ok: true })
          case 'bots.slackConnect': {
            const connection = {
              workspaceId: 'TRELEASE',
              ownerUserId: 'URELEASE',
              botUserId: 'UWATCHER'
            }
            detail = {
              ...detail,
              slack: { connections: [connection], binding: detail.slack?.binding ?? null }
            }
            return rpcSuccess({ connection })
          }
          case 'bots.slackDisconnect':
            detail = { ...detail, slack: { connections: [], binding: null } }
            return rpcSuccess({ ok: true })
          default:
            return rpcFailure(`Unavailable in this fixture: ${method}`)
        }
      }
    }
  })
  useBotsStore.setState({
    available: true,
    list,
    selectedBotId: selected ? botId : null,
    detail: selected ? detail : null,
    item: isItem && scenario !== 'item-loading' ? buildItem() : null,
    view
  })
  return () => {
    pendingCreate?.resolve()
    useBotsStore.setState(previous, true)
    useAppStore.setState({ rightSidebarOpen, rightSidebarTab, rightSidebarExplorerView })
    setLocalRuntimeCapabilitiesForTests(previousCapabilities)
    restoreBridge()
  }
}
