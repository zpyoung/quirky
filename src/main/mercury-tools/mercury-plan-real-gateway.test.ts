// A grouped plan driven by a deterministic loopback model through the combined owner the runtime
// manager runs: the owner discovers the plan tools on the binding its lease negotiated, the owner
// reviews one immutable plan, Quirky stops after creating the bot, and the next run finishes it
// without a second bot, assignment or launch. Only the no-secret CI job names the combined build;
// elsewhere this skips.

import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AvatarFloorHoldInput, AvatarFloorOutcome } from '../avatar/avatar-floor-hold'
import { PipelineStore } from '../fork-workstreams/pipeline-store'
import { FakeMercuryModel } from '../mercury/__fixtures__/fake-mercury-model'
import { PIN } from '../mercury/__fixtures__/mercury-real-gateway-inputs'
import {
  bindDurableDispatchOrigins,
  type DurableDispatchOrigins
} from '../mercury/__fixtures__/durable-dispatch-origins'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import {
  MERCURY_MCP_ENDPOINT_FILE,
  mercuryProfileKey,
  mercuryProfilePaths
} from '../mercury/mercury-profile-store'
import type * as MercuryProfilesHost from '../mercury/mercury-profiles-host'
import type { MercuryChat } from '../mercury/mercury-session-chat'
import type { RpcDispatchStreamingOptions } from '../runtime/rpc/dispatcher-stream-options'
import { markMercuryOwnerSend } from '../runtime/rpc/methods/mercury-owner-send-origin'
import { resolveRpcCallerIdentity } from '../runtime/rpc/rpc-caller-identity'
import {
  mercuryPlanBotPort,
  mercuryPlanWorld,
  TRIAGE_PLAN,
  type MercuryPlanWorld
} from './__fixtures__/mercury-plan-world'
import { startRealOwner, until, type RealOwnerHarness } from './__fixtures__/real-gateway-owner'
import { mercuryBotEditingOperations } from './mercury-bot-editing-resource'
import { MercuryMcpBridge } from './mercury-mcp-bridge'
import { mercuryPipelineOperations } from './mercury-pipeline-resource'
import { MercuryPlanService } from './mercury-plan-service'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import {
  mercuryOwnerBindsToolSessions,
  planMercuryToolBind,
  type MercuryToolBindDeps
} from './mercury-tool-binder'
import { MercuryToolBindings } from './mercury-tool-bindings'
import { mercuryToolCatalog, type MercuryBridgeTool } from './mercury-tool-catalog'
import type { MercuryToolScope } from './mercury-tool-contract'
import { MercuryToolTurns } from './mercury-tool-turns'

// owner marks are made only on a host that runs Mercury profiles; this suite is that host
vi.mock('../mercury/mercury-profiles-host', async (importOriginal) => ({
  ...(await importOriginal<typeof MercuryProfilesHost>()),
  getMercuryProfiles: () => ({ quirkyProfileId: 'ci' })
}))

/** What your paired phone's socket stamps on the send that starts a turn. */
const PHONE: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'phone-1',
  clientKind: 'mobile',
  callerScope: { kind: 'mobile' }
}

const COMBINED = process.env.MERCURY_REAL_GATEWAY ?? ''
const ON_MAC = process.platform === 'darwin'
const ref = (quirkyProfileId: string) =>
  ({ executionHostId: 'ci', quirkyProfileId, role: 'avatar' }) as const

type Held = { input: AvatarFloorHoldInput; answer: (outcome: AvatarFloorOutcome) => void }

/** One Quirky run's proposal and plan services over the shared database and world. */
function quirkyRun(
  dbPath: string,
  pipelines: PipelineStore,
  world: MercuryPlanWorld,
  options: { stopAfterSave?: boolean } = {}
) {
  const held: Held[] = []
  const store = new MercuryProposalStore(dbPath)
  const hold = (input: AvatarFloorHoldInput, signal: AbortSignal) =>
    new Promise<AvatarFloorOutcome>((resolve) => {
      held.push({ input, answer: resolve })
      signal.addEventListener('abort', () => resolve('timed-out'))
    })
  const operations = [
    ...mercuryBotEditingOperations(mercuryPlanBotPort(world, options)),
    ...mercuryPipelineOperations({ store: pipelines, runs: async () => [] })
  ]
  const proposals = new MercuryProposalService({
    store,
    operations,
    hold,
    actorPermitted: () => true
  })
  const plans = new MercuryPlanService({ store, proposals, hold })
  const tools: MercuryBridgeTool[] = mercuryToolCatalog('avatar', {
    gate: { invoke: async () => ({ result: {} }) },
    reads: [],
    operations,
    proposals,
    plans
  })
  const close = () => {
    plans.close()
    proposals.close()
    store.close()
  }
  return { store, proposals, plans, held, tools, close }
}

type QuirkyRun = ReturnType<typeof quirkyRun>

/** The bridge outlives a Quirky run here only so one owner chat can talk to both runs. */
function bridgeStack(current: () => QuirkyRun, scopes: Map<string, MercuryToolScope>) {
  const turns = new MercuryToolTurns()
  const bindings = new MercuryToolBindings()
  const live = (chatKey: string) => {
    const scope = scopes.get(chatKey)
    const slot: MercuryProfileSlot = {
      quirkyProfileId: chatKey.replace(/-chat$/, ''),
      role: 'avatar'
    }
    return scope === undefined ? null : { slot, scope }
  }
  const slotKey = (slot: MercuryProfileSlot) => mercuryProfileKey(ref(slot.quirkyProfileId))
  const bridge = new MercuryMcpBridge({
    tools: () => current().tools,
    turns,
    bindings,
    resolveSession: live,
    slotKey
  })
  let revision = 1
  const deps = (mercuryRoot: string): MercuryToolBindDeps => ({
    bridge,
    bindings,
    tools: () => current().tools,
    session: live,
    slotKey,
    writeEndpoint: (profileKey, endpoint) =>
      writeFile(
        join(mercuryProfilePaths(mercuryRoot, profileKey).dataDir, MERCURY_MCP_ENDPOINT_FILE),
        JSON.stringify(endpoint),
        { mode: 0o600 }
      ),
    nextRevision: () => (revision += 1)
  })
  return { turns, bridge, deps }
}

describe.skipIf(COMBINED === '' || !ON_MAC)(
  `Quirky plans on the real ${PIN.generation} gateway, through the manager`,
  () => {
    const model = new FakeMercuryModel()
    const scopes = new Map<string, MercuryToolScope>()
    const world = mercuryPlanWorld()
    let owners: RealOwnerHarness | null = null
    let pipelines: PipelineStore | null = null
    let run: QuirkyRun | null = null
    let stack: ReturnType<typeof bridgeStack> | null = null
    let origins: DurableDispatchOrigins | null = null

    const started = () => {
      if (!owners || !pipelines || !run || !stack) {
        throw new Error('the combined owner did not start')
      }
      return { owners, pipelines, run, stack }
    }

    beforeAll(async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      origins = bindDurableDispatchOrigins()
      await model.listen()
      owners = await startRealOwner(COMBINED, model)
      pipelines = new PipelineStore(join(owners.root, 'workspaces'))
      await pipelines.list()
      run = quirkyRun(join(owners.root, 'proposals.db'), pipelines, world, { stopAfterSave: true })
      stack = bridgeStack(() => started().run, scopes)
      await stack.bridge.start()
    }, 180_000)

    afterAll(async () => {
      await owners?.close()
      await stack?.bridge.close()
      run?.close()
      origins?.close()
      await model.close()
      vi.restoreAllMocks()
    }, 60_000)

    async function open(profile: string, scope: MercuryToolScope) {
      const { owners: owner, stack: tools } = started()
      const chatKey = `${profile}-chat`
      scopes.set(chatKey, scope)
      await owner.prepare(ref(profile))
      const service = owner.service((input) =>
        planMercuryToolBind(tools.deps(owner.mercuryRoot), input)
      )
      const client = await service.client(ref(profile))
      return { chat: await client.chat(chatKey, { title: 'Plans', cwd: owner.workspace }), chatKey }
    }

    /** One turn your phone sent on `chat`, answering any native prompt once, as transport only. */
    async function dispatch(chatKey: string, chat: MercuryChat, text: string): Promise<string> {
      const { turns } = started().stack
      const answered = new Set<string>()
      const before = chat.admissions().length
      const clientMessageId = randomUUID()
      markMercuryOwnerSend(
        { caller: resolveRpcCallerIdentity(PHONE), clientKind: PHONE.clientKind },
        {
          sessionId: chatKey,
          messageId: clientMessageId,
          body: { blocks: [{ type: 'text', text }] }
        }
      )
      const origin = origins?.claim(chatKey, clientMessageId, text) ?? null
      const done = turns.submitting(chatKey)
      try {
        const sent = await chat.submit(text)
        if (sent.state === 'admitted') {
          turns.admit(chatKey, sent.receipt.admissionId, origin)
        }
      } finally {
        done()
      }
      await until(
        () => {
          for (const prompt of chat.openPrompts()) {
            if (!answered.has(prompt.promptId)) {
              answered.add(prompt.promptId)
              void chat.respondToApproval(prompt.promptId, 'once').catch(() => {})
            }
          }
          return chat.admissions()[before]?.state === 'terminal'
        },
        'the plan turn',
        90_000
      )
      return JSON.stringify(chat.rows().map((row) => row.body))
    }

    let main: { chat: MercuryChat; chatKey: string } | null = null
    let planId = ''
    let digest = ''
    const opened = () => {
      if (!main) {
        throw new Error('the bound chat did not open')
      }
      return main
    }

    it('offers the plan tools to a propose chat and only plan_get to a read-only one', async () => {
      expect(PIN.expect.managerLifecycle).toBe(true)
      expect(PIN.expect.mcpSessionBinding).toBe(true)
      main = await open('plan-tools', 'propose')
      expect(main.chat.status.state).toBe('attached')
      const [runtime] = started().owners.runtimes
      expect(runtime?.capabilities).toEqual(PIN.expect.runtimeCapabilities)
      expect(runtime?.ignored).toEqual([])
      expect(runtime && mercuryOwnerBindsToolSessions(runtime)).toBe(true)
      const readOnly = await open('plan-read', 'read')
      model.scriptToolCall('plan-read-propose', 'mcp__quirky_plan_propose', TRIAGE_PLAN)
      await dispatch(readOnly.chatKey, readOnly.chat, '[[mq:plan-read-propose]] Set up triage.')
      expect(started().run.held).toHaveLength(0)
      expect(started().run.store.plansWithStatus('pending')).toHaveLength(0)
      model.scriptToolCall('plan-read-get', 'mcp__quirky_plan_get', { planId: 'mpl_missing' })
      const rendered = await dispatch(readOnly.chatKey, readOnly.chat, '[[mq:plan-read-get]] Read.')
      // the read tool reached Quirky, which answered for this chat's own profile only
      expect(rendered).toContain('not_found')
    }, 240_000)

    it('holds one immutable review for the whole plan and changes nothing before the answer', async () => {
      const { run: quirky } = started()
      const { chat, chatKey } = opened()
      model.scriptToolCall('plan-propose', 'mcp__quirky_plan_propose', TRIAGE_PLAN)
      const rendered = await dispatch(chatKey, chat, '[[mq:plan-propose]] Set up triage.')
      expect(rendered).toContain('pending')
      const [plan] = quirky.store.plansWithStatus('pending')
      planId = plan?.id ?? ''
      digest = plan?.digest ?? ''
      expect(quirky.held).toHaveLength(1)
      const review = quirky.held[0]?.input
      expect(review?.requestKey).toBe(`mercury-${planId}`)
      expect(review?.verified?.display).toEqual(quirky.plans.read(planId)?.display)
      expect(review?.verified?.display.join('\n')).toContain(
        'would run every morning once you confirm it in Bot settings'
      )
      expect(plan?.items.map((item) => [item.key, item.after])).toEqual([
        ['bot', []],
        ['pipeline', []],
        ['schedule', ['bot']],
        ['first-sweep', ['bot']]
      ])
      // an answer bound to anything but the reviewed digest is refused
      expect(await quirky.plans.decide(planId, `${digest}x`, 'approve', 'phone')).toEqual({
        state: 'changed'
      })
      expect(world.events).toEqual([])
      expect((await started().pipelines.list()).some((entry) => entry.id === 'triage')).toBe(false)
    }, 240_000)

    it('stops after creating the bot, then the next run finishes the plan in order with nothing repeated or launched', async () => {
      const { run: first, pipelines: library } = started()
      first.held[0]?.answer('approved')
      await until(() => world.events.includes('created Triage'), 'the bot save')
      await until(() => first.store.plan(planId)?.status === 'applying', 'the plan to be mid-apply')
      const botItem = first.store.plan(planId)?.items[0]?.proposalId ?? ''
      expect(first.store.get(botItem)?.status).toBe('approving')
      first.close()

      // Quirky starts again on the same database; the owner chat stays bound to the bridge
      run = quirkyRun(join(started().owners.root, 'proposals.db'), library, world)
      const second = started().run
      await second.plans.resume()
      expect(second.plans.read(planId)?.items.map((item) => item.proposal?.status)).toEqual([
        'applied',
        'applied',
        'applied',
        'applied'
      ])
      expect(second.store.auditFor(botItem).map((entry) => entry.event)).toContain('recovered')
      expect(world.events).toEqual([
        'created Triage',
        'schedule proposed for Triage',
        'assigned Sweep open issues once'
      ])
      const bots = [...world.bots.values()]
      expect(bots.map((bot) => bot.name)).toEqual(['Triage'])
      expect(bots[0]?.schedule).toMatchObject({ confirmedAt: null, nextRunAt: null })
      expect([...world.assignments.values()].map((entry) => [entry.botId, entry.state])).toEqual([
        [bots[0]?.id, 'open']
      ])
      expect((await library.list()).filter((entry) => entry.id === 'triage')).toHaveLength(1)

      // the model reads the finished plan through the owner from the restarted run
      const { chat, chatKey } = opened()
      model.scriptToolCall('plan-get', 'mcp__quirky_plan_get', { planId })
      const read = await dispatch(chatKey, chat, '[[mq:plan-get]] How did it go?')
      expect(read).toContain('applied')

      // asking again keeps what exists, resuming again changes nothing, the old card is settled
      model.scriptToolCall('plan-again', 'mcp__quirky_plan_propose', {
        title: 'Set up triage again',
        items: TRIAGE_PLAN.items.slice(0, 2)
      })
      const again = await dispatch(chatKey, chat, '[[mq:plan-again]] Set it up again.')
      expect(again).toContain('no_change')
      await second.plans.resume()
      expect(await second.plans.decide(planId, digest, 'approve', 'desktop')).toEqual({
        state: 'already-decided',
        status: 'applied'
      })
      expect(world.bots.size).toBe(1)
      expect(world.assignments.size).toBe(1)
      expect(world.events.filter((event) => event.startsWith('home greeting'))).toEqual([])
      expect(second.held).toHaveLength(0)
    }, 300_000)
  }
)
