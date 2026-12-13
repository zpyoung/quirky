// Mercury bots acting on the assignments they carry, against the combined build CI names in
// MERCURY_REAL_GATEWAY_PIN, run through the runtime manager, and a deterministic loopback model.
// The fixer reports and completes its own implementation from the wakes Quirky sent for it; an
// independent Shepherd records checks at the exact head, and is refused both for the commit it saw
// before a push and for a commit Quirky never observed. A turn sent for another assignment, one
// Quirky never marked and a reading chat change nothing. Only the no-secret CI job sets the gateway variable; elsewhere the suite skips.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { BotAssignmentRow } from '../bots/bot-assignment-store'
import { FakeMercuryModel } from '../mercury/__fixtures__/fake-mercury-model'
import { PIN } from '../mercury/__fixtures__/mercury-real-gateway-inputs'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import {
  MERCURY_MCP_ENDPOINT_FILE,
  mercuryProfileKey,
  mercuryProfilePaths,
  type MercuryProfileRef
} from '../mercury/mercury-profile-store'
import type { MercuryChat } from '../mercury/mercury-session-chat'
import {
  FIRST,
  SECOND,
  mercuryAssignmentWorld,
  type AssignmentTree
} from './__fixtures__/mercury-assignment-world'
import { startRealOwner, until, type RealOwnerHarness } from './__fixtures__/real-gateway-owner'
import { MercuryMcpBridge } from './mercury-mcp-bridge'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import { mercuryOwnerBindsToolSessions, planMercuryToolBind } from './mercury-tool-binder'
import { MercuryToolBindings, type MercuryToolBinding } from './mercury-tool-bindings'
import { mercuryToolCatalog } from './mercury-tool-catalog'
import type { MercuryToolScope } from './mercury-tool-contract'

const PINNED = process.env.MERCURY_REAL_GATEWAY ?? ''
const ON_MAC = process.platform === 'darwin'
const PROFILE = 'assignments'
const ASSIGNMENT_TOOLS = [
  'quirky_assignment_result',
  'quirky_assignment_evidence',
  'quirky_assignment_delegate',
  'quirky_assignment_complete'
]

function refFor(botId: string): MercuryProfileRef {
  return { executionHostId: 'ci', quirkyProfileId: PROFILE, role: 'bot', botId }
}

describe.skipIf(PINNED === '' || !ON_MAC)(
  `Mercury bots on their assignments, on the real ${PIN.generation} gateway through the manager`,
  () => {
    const model = new FakeMercuryModel()
    const world = mercuryAssignmentWorld()
    const chats = new Map<string, { botId: string; scope: MercuryToolScope }>()
    const bindings = new MercuryToolBindings()
    // the last binding registered for each chat, so a case can see what it was granted
    const registered = new Map<string, MercuryToolBinding>()
    const register = bindings.register.bind(bindings)
    bindings.register = (capability, binding) => {
      const ok = register(capability, binding)
      if (ok) {
        registered.set(binding.chatKey, binding)
      }
      return ok
    }
    const proposalStore = new MercuryProposalStore(':memory:')
    const tools = mercuryToolCatalog('bot', {
      gate: null,
      reads: [],
      operations: [],
      proposals: new MercuryProposalService({
        store: proposalStore,
        operations: [],
        hold: async () => 'declined',
        actorPermitted: () => false
      }),
      assignments: world.tools
    })
    const live = (chatKey: string) => {
      const entry = chats.get(chatKey)
      return entry
        ? {
            slot: { quirkyProfileId: PROFILE, role: 'bot', botId: entry.botId } as const,
            scope: entry.scope
          }
        : null
    }
    const slotKey = (slot: MercuryProfileSlot) =>
      slot.role === 'bot' ? mercuryProfileKey(refFor(slot.botId)) : ''
    const bridge = new MercuryMcpBridge({
      tools: () => tools,
      turns: world.turns,
      bindings,
      resolveSession: live,
      slotKey
    })
    let revision = 1
    let scenarios = 0
    // the loopback model matches `[[mq:<a-z and ->]]`, so scenario names carry letters only
    const nextScenario = () => {
      scenarios += 1
      let name = ''
      for (let n = scenarios; n > 0; n = Math.floor((n - 1) / 26)) {
        name = String.fromCharCode(97 + ((n - 1) % 26)) + name
      }
      return `assign-${name}`
    }
    let harness: RealOwnerHarness | null = null
    const prepared = new Set<string>()

    beforeAll(async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      await model.listen()
      harness = await startRealOwner(PINNED, model)
      await bridge.start()
    }, 180_000)

    afterAll(async () => {
      await harness?.close()
      await bridge.close()
      proposalStore.close()
      await model.close()
      world.database.close()
      vi.restoreAllMocks()
    }, 60_000)

    function owners(): RealOwnerHarness {
      if (!harness) {
        throw new Error('the real owner did not start')
      }
      return harness
    }

    /** `botId`'s chat on `row`'s item, bound with what `scope` grants it. */
    async function open(
      botId: string,
      row: BotAssignmentRow,
      chatKey: string,
      scope: MercuryToolScope = 'propose'
    ): Promise<MercuryChat> {
      const running = owners()
      world.chatOn(botId, row, chatKey)
      chats.set(chatKey, { botId, scope })
      if (!prepared.has(botId)) {
        prepared.add(botId)
        await running.prepare(refFor(botId))
      }
      const service = running.service((input) =>
        planMercuryToolBind(
          {
            bridge,
            bindings,
            tools: () => tools,
            session: live,
            slotKey,
            writeEndpoint: (profileKey, endpoint) =>
              writeFile(
                join(
                  mercuryProfilePaths(running.mercuryRoot, profileKey).dataDir,
                  MERCURY_MCP_ENDPOINT_FILE
                ),
                JSON.stringify(endpoint),
                { mode: 0o600 }
              ),
            nextRevision: () => (revision += 1)
          },
          input
        )
      )
      const client = await service.client(refFor(botId))
      return client.chat(chatKey, { title: row.title, cwd: running.workspace })
    }

    /**
     * One turn Quirky sent on `chat` and recorded as `origin`, in which the model calls `tool` once,
     * answering any native prompt once as transport only. Returns what the chat rendered.
     */
    async function turn(
      chatKey: string,
      chat: MercuryChat,
      tool: string,
      args: Record<string, unknown>,
      origin: MercuryDispatchOrigin | null,
      granted = true
    ): Promise<string> {
      const scenario = nextScenario()
      model.scriptToolCall(scenario, `mcp__${tool}`, args)
      const answered = new Set<string>()
      const before = chat.admissions().length
      const shown = chat.rows().length
      const done = world.turns.submitting(chatKey)
      try {
        const sent = await chat.submit(`[[mq:${scenario}]] Work on your assignment.`)
        if (sent.state !== 'admitted') {
          return JSON.stringify({ refusedSend: sent.state })
        }
        world.turns.admit(chatKey, sent.receipt.admissionId, origin)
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
        'the assignment turn',
        90_000
      )
      const rendered = JSON.stringify(
        chat
          .rows()
          .slice(shown)
          .map((row) => row.body)
      )
      // a scripted call the model never made proves nothing, so say so instead of a vague mismatch
      if (granted && !model.forScenario(scenario).some((request) => request.afterTool)) {
        throw new Error(`the model never got a result for ${tool} on ${chatKey}: ${rendered}`)
      }
      return rendered
    }

    const current = (row: BotAssignmentRow) => world.assignments.require(row.assignmentId)
    // each case's tree stays open, so each needs its own PR or one refresh would move them all
    const trees: AssignmentTree[] = []
    const treeFor = (key: string) => {
      const tree = world.tree(key)
      trees.push(tree)
      return tree
    }
    const prOf = (tree: AssignmentTree) =>
      `https://github.com/acme/app/pull/${trees.indexOf(tree) + 1}`
    const heads = () => trees.map((tree) => current(tree.fix).headSha)
    const evidenceAt = (tree: AssignmentTree, commitSha: string) =>
      world.assignments
        .view(current(tree.fix))
        .evidence.filter((entry) => entry.commitSha === commitSha && entry.state === 'valid')
        .map(({ kind, verdict }) => `${kind}:${verdict}`)
        // the store keeps evidence in no defined order, so compare the exact sorted list
        .sort((a, b) => a.localeCompare(b))
    const checks = (tree: AssignmentTree, commitSha: string) => ({
      assignmentId: tree.fix.assignmentId,
      fromAssignmentId: tree.watch.assignmentId,
      kind: 'checks',
      verdict: 'pass',
      commitSha
    })
    const fixResult = (tree: AssignmentTree, resultId: string, commitSha: string) => ({
      assignmentId: tree.fix.assignmentId,
      resultId,
      attempt: current(tree.fix).attempt,
      summary: 'Guarded the redirect',
      commitSha,
      prUrl: prOf(tree)
    })
    const review = (tree: AssignmentTree, commitSha: string) =>
      world.assignments.recordEvidence(
        { kind: 'bot', botId: 'reviewer' },
        {
          assignmentId: tree.fix.assignmentId,
          fromAssignmentId: tree.review.assignmentId,
          kind: 'review',
          verdict: 'pass',
          commitSha
        }
      )
    /** The fixer's result at `commitSha` written straight to the store, for cases about judges. */
    const reported = (tree: AssignmentTree, commitSha: string) =>
      world.assignments.submitResult(
        { kind: 'bot', botId: 'fixer' },
        fixResult(tree, `store-${commitSha}`, commitSha)
      )

    it('binds the assignment tools to each bot chat that may propose', async () => {
      const tree = treeFor('bind')
      const fixer = await open('fixer', tree.fix, 'fixer-bind')
      const shepherd = await open('shepherd', tree.watch, 'shepherd-bind')
      expect(fixer.status.state).toBe('attached')
      expect(shepherd.status.state).toBe('attached')
      const [runtime] = owners().runtimes
      expect(runtime?.capabilities).toEqual(PIN.expect.runtimeCapabilities)
      expect(runtime && mercuryOwnerBindsToolSessions(runtime)).toBe(true)
      for (const chatKey of ['fixer-bind', 'shepherd-bind']) {
        expect(registered.get(chatKey)?.tools).toEqual(new Set(ASSIGNMENT_TOOLS))
      }
    }, 240_000)

    it('lets the fixer report its implementation from the wake Quirky sent for it', async () => {
      const tree = treeFor('report')
      const fixer = await open('fixer', tree.fix, 'fixer-report')
      const rendered = await turn(
        'fixer-report',
        fixer,
        'quirky_assignment_result',
        fixResult(tree, 'fix-1', FIRST),
        world.wake(tree.fix)
      )
      expect(rendered).toContain('accepted')
      const fix = world.assignments.view(current(tree.fix))
      expect(fix.headSha).toBe(FIRST)
      expect(fix.result).toMatchObject({ resultId: 'fix-1', commitSha: FIRST })
    }, 240_000)

    it("records the Shepherd's checks at the exact head and refuses a commit it saw before a push or Quirky never saw", async () => {
      const tree = treeFor('judge')
      await reported(tree, FIRST)
      await review(tree, FIRST)
      const shepherd = await open('shepherd', tree.watch, 'shepherd-judge')
      const judge = (args: Record<string, unknown>) =>
        turn('shepherd-judge', shepherd, 'quirky_assignment_evidence', args, world.wake(tree.watch))
      expect(await judge(checks(tree, FIRST))).toContain('accepted')
      expect(evidenceAt(tree, FIRST)).toEqual(['checks:pass', 'review:pass'])

      const before = heads()
      expect(await world.assignments.observePullRequestHead(prOf(tree), SECOND)).toBe(1)
      // only this tree's fix follows its PR; every other tree keeps the head it had
      expect(heads()).toEqual(before.map((head, index) => (trees[index] === tree ? SECOND : head)))
      expect(await judge(checks(tree, FIRST))).toContain('stale-commit')
      expect(evidenceAt(tree, FIRST)).toEqual([])
      expect(evidenceAt(tree, SECOND)).toEqual([])
      expect(await judge({ ...checks(tree, 'c3c3c3c3c3c3c3c3'), kind: 'monitor' })).toContain(
        'stale-commit'
      )
      expect(current(tree.fix).headSha).toBe(SECOND)
    }, 300_000)

    it('changes nothing for a turn sent for another assignment, one never marked, or a reading chat', async () => {
      const tree = treeFor('refuse')
      await reported(tree, FIRST)
      const shepherd = await open('shepherd', tree.watch, 'shepherd-refuse')
      const wrong = await turn(
        'shepherd-refuse',
        shepherd,
        'quirky_assignment_evidence',
        { ...checks(tree, FIRST), fromAssignmentId: tree.review.assignmentId },
        world.wake(tree.watch)
      )
      expect(wrong).toContain('acts only on that one')
      const fixer = await open('fixer', tree.fix, 'fixer-refuse')
      const unmarked = await turn(
        'fixer-refuse',
        fixer,
        'quirky_assignment_complete',
        { assignmentId: tree.fix.assignmentId, revision: current(tree.fix).revision },
        null
      )
      expect(unmarked).toContain('origin_unconfirmed')
      const reading = await open('shepherd', tree.watch, 'shepherd-read', 'read')
      expect(registered.get('shepherd-read')).toBeUndefined()
      await turn(
        'shepherd-read',
        reading,
        'quirky_assignment_evidence',
        checks(tree, FIRST),
        world.wake(tree.watch),
        false
      )
      expect(evidenceAt(tree, FIRST)).toEqual([])
      expect(current(tree.fix).state).toBe('open')
    }, 300_000)

    it("completes the fixer's own work once review and checks hold at its head", async () => {
      const tree = treeFor('complete')
      const fixer = await open('fixer', tree.fix, 'fixer-complete')
      const shepherd = await open('shepherd', tree.watch, 'shepherd-complete')
      expect(
        await turn(
          'fixer-complete',
          fixer,
          'quirky_assignment_result',
          fixResult(tree, 'fix-1', SECOND),
          world.wake(tree.fix)
        )
      ).toContain('accepted')
      await review(tree, SECOND)
      expect(
        await turn(
          'shepherd-complete',
          shepherd,
          'quirky_assignment_evidence',
          checks(tree, SECOND),
          world.wake(tree.watch)
        )
      ).toContain('accepted')
      expect(evidenceAt(tree, SECOND)).toEqual(['checks:pass', 'review:pass'])
      const completed = await turn(
        'fixer-complete',
        fixer,
        'quirky_assignment_complete',
        { assignmentId: tree.fix.assignmentId, revision: current(tree.fix).revision },
        world.wake(tree.fix)
      )
      expect(completed).toContain('accepted')
      expect(current(tree.fix).state).toBe('done')
      expect(current(tree.root).state).toBe('open')
    }, 300_000)
  }
)
