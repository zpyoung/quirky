// A chat with a check plan whose journal tells an observer of every commit, as the host does.

import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody,
  type AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../../shared/agent-session-turn-record'
import { VERIFICATION_CHECKS_PRESENTATION } from '../../../shared/verification-checklist'
import type { ReadChatTurnTrace } from '../../trace-observation/chat-turn-trace'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { openProviderTimelineRig } from '../agent-session-timeline/provider-timeline-assembler-test-support'
import { CHAT, LOGGER, openCheckPlanChat } from './check-plan-chat-test-support'
import { CheckCorrections } from './check-corrections'
import { CiResume } from './ci-resume'
import { CheckPlanObserver } from './check-plan-observer'
import { CompletionClaims } from './completion-claims'

type StatusBody = Extract<AgentJournalItemBody, { kind: 'status' }>

/** The journal's own ID of a row that a test names. */
export const itemIdOf = (name: string): string => agentJournalItemKey(named(name))

const named = (name: string): AgentJournalItemIdentity => ({
  provider: 'quirky',
  clientMessageId: name
})

export async function openObservedChat(
  kind: 'git' | 'folder' = 'folder',
  /** Set to also follow what the agent claims, with what Observe answers of a turn. */
  claimsWith?: { trace?: ReadChatTurnTrace },
  /** Set to also resume the chat from a late CI failure; turnedOn is the module's switch. */
  resumeWith?: { turnedOn?: boolean; crashUntilRestart?: boolean; held?: boolean; host?: string }
) {
  const chat = openCheckPlanChat(kind)
  const rig = await openProviderTimelineRig()
  let journal: AgentSessionJournal = rig.journal
  let observer: CheckPlanObserver
  let corrections: CheckCorrections
  let hostGone = false
  /** Every correction message the host succeeded in sending into the chat. */
  const sent: { sessionId: string; text: string; clientOperationId: string }[] = []
  /** Every send attempted, including ones the armed crash below refused. */
  const attempts: { sessionId: string; text: string; clientOperationId: string }[] = []
  let crashArmed = resumeWith?.crashUntilRestart === true
  let heldNow = resumeWith?.held === true
  let replacedRequest: string | null = null
  const watch = () => {
    corrections = new CheckCorrections({
      records: chat.records,
      judge: (sessionId) => chat.service.judge(sessionId),
      directory: async () => chat.directory,
      journal: () => journal,
      replacedRequest: () => replacedRequest,
      now: () => 2
    })
    const ciResume = resumeWith
      ? new CiResume({
          records: chat.records,
          service: chat.service,
          corrections,
          journal: () => journal,
          sendTurn: async ({ sessionId, text, clientOperationId }) => {
            attempts.push({ sessionId, text, clientOperationId })
            if (crashArmed) {
              throw new Error('the host went away mid-send')
            }
            sent.push({ sessionId, text, clientOperationId })
            return 'sent'
          },
          correctionTurnedOn: () => resumeWith.turnedOn !== false,
          directory: async () => chat.directory,
          member: () => ({ key: 'workspace:one', host: resumeWith?.host ?? 'local' }),
          held: async () => heldNow,
          now: () => chat.world.now,
          recheck: (sessionId) => observer.recheck(sessionId),
          logger: LOGGER
        })
      : null
    const claims =
      claimsWith &&
      new CompletionClaims({
        records: chat.records,
        journal: () => journal,
        recheck: (sessionId) => observer.recheck(sessionId),
        traceRetryMs: 0,
        ...claimsWith
      })
    observer = new CheckPlanObserver({
      service: chat.service,
      withOutcome: (sessionId, checklist, moment) => {
        const shown = corrections.withOutcome(sessionId, checklist, moment.turnItemId)
        return claims?.follow(sessionId, checklist, shown, moment) ?? shown
      },
      replaced: claims && ((sessionId, checklist) => claims.replaced(sessionId, checklist)),
      fence: () => 1,
      logger: LOGGER,
      afterCiRead: ciResume
        ? (sessionId, review) => (review ? ciResume.observe(sessionId, review) : undefined)
        : undefined,
      ciPollMs: 20
    })
    const told = journal
    told.observeCommits(() => {
      if (!hostGone) {
        observer.observe(CHAT, told)
      }
    })
    observer.observe(CHAT, told)
    return observer.idle()
  }
  await watch()
  const append = async (
    name: string,
    body: AgentJournalItemBody,
    turnId?: string,
    agentId?: string
  ): Promise<void> => {
    await journal.appendItem(named(name), body, {
      fence: 1,
      turnScope: turnId
        ? { kind: 'turn', turnItemId: itemIdOf(turnId) }
        : AGENT_JOURNAL_THREAD_SCOPE,
      ...(agentId ? { agentId } : {})
    })
  }
  const turn = async (turnId: string, state: 'running' | 'completed' | 'interrupted') => {
    await append(
      turnId,
      agentJournalTurnBody({
        turnId,
        state,
        userItemId: itemIdOf(`user:${turnId}`),
        startedAt: 1,
        ...(state === 'running' ? {} : { completedAt: 2, outcome: 'success' })
      })
    )
    await observer.idle()
  }
  const run = async (
    name: string,
    turnId: string,
    agentId?: string,
    state: 'completed' | 'failed' = 'completed'
  ) => {
    const call = {
      kind: 'tool-call',
      name: 'bash',
      input: { command: 'pnpm unit src/retry.ts' }
    } as const
    await append(name, { ...call, state: 'running' }, turnId, agentId)
    // The checklist waits for the run's starting files to be read.
    await chat.checklist()
    await append(name, { ...call, state }, turnId, agentId)
    await observer.idle()
  }
  const rows = (): StatusBody[] =>
    journal
      .snapshot()
      .items.flatMap(({ body }) =>
        body.kind === 'status' && body.presentation === VERIFICATION_CHECKS_PRESENTATION
          ? [body]
          : []
      )
  const statusOf = (id: string) =>
    rows()
      .findLast(({ checklist }) => !checklist?.superseded)
      ?.checklist?.items.find((item) => item.id === id)
  return {
    chat,
    append,
    sent,
    attempts,
    setHeld: (held: boolean) => {
      heldNow = held
    },
    /** Another chat goes on with the request that `name`'s message began. */
    replace: (name: string) => {
      replacedRequest = itemIdOf(name)
    },
    recheck: () => observer.recheck(CHAT),
    idle: () => observer.idle(),
    turnEnded: () => observer.turnEnded(CHAT, 60_000),
    turn,
    run,
    rows,
    /** The run's one correction, which reached the model. */
    correct: async (turnId: string) => {
      const { operationId } = await corrections.decide(CHAT, {
        source: 'run-end',
        turnId,
        calls: [],
        stop: new AbortController().signal,
        messageTakenAt: null,
        messageWaiting: () => false
      })
      if (operationId === null || !corrections.settle(CHAT, operationId, 'started')) {
        throw new Error('no correction started')
      }
      observer.recheck(CHAT)
      await observer.idle()
      return operationId
    },
    unit: () => statusOf('check:unit'),
    ui: () => statusOf('check:ui'),
    /** What the journal is told from here on, no host sees. */
    hostGone: () => {
      hostGone = true
    },
    /** The same host is told of everything since in one go. */
    hostBack: () => {
      hostGone = false
      observer.observe(CHAT, journal)
    },
    restart: async () => {
      crashArmed = false
      hostGone = false
      journal = await rig.reopenJournal()
      chat.restart()
      await watch()
    }
  }
}
