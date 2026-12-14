import { randomUUID } from 'node:crypto'
import { scopedBotItems } from '../plugins/plugin-bot-items'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { IssueRecord } from '../../shared/issues/issue-types'
import type { BotHandoffLineage } from '../../shared/bots/bot-handoff'
import type { PinnedPlan } from '../../shared/issues/workflows/workflow-run-types'
import { BotDatabase } from './bot-database'
import { BotRuntime } from './bot-runtime'
import { BotStore } from './bot-store'
import { createBotWorkflowLauncher } from './workflow-bot-launcher'

const bot: BotDefinition = {
  id: 'bot-scout',
  name: 'Scout',
  instructions: 'Triage what you are handed.',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: false,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null
}
const lineage: BotHandoffLineage = { runId: 'wfr_1', stepId: 'hand', depth: 1 }
const request = {
  botId: bot.id,
  title: 'QRK-1 Flaky login',
  text: 'Look into the flaky login test.',
  externalKey: 'wfr_1/hand',
  attempt: 1,
  lineage
}

const plan: PinnedPlan = {
  action: 'hand_to_bot',
  pipelineId: null,
  pipelineRev: null,
  pipelineHash: null,
  pipelineName: null,
  repoId: null,
  baseRef: null,
  workspaceKey: null,
  orchestratorAgent: null,
  orchestratorModel: null,
  workstreamId: null,
  botId: bot.id,
  summary: 'Hand to Scout',
  hash: 'plan-hash'
}
const issue: IssueRecord = {
  uid: 'issue-uid-1',
  id: 'QRK-1',
  projectKey: 'project-1',
  number: 1,
  kind: 'bug',
  title: 'Flaky login',
  description: 'It fails on CI.',
  status: 'todo',
  cancelReason: null,
  priority: 'high',
  labels: [],
  location: null,
  relations: [],
  linkedWork: [],
  filedBy: { kind: 'human' },
  workedBy: null,
  aliases: [],
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  lastTouchedAt: 1
}

let home: string
let database: BotDatabase
let store: BotStore
let runtime: BotRuntime
let launched: { sessionId: string; prompt: string }[]
let sent: string[]
let launchCrash: 'before' | 'after' | null

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'quirky-bot-workflow-'))
  database = new BotDatabase(':memory:')
  store = new BotStore(database)
  store.saveBot(bot)
  launched = []
  sent = []
  launchCrash = null
  let session = 0
  runtime = new BotRuntime({
    store,
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'home',
        workspaceKey: 'folder:home',
        folderPath: home
      }),
      mintSessionId: () => `session-${++session}`,
      launch: async ({ sessionId, prompt }) => {
        if (launchCrash === 'before') {
          throw new Error('the process died before the launch')
        }
        launched.push({ sessionId, prompt })
        if (launchCrash === 'after') {
          throw new Error('the process died after the launch')
        }
        return { tabId: null }
      },
      send: async (_sessionId, text) => {
        sent.push(text)
        return true
      },
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null,
      sessionExists: async (sessionId) => launched.some((entry) => entry.sessionId === sessionId)
    },
    avatar: {
      logUpdate: () => {},
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected profile request')
    },
    isBotHomeLocation: () => false,
    warn: () => {}
  })
})

afterEach(async () => {
  database.close()
  await rm(home, { recursive: true, force: true })
})

const delivery = (itemId: string) => store.workflow.info(itemId)?.delivery

describe('items a workflow hands to a bot', () => {
  it('opens one item per external key however often the step asks', async () => {
    const first = await runtime.openItemForWorkflow(request)
    const again = await runtime.openItemForWorkflow(request)

    expect(again.item.id).toBe(first.item.id)
    expect(runtime.findItemsByExternalKey(request.externalKey)).toHaveLength(1)
    expect(store.listOpenItems(bot.id)).toHaveLength(1)
    expect(launched).toHaveLength(1)
    expect(first.delivered).toBe(true)
  })

  it('delivers in a new chat and never sends into an existing session', async () => {
    store.saveChat({
      id: 'bchat_home',
      botId: bot.id,
      kind: 'home',
      title: 'Home',
      sessionId: 'session-home',
      tabId: null,
      itemId: null,
      createdAt: 1,
      lastActiveAt: 1
    })

    const { item } = await runtime.openItemForWorkflow(request)

    expect(sent).toEqual([])
    expect(launched).toHaveLength(1)
    expect(launched[0].sessionId).not.toBe('session-home')
    expect(launched[0].prompt).toContain('Look into the flaky login test.')
    expect(store.chatBySession(launched[0].sessionId)?.itemId).toBe(item.id)
    expect(delivery(item.id)?.state).toBe('delivered')
  })

  it('launches exactly one session when it stopped at pending, before the launch, or after it', async () => {
    const pending = store.workflow.open({ ...request, externalKey: 'wfr_1/pending' })
    expect(delivery(pending.item.id)?.state).toBe('pending')
    await runtime.deliverWorkflowItem(pending.item.id)

    launchCrash = 'before'
    const before = store.workflow.open({ ...request, externalKey: 'wfr_1/before' })
    await expect(runtime.deliverWorkflowItem(before.item.id)).rejects.toThrow('before the launch')
    expect(delivery(before.item.id)?.state).toBe('sending')
    launchCrash = null
    await runtime.deliverWorkflowItem(before.item.id)

    launchCrash = 'after'
    const after = store.workflow.open({ ...request, externalKey: 'wfr_1/after' })
    await expect(runtime.deliverWorkflowItem(after.item.id)).rejects.toThrow('after the launch')
    launchCrash = null
    await runtime.deliverWorkflowItem(after.item.id)
    await runtime.deliverWorkflowItem(after.item.id)

    expect(launched).toHaveLength(3)
    expect(new Set(launched.map((entry) => entry.sessionId)).size).toBe(3)
    for (const { item } of [pending, before, after]) {
      expect(delivery(item.id)?.state).toBe('delivered')
    }
  })

  it.each([
    ['unknown state', "UPDATE bot_items SET delivery_state='unrecognized' WHERE id=?"],
    ['missing session', 'UPDATE bot_items SET delivery_session_id=NULL WHERE id=?'],
    ['missing chat', 'UPDATE bot_items SET delivery_chat_id=NULL WHERE id=?'],
    ['reset state with launch IDs', "UPDATE bot_items SET delivery_state='pending' WHERE id=?"],
    ['missing attempt', 'UPDATE bot_items SET workflow_attempt=NULL WHERE id=?'],
    ['unreadable lineage', "UPDATE bot_items SET workflow_lineage_json='{}' WHERE id=?"]
  ])('does not start a second chat when recovery finds %s', async (_, sql) => {
    const { item } = store.workflow.open(request)
    launchCrash = 'after'
    await expect(runtime.deliverWorkflowItem(item.id)).rejects.toThrow('after the launch')
    launchCrash = null
    database.connection().prepare(sql).run(item.id)
    expect(store.workflow.info(item.id)).toBeNull()
    await expect(runtime.deliverWorkflowItem(item.id)).rejects.toThrow('cannot be delivered')
    await expect(runtime.openItemForWorkflow(request)).rejects.toThrow(
      'Cannot verify prior bot delivery'
    )
    expect(await createBotWorkflowLauncher(runtime).find(request.externalKey)).toMatchObject({
      state: 'unknown'
    })
    expect(launched).toHaveLength(1)
  })

  it('queues for a paused bot and the drain delivers it once', async () => {
    runtime.setPaused(bot.id, true)

    const { item, delivered } = await runtime.openItemForWorkflow(request)

    expect(delivered).toBe(false)
    expect(delivery(item.id)?.state).toBe('queued')
    expect(runtime.queuedCount(bot.id)).toBe(1)
    expect(launched).toEqual([])

    runtime.setPaused(bot.id, false)
    await runtime.flushSome(bot.id, 5)
    await runtime.flushSome(bot.id, 5)

    expect(launched).toHaveLength(1)
    expect(runtime.queuedCount(bot.id)).toBe(0)
    expect(delivery(item.id)?.state).toBe('delivered')
  })

  it('tells each close listener once, however often the item is closed', async () => {
    const closes: string[] = []
    runtime.onItemClosed((closed) => closes.push(`${closed.id}:${closed.status}`))
    const { item } = await runtime.openItemForWorkflow(request)

    await runtime.closeItem(item.id, 'done', 'Shipped')
    await runtime.closeItem(item.id, 'canceled', 'Too late')

    expect(closes).toEqual([`${item.id}:done`])
  })

  it('opens the next item for a Retry only after the first one closed', async () => {
    const first = await runtime.openItemForWorkflow(request)
    await runtime.closeItem(first.item.id, 'canceled', 'Gave up')

    const retry = await runtime.openItemForWorkflow({ ...request, attempt: 2 })

    expect(retry.item.id).not.toBe(first.item.id)
    expect(store.workflow.info(retry.item.id)?.attempt).toBe(2)
    expect(runtime.findItemsByExternalKey(request.externalKey).map((item) => item.id)).toEqual([
      retry.item.id,
      first.item.id
    ])
  })
})

describe('the bot launcher the engine drives', () => {
  const origin = { stepKey: request.externalKey, attempt: 1, lineage }
  const intent = { worktreeName: null, branchName: null, title: request.title }

  it('finds nothing, then an incomplete item, then a live one, then an ended one', async () => {
    const launcher = createBotWorkflowLauncher(runtime)
    expect(await launcher.find(origin.stepKey)).toEqual({ state: 'none' })

    const opened = store.workflow.open(request)
    expect(await launcher.find(origin.stepKey)).toMatchObject({
      state: 'incomplete',
      attempt: 1
    })

    await runtime.deliverWorkflowItem(opened.item.id)
    expect(await launcher.find(origin.stepKey)).toMatchObject({ state: 'live' })

    await runtime.closeItem(opened.item.id, 'done', 'Handled')
    expect(await launcher.find(origin.stepKey)).toMatchObject({
      state: 'ended',
      status: { state: 'done' }
    })
  })

  it('reports the item as done, failed with the close note, failed at its cap, or gone', async () => {
    const launcher = createBotWorkflowLauncher(runtime)
    const started = await launcher.launch(plan, origin, issue, intent)
    if (started.status !== 'started') {
      throw new Error('expected the launch to start')
    }
    const { resource } = started
    if (resource.kind !== 'bot-item') {
      throw new Error('expected a bot item')
    }
    expect(await launcher.status(resource)).toEqual({ state: 'running', attention: null })

    const item = store.getItem(resource.itemId)
    if (!item) {
      throw new Error('expected the item to exist')
    }
    store.saveItem({ ...item, status: 'needs-you', cappedAt: 5 })
    expect(await launcher.status(resource)).toEqual({
      state: 'failed',
      reason: 'the bot hit its cap'
    })

    await runtime.closeItem(item.id, 'canceled', 'Not worth it')
    expect(await launcher.status(resource)).toEqual({ state: 'failed', reason: 'Not worth it' })
    expect(await launcher.status({ ...resource, itemId: 'bitm_missing' })).toEqual({
      state: 'gone'
    })
  })

  it('refuses a bot that is gone before it creates anything', async () => {
    const launcher = createBotWorkflowLauncher(runtime)

    const result = await launcher.launch({ ...plan, botId: 'bot-missing' }, origin, issue, intent)

    expect(result).toMatchObject({ status: 'refused', code: 'bot_unavailable' })
    expect(runtime.findItemsByExternalKey(origin.stepKey)).toEqual([])
  })
})

it('keeps notebook jobs scoped and recovers an interrupted delivery without starting another chat', async ({
  onTestFinished
}) => {
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const pluginKey = 'lab.notebook'
  const projectKey = 'folder:notes'
  const other = 'folder:other'
  const plugin = {
    pluginKey,
    rootDir: '/notebook',
    isDev: false,
    contentHash: null,
    consentFingerprint: '',
    projectScopes: [projectKey, other],
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      pluginApi: 2,
      publisher: 'lab',
      id: 'notebook',
      name: 'Notebook',
      version: '1.0.0',
      engines: { quirky: '>=2.0.0' },
      main: 'worker.mjs',
      requires: { commands: 1, projects: 1, invocation: 1, botItems: 1, jobs: 1 },
      capabilities: [{ kind: 'projects:read' }, { kind: 'jobs:own' }, { kind: 'botItems:send' }],
      contributes: {
        commands: [{ id: 'check', title: 'Check notes' }],
        jobs: [{ id: 'review', command: 'check', version: 1 }]
      }
    })
  }
  const catalog = async () => ({
    repos: [],
    projects: [],
    groups: [],
    worktrees: [],
    folders: ['notes', 'other'].map((id) => ({ id, name: id, projectGroupId: null }))
  })
  const lease = { jobId: randomUUID(), token: randomUUID() }
  const verify = vi.fn(async (method: string, input: unknown) => {
    expect(method).toBe('jobs.verify')
    expect(input).toEqual({ lease })
  })
  const invoke = (method: 'botItems.list' | 'botItems.execute', input: unknown) =>
    scopedBotItems(
      plugin,
      method,
      input,
      () => runtime,
      catalog,
      verify,
      () => {}
    )
  const send = {
    action: 'send',
    botId: bot.id,
    key: 'review',
    attempt: 1,
    lineage,
    title: 'Weekly notes',
    text: 'Check this note'
  }
  const job = (payload: object) => invoke('botItems.execute', { lease, projectKey, ...payload })
  vi.stubEnv('QUIRKY_PLUGIN_BOT_SCOPES', '{}')
  expect(await invoke('botItems.list', { projectKey })).toEqual([])
  await expect(job(send)).rejects.toThrow('scope_denied')
  store.saveBot({ ...bot, id: 'bot-private', name: 'Private' })
  vi.stubEnv(
    'QUIRKY_PLUGIN_BOT_SCOPES',
    JSON.stringify({ [pluginKey]: { [projectKey]: [bot.id], [other]: [bot.id] } })
  )
  expect(await invoke('botItems.list', { projectKey })).toEqual([{ id: bot.id, name: bot.name }])
  await expect(job({ ...send, botId: 'bot-private' })).rejects.toThrow('scope_denied')
  verify.mockRejectedValueOnce(new Error('stale_lease'))
  await expect(job(send)).rejects.toThrow('stale_lease')
  expect(launched).toHaveLength(0)
  launchCrash = 'after'
  await expect(job(send)).rejects.toThrow('after the launch')
  launchCrash = null
  const find = { action: 'find', key: send.key }
  expect(await job({ ...find, projectKey: other })).toBeNull()
  const found = await job(find)
  if (!found || Array.isArray(found)) {
    throw new Error('Missing notebook delivery')
  }
  expect(found.delivered).toBe(false)
  const resume = { action: 'resume', itemId: found.itemId }
  await expect(job({ ...resume, projectKey: other })).rejects.toThrow('scope_denied')
  expect(await job(resume)).toMatchObject({ delivered: true, itemId: found.itemId })
  await expect(job({ ...send, text: 'Changed' })).rejects.toThrow('revision_conflict')
  await expect(job({ ...send, attempt: 2 })).rejects.toThrow('revision_conflict')
  await runtime.closeItem(found.itemId, 'done', 'Private note')
  expect(await job(send)).toEqual({ ...found, delivered: true, status: 'done' })
  expect(launched).toHaveLength(1)
  database.connection().prepare("UPDATE bot_items SET item_json='{}' WHERE id=?").run(found.itemId)
  await expect(job(find)).rejects.toThrow('Cannot verify prior bot delivery')
  await expect(job(send)).rejects.toThrow('Cannot verify prior bot delivery')
  expect(launched).toHaveLength(1)
  vi.stubEnv('QUIRKY_PLUGIN_BOT_SCOPES', '{}')
  await expect(job(resume)).rejects.toThrow('scope_denied')
})
