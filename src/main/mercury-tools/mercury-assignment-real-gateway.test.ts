// Mercury bots acting on the assignments they carry, against the combined build CI names in
// MERCURY_REAL_GATEWAY_PIN, run through the runtime manager, and a deterministic loopback model.
// The fixer reports and completes its own implementation from the wakes Quirky sent for it; an
// independent Shepherd records checks at the exact head, and is refused both for the commit it saw
// before a push and for a commit Quirky never observed. A turn sent for another assignment, one
// Quirky never marked and a reading chat change nothing. Only the no-secret CI job sets the gateway variable; elsewhere the suite skips.

import { randomUUID } from 'node:crypto'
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
  PR_URL,
  SECOND,
  mercuryAssignmentWorld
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
    const tree = world.tree()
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
      origin: MercuryDispatchOrigin | null
    ): Promise<string> {
      const scenario = `assign-${randomUUID().slice(0, 8)}`
      model.scriptToolCall(scenario, `mcp__${tool}`, args)
      const answered = new Set<string>()
      const before = chat.admissions().length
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
      return JSON.stringify(chat.rows().map((row) => row.body))
    }

    const current = (row: BotAssignmentRow) => world.assignments.require(row.assignmentId)
    const evidenceAt = (commitSha: string) =>
      world.assignments
        .view(current(tree.fix))
        .evidence.filter((entry) => entry.commitSha === commitSha && entry.state === 'valid')
        .map(({ kind, verdict }) => `${kind}:${verdict}`)
    const checks = (commitSha: string) => ({
      assignmentId: tree.fix.assignmentId,
      fromAssignmentId: tree.watch.assignmentId,
      kind: 'checks',
      verdict: 'pass',
      commitSha
    })
    const review = (commitSha: string) =>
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

    let fixer: MercuryChat | null = null
    let shepherd: MercuryChat | null = null
    const chatsOpen = () => {
      if (!fixer || !shepherd) {
        throw new Error('the bot chats did not open')
      }
      return { fixer, shepherd }
    }

    it('binds the assignment tools to each bot chat that may propose', async () => {
      fixer = await open('fixer', tree.fix, 'fixer-chat')
      shepherd = await open('shepherd', tree.watch, 'shepherd-chat')
      expect(fixer.status.state).toBe('attached')
      expect(shepherd.status.state).toBe('attached')
      const [runtime] = owners().runtimes
      expect(runtime?.capabilities).toEqual(PIN.expect.runtimeCapabilities)
      expect(runtime && mercuryOwnerBindsToolSessions(runtime)).toBe(true)
      for (const chatKey of ['fixer-chat', 'shepherd-chat']) {
        expect(registered.get(chatKey)?.tools).toEqual(new Set(ASSIGNMENT_TOOLS))
      }
    }, 240_000)

    it('lets the fixer report its implementation from the wake Quirky sent for it', async () => {
      const rendered = await turn(
        'fixer-chat',
        chatsOpen().fixer,
        'quirky_assignment_result',
        {
          assignmentId: tree.fix.assignmentId,
          resultId: 'fix-1',
          attempt: 1,
          summary: 'Guarded the redirect',
          commitSha: FIRST,
          prUrl: PR_URL
        },
        world.wake(tree.fix)
      )
      expect(rendered).toContain('accepted')
      const fix = world.assignments.view(current(tree.fix))
      expect(fix.headSha).toBe(FIRST)
      expect(fix.result).toMatchObject({ resultId: 'fix-1', commitSha: FIRST })
    }, 240_000)

    it("records the Shepherd's checks at the exact head and refuses the commit it saw before a push", async () => {
      const { shepherd: chat } = chatsOpen()
      await review(FIRST)
      await turn(
        'shepherd-chat',
        chat,
        'quirky_assignment_evidence',
        checks(FIRST),
        world.wake(tree.watch)
      )
      expect(evidenceAt(FIRST)).toEqual(['review:pass', 'checks:pass'])

      expect(await world.assignments.observePullRequestHead(PR_URL, SECOND)).toBe(1)
      const stale = await turn(
        'shepherd-chat',
        chat,
        'quirky_assignment_evidence',
        checks(FIRST),
        world.wake(tree.watch)
      )
      expect(stale).toContain('stale-commit')
      expect(evidenceAt(FIRST)).toEqual([])
      expect(evidenceAt(SECOND)).toEqual([])
      // a monitor naming a commit Quirky never observed is refused, and the head stays put
      const unobserved = await turn(
        'shepherd-chat',
        chat,
        'quirky_assignment_evidence',
        { ...checks('c3c3c3c3c3c3c3c3'), kind: 'monitor' },
        world.wake(tree.watch)
      )
      expect(unobserved).toContain('stale-commit')
      expect(current(tree.fix).headSha).toBe(SECOND)
    }, 240_000)

    it('changes nothing for a turn sent for another assignment, one never marked, or a reading chat', async () => {
      const { shepherd: chat, fixer: fixerChat } = chatsOpen()
      const wrong = await turn(
        'shepherd-chat',
        chat,
        'quirky_assignment_evidence',
        { ...checks(SECOND), fromAssignmentId: tree.review.assignmentId },
        world.wake(tree.watch)
      )
      expect(wrong).toContain('acts only on that one')
      const unmarked = await turn(
        'fixer-chat',
        fixerChat,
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
        checks(SECOND),
        world.wake(tree.watch)
      )
      expect(evidenceAt(SECOND)).toEqual([])
      expect(current(tree.fix).state).toBe('open')
    }, 300_000)

    it("completes the fixer's own work once review and checks hold at the new head", async () => {
      const { fixer: fixerChat, shepherd: chat } = chatsOpen()
      await turn(
        'fixer-chat',
        fixerChat,
        'quirky_assignment_result',
        {
          assignmentId: tree.fix.assignmentId,
          resultId: 'fix-2',
          attempt: 1,
          summary: 'Pushed the guard for the second redirect',
          commitSha: SECOND,
          prUrl: PR_URL
        },
        world.wake(tree.fix)
      )
      await review(SECOND)
      await turn(
        'shepherd-chat',
        chat,
        'quirky_assignment_evidence',
        checks(SECOND),
        world.wake(tree.watch)
      )
      expect(evidenceAt(SECOND)).toEqual(['review:pass', 'checks:pass'])
      const completed = await turn(
        'fixer-chat',
        fixerChat,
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
