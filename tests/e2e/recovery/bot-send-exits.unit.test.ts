import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { AgentJournalSubmission } from '../../../src/shared/agent-session-journal-types'
import { BotDatabase } from '../../../src/main/bots/bot-database'
import { botReceiptFromEvidence } from '../../../src/main/bots/bot-delivery-receipts'
import { BotRuntime } from '../../../src/main/bots/bot-runtime'
import { BotScheduler } from '../../../src/main/bots/bot-scheduler'
import { BotStore } from '../../../src/main/bots/bot-store'
import { EXITED } from './exit-boundaries'
import { recordObservation } from './recovery-observation'

const BOT = 'bot-a'
/** Past the delivery lease, so a restarted host may take the row over. */
const AFTER_LEASE_MS = 121_000

/** Real bot database, store, drain and receipt rules; the chat host is a counted journal. */
async function botWorld() {
  const directory = await mkdtemp(join(tmpdir(), 'bot-recovery-'))
  const home = join(directory, 'home')
  let now = Date.parse('2026-12-01T10:00:00Z')
  const database = new BotDatabase(join(directory, 'bots.db'))
  onTestFinished(async () => {
    database.close()
    await rm(directory, { recursive: true, force: true })
  })
  const store = new BotStore(database, () => now)
  store.saveBot({
    id: BOT,
    name: 'Release bot',
    instructions: 'Keep the release moving.',
    channels: ['home'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  })
  // The nightly tidy-up is already done, so a pass launches only deliveries.
  store.setSetting(`tidy:${BOT}`, { lastSlot: Date.parse('2027-01-01Z'), lastResult: 'unchanged' })

  const chats: string[] = []
  const sends: { operationId: string; verdict: 'accepted' | 'unknown' }[] = []
  let nextSend: { lost: 'host' | 'reply'; verdict: 'accepted' | 'unknown' } | null = null
  const launcher = {
    ensureHome: async () => ({
      folderWorkspaceId: BOT,
      workspaceKey: `folder:${BOT}` as const,
      folderPath: home
    }),
    mintSessionId: () => `session-${chats.length + 1}`,
    launch: async ({ sessionId }: { sessionId: string }) => {
      chats.push(sessionId)
      return { tabId: null }
    },
    send: async (_session: string, _text: string, _before?: () => void, operationId?: string) => {
      const loss = nextSend
      nextSend = null
      sends.push({ operationId: operationId ?? '', verdict: loss?.verdict ?? 'accepted' })
      if (loss?.lost === 'host') {
        return EXITED
      }
      if (loss) {
        throw new Error('bot chat reply timed out')
      }
      return true
    },
    receipt: async (_session: string, clientMessageId: string | null) => {
      const sent = sends.find((entry) => entry.operationId === clientMessageId)
      const submission: AgentJournalSubmission | undefined =
        clientMessageId === null
          ? undefined
          : sent && {
              clientMessageId,
              fence: 1,
              payloadFingerprint: '0'.repeat(64),
              dispatchState: sent.verdict,
              providerItemId: null,
              reason: null,
              submittedAt: now,
              resolvedAt: now
            }
      return clientMessageId === null
        ? { state: 'accepted' as const, receipt: { kind: 'host' as const, clientMessageId } }
        : botReceiptFromEvidence({ receiver: 'claude', hostRecord: true, submission })
    },
    close: async () => {},
    retireIdle: async (_id: string, retire: () => boolean) => {
      retire()
    },
    lastReply: async () => null
  }
  const boot = () => {
    const runtime = new BotRuntime({
      store,
      now: () => now,
      launcher,
      avatar: {
        logUpdate: () => {},
        raise: async () => {},
        orphaned: () => {},
        isLive: async () => false,
        cancelAsks: () => {}
      },
      toolProfile: () => {
        throw new Error('unexpected tool profile')
      },
      toolFreeProfile: () => {
        throw new Error('unexpected tool-free profile')
      },
      isBotHomeLocation: () => false,
      deliveryTurnTimeoutMs: 10 * 60_000,
      deliveryReceiptTimeoutMs: 50,
      warn: () => {}
    })
    const scheduler = new BotScheduler({ runtime, now: () => now, warn: () => {} })
    return { runtime, scheduler }
  }
  /** A reminder set from a chat wakes the bot in that same chat. */
  const remind = (id: string, chatId: string | null = null) =>
    store.saveWait({
      id,
      botId: BOT,
      itemId: null,
      chatId,
      kind: 'reminder',
      note: `Reminder ${id}`,
      dueAt: now,
      expiryOnly: false,
      state: 'pending',
      createdAt: now,
      firedAt: null
    })
  return {
    store,
    chats,
    sends,
    boot,
    remind,
    losing: (lost: 'host' | 'reply', verdict: 'accepted' | 'unknown') => {
      nextSend = { lost, verdict }
    },
    advance: (ms: number) => {
      now += ms
    }
  }
}

it.each([
  { lost: 'host', verdict: 'accepted', state: 'accepted' },
  { lost: 'host', verdict: 'unknown', state: 'unknown' },
  { lost: 'reply', verdict: 'accepted', state: 'accepted' },
  { lost: 'reply', verdict: 'unknown', state: 'unknown' }
] as const)(
  'sends into an existing bot chat once when the $lost is lost and the journal says $verdict',
  async ({ lost, verdict, state }) => {
    const world = await botWorld()
    const first = world.boot()
    world.remind('r1')
    await first.scheduler.tick()
    expect(world.chats).toHaveLength(1)

    world.advance(60_000)
    world.remind('r2', world.store.chatBySession(world.chats[0] ?? '')?.id)
    world.losing(lost, verdict)
    const interrupted = first.scheduler.tick()
    await expect.poll(() => world.sends.length).toBe(1)
    if (lost === 'reply') {
      await interrupted
    }

    world.advance(AFTER_LEASE_MS)
    const restarted = world.boot()
    for (let pass = 0; pass < 3; pass += 1) {
      await restarted.scheduler.tick()
      world.advance(30 * 60_000)
    }

    expect(world.sends).toHaveLength(1)
    expect(world.chats).toHaveLength(1)
    // The first reminder's delivery is accepted; the second ends in `state`.
    expect(restarted.runtime.deliveries.list(BOT, [state])).toHaveLength(
      state === 'accepted' ? 2 : 1
    )
    expect(world.store.usage(BOT).wakes).toBe(state === 'accepted' ? 2 : 1)
    recordObservation({
      request: 'bot wake into an existing chat',
      owner: 'bot folder workspace',
      exit: 'after the chat takes the message, before it answers',
      lost,
      outcome:
        state === 'accepted'
          ? 'the journal receipt is adopted'
          : 'held as unknown until you decide',
      counters: { promptsDelivered: world.sends.length }
    })
  }
)
