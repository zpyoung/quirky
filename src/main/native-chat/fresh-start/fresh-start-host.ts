// The host's side of starting a stalled chat fresh. Each step is stored before it is taken: the old
// agent is stopped with proof, the new chat is made in one commit, and its first message goes out
// with a handoff read again at that moment.

import { randomUUID } from 'node:crypto'
import {
  FRESH_START_FIRST_MESSAGE,
  type FreshStartPreview,
  type FreshStartRefusal,
  type FreshStartResult
} from '../../../shared/fresh-start'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalPlainStatusItem
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import { CHECK_CORRECTION_CONTRACT } from '../../../shared/harness-bridge/harness-module-contracts'
import type { AgentSessionFreshStartParams } from '../../../shared/rpc-contract/structured-agent-session-fresh-start-params'
import { createStructuredAgentSessionOperationId } from '../../../shared/structured-agent-session-mutation'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import type { StructuredAgentSessionHostSession } from '../agent-session-wire/structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import type { PaidChat } from '../chat-payer'
import { ALL_SPENT } from '../check-plan/check-plan-records'
import type { createHostCheckPlan } from '../check-plan/host-check-plan'
import type { createHostChatContext } from '../chat-context/host-chat-context'
import {
  restChat,
  stopCutsWork,
  type HarnessSwitchHost
} from '../harness-switch/harness-switch-operation'
import type { LeadReplacement } from '../consult/lead-replacement'
import { filesAt, filesFoundAgain, filesNamedIn, type FileNow } from './approved-files'
import { quotedFileName } from '../turn-review/revert/file-change-notes'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import { canStartFresh } from './can-start-fresh'
import { endingLimitsOf } from './ending-limits'
import type { AttachFreshStart } from './fresh-start-delivery'
import { freshStartHandoff, freshStartKept, freshStartPreviewId } from './fresh-start-handoff'
import { freshStartMaterial, type FreshStartMaterial } from './fresh-start-material'
import type { FreshStartApproval, FreshStartRecords, StoredFreshStart } from './fresh-start-records'

/** Who asks, which only the caller's transport knows. */
export type FreshStartCaller = { person: boolean }

/** What only the caller's runtime can do. */
export type FreshStartPorts = {
  newSessionId: (record: AgentSessionRecord) => string
  /** Makes the chat with its first message in one commit, or throws. */
  create: (input: {
    sessionId: string
    record: AgentSessionRecord
    messageId: string
    text: string
    approval: FreshStartApproval
  }) => Promise<void>
}

type HostFreshStartDeps = {
  host: () => HarnessSwitchHost
  /** The agent can't be offered the reply it was cut off from any more. */
  dismissResume: (sessionId: string) => Promise<unknown>
  /** What works for a chat beside its agent; null while this host runs nothing like that. */
  specialists: () => LeadReplacement | null
  records: {
    freshStarts: FreshStartRecords
    checkPlan: ReturnType<typeof createHostCheckPlan>
    chatContext: ReturnType<typeof createHostChatContext>
  }
}

type Gathered = {
  material: FreshStartMaterial
  approval: FreshStartApproval
  previewId: string
  context: Awaited<ReturnType<ReturnType<typeof createHostChatContext>['read']>>
  evidence: Awaited<ReturnType<ReturnType<typeof createHostCheckPlan>['evidenceNow']>>
  directory: string
}

const refused = (reason: FreshStartRefusal): { ok: false; reason: FreshStartRefusal } => ({
  ok: false,
  reason
})

/** The agent and those working for it are stopped again if one of them started something meanwhile. */
const CLEARINGS_MAX = 3

export function createHostFreshStarts({
  host,
  dismissResume,
  specialists,
  records
}: HostFreshStartDeps) {
  const { freshStarts, checkPlan, chatContext } = records
  const deps = () => host().deps
  const recordOf = (sessionId: string) => deps().store.getRecord(sessionId)
  const warn = (message: string, sessionId: string, error: unknown): void =>
    deps().logger.warn(message, { scope: 'fresh-start', sessionId, error })

  /** Whether the module that sends corrections would run in the new chat. */
  const sendsCorrections = (sessionId: string): boolean => {
    const { adapter } = deps()
    const provider = recordOf(sessionId)?.provider
    const standing = adapter.contextStanding?.(sessionId, provider, CHECK_CORRECTION_CONTRACT.id)
    return (
      standing?.state === 'on' ||
      standing?.state === 'waiting' ||
      (standing?.state === 'off' && standing.reason === 'not-running')
    )
  }

  /** The start this request already has a chat for. */
  const standing = (start: StoredFreshStart | null): StoredFreshStart | null =>
    start && start.state !== 'gone' && recordOf(start.successorId) ? start : null

  const gather = async (
    record: AgentSessionRecord,
    { journal }: StructuredAgentSessionHostSession
  ): Promise<Gathered | FreshStartRefusal> => {
    const { sessionId } = record
    const material = freshStartMaterial(journal, {
      operationIds: checkPlan.correctionIds(sessionId),
      begun: freshStarts.ofSuccessor(sessionId),
      now: host().now()
    })
    if (!material) {
      return 'nothing-asked'
    }
    const directory = (await hostTurnWorkspace(deps(), sessionId))?.directory
    if (directory === undefined) {
      return 'unavailable'
    }
    const [named, evidence, context, changed] = await Promise.all([
      filesNamedIn(
        material.words.map(({ text }) => text),
        material.attached,
        directory
      ),
      checkPlan.evidenceNow(sessionId),
      chatContext.read(sessionId, { person: true }),
      filesAt(directory, material.changed)
    ])
    const isRepeat = freshStarts.ofRequest(sessionId, material.requestId)?.isRepeat === true
    // The chat it had been given to is gone, and what was used there with it.
    const spent = (isRepeat ? null : checkPlan.spent(sessionId)) ?? ALL_SPENT
    const { delegatedMicros } = material
    const approval: FreshStartApproval = {
      words: material.words,
      olderMessages: material.olderMessages,
      ...named,
      changed: [...changed].map(([path, now]) => ({
        path,
        digest: 'digest' in now ? now.digest : null
      })),
      facts: material.facts,
      specialists: material.specialists,
      claimed: [...new Set([...material.claimed, ...evidence.claimed])],
      passed: evidence.items.flatMap(({ id, status }) => (status === 'passed' ? [id] : [])),
      failures: evidence.failures,
      input: evidence.input,
      spent: {
        ...spent,
        costMicros:
          spent.costMicros === null || delegatedMicros === null
            ? null
            : spent.costMicros + delegatedMicros
      },
      attempts: [...material.attempts, sessionId]
    }
    const previewId = freshStartPreviewId(
      material.requestId,
      approval,
      context,
      record.permissionMode
    )
    return { material, approval, previewId, context, evidence, directory }
  }

  const openedChat = async (
    sessionId: string
  ): Promise<
    { record: AgentSessionRecord; session: StructuredAgentSessionHostSession } | FreshStartRefusal
  > => {
    const session = await host().open(sessionId)
    const record = recordOf(sessionId)
    if (!session || !record || !freshStarts.canWrite()) {
      return 'unavailable'
    }
    return canStartFresh(deps(), record) ? { record, session } : 'unsupported'
  }

  /** Says in the old chat where its request went. One that can't be written is said next time. */
  const tell = async (parentId: string, journal: AgentSessionJournal): Promise<void> => {
    for (const start of freshStarts.preparing(parentId)) {
      if (recordOf(start.successorId)) {
        freshStarts.markStarted(start.successorId)
      }
    }
    for (const { successorId } of freshStarts.untold(parentId)) {
      const body: AgentJournalPlainStatusItem = {
        kind: 'status',
        text: 'This request goes on in a new chat, started fresh. Nothing here was changed.',
        startedFreshAs: successorId
      }
      await journal.appendItem(
        { provider: 'quirky', clientMessageId: `fresh-start:${successorId}` },
        body,
        {
          fence: structuredAgentSessionConversationFence(deps().store, parentId),
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )
      freshStarts.markTold(successorId)
    }
  }

  /** Drops a start of an earlier request that never made its chat. */
  const dropAbandoned = (parentId: string, requestId: string): void => {
    for (const start of freshStarts.preparing(parentId)) {
      if (start.requestId !== requestId && !recordOf(start.successorId)) {
        chatContext.forget(start.successorId)
        checkPlan.forget(start.successorId)
        freshStarts.drop(start.successorId)
      }
    }
  }

  const answer = (
    start: Pick<StoredFreshStart, 'successorId'>,
    existing: boolean
  ): FreshStartResult => ({
    ok: true,
    sessionId: start.successorId,
    agent: recordOf(start.successorId)?.provider ?? '',
    ...(existing ? { existing } : {})
  })

  const run = async (
    { envelope, previewId, note }: AgentSessionFreshStartParams,
    ports: FreshStartPorts
  ): Promise<FreshStartResult | 'specialists-left'> => {
    const { sessionId, clientOperationId: operationId } = envelope
    const opened = await openedChat(sessionId)
    if (typeof opened === 'string') {
      return refused(opened)
    }
    const { record, session } = opened
    const before = await gather(record, session)
    if (typeof before === 'string') {
      return refused(before)
    }
    const { requestId } = before.material
    const known = freshStarts.ofRequest(sessionId, requestId)
    const existing = standing(freshStarts.ofOperation(sessionId, operationId)) ?? standing(known)
    if (existing) {
      await tell(sessionId, session.journal)
      return answer(existing, true)
    }
    if (before.previewId !== previewId) {
      return refused('changed')
    }
    dropAbandoned(sessionId, requestId)
    // The same ids again finish what an earlier press began, so a crash never leaves two chats.
    const unfinished = known?.state === 'preparing' ? known : null
    const start = {
      parentId: sessionId,
      requestId,
      operationId,
      successorId: unfinished?.successorId ?? ports.newSessionId(record),
      messageId:
        unfinished?.messageId ?? createStructuredAgentSessionOperationId(randomUUID, host().now()),
      approval: before.approval
    }
    freshStarts.begin(start)
    // A host that ended under the agent left a lease nobody released: only this can prove its end.
    if (
      (await host().reconcileLeases(sessionId)) ||
      (await restChat(host(), session, sessionId, stopCutsWork(host(), sessionId)))
    ) {
      return refused('agent-running')
    }
    if (specialists()?.isClear(sessionId) === false) {
      return 'specialists-left'
    }
    await dismissResume(sessionId).catch((error: unknown) =>
      warn('withdrawing the restart offer of a replaced chat failed', sessionId, error)
    )
    // The agent may have changed a file, or the person said something, until it had stopped.
    const rested = await openedChat(sessionId)
    const after = typeof rested === 'string' ? rested : await gather(rested.record, rested.session)
    if (typeof rested === 'string' || typeof after === 'string') {
      return refused(typeof after === 'string' ? after : 'unavailable')
    }
    if (after.previewId !== previewId) {
      return refused('changed')
    }
    const { successorId } = start
    freshStarts.approve(successorId, after.approval)
    chatContext.forget(successorId)
    chatContext.carry(sessionId, successorId)
    checkPlan.carry(sessionId, successorId, after.approval.spent)
    await specialists()?.carryBudget(sessionId, {
      sessionId: successorId,
      messageId: start.messageId
    })
    let paid: PaidChat | null | undefined
    try {
      // before it is made, so a crash can't leave a chat that nobody counts
      paid = await deps().chatPayer?.replacedBy(rested.record, successorId)
      await ports.create({
        sessionId: successorId,
        record: rested.record,
        messageId: start.messageId,
        // Quirky's words stand first, so a note can't be taken for a command.
        text: note?.startsWith('/')
          ? `${FRESH_START_FIRST_MESSAGE}\n${note}`
          : (note ?? FRESH_START_FIRST_MESSAGE),
        approval: after.approval
      })
    } catch (error) {
      warn('making the new chat of a fresh start failed', sessionId, error)
      if (!recordOf(successorId)) {
        paid?.notStarted()
        chatContext.forget(successorId)
        checkPlan.forget(successorId)
        return refused('create-failed')
      }
    }
    paid?.started()
    freshStarts.markStarted(successorId)
    await tell(sessionId, rested.session.journal).catch((error: unknown) =>
      warn('showing a fresh start in the old chat failed', sessionId, error)
    )
    return answer(start, false)
  }

  const start = async (
    params: AgentSessionFreshStartParams,
    ports: FreshStartPorts
  ): Promise<FreshStartResult> => {
    const { sessionId } = params.envelope
    for (let clearings = 0; clearings <= CLEARINGS_MAX; clearings += 1) {
      const result = await host().serialize(sessionId, () => run(params, ports))
      if (result !== 'specialists-left') {
        return result
      }
      // Outside the chat's lane, which a debate that is being stopped may still wait for.
      if (!(await specialists()?.clear(sessionId))) {
        break
      }
    }
    return refused('agent-running')
  }

  /** Says in the new chat what the person has to know before the handoff can go out. */
  const say = async (sessionId: string, id: string, text: string): Promise<void> => {
    await host()
      .sessions.get(sessionId)
      ?.journal.appendItem(
        { provider: 'quirky', clientMessageId: `fresh-start:${id}` },
        { kind: 'status', text },
        {
          fence: structuredAgentSessionConversationFence(deps().store, sessionId),
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )
  }

  /** The files that weren't there are looked for again: one that is back is one the person named,
   *  and the agent may not hear that it is missing. */
  const withFilesFoundAgain = async (
    start: StoredFreshStart,
    directory: string
  ): Promise<StoredFreshStart> => {
    const { files, missing } = await filesFoundAgain(start.approval.missing, directory)
    if (files.length === 0) {
      return start
    }
    const known = new Set(start.approval.files.map(({ path }) => path))
    const approval = {
      ...start.approval,
      files: [...start.approval.files, ...files.filter(({ path }) => !known.has(path))],
      missing
    }
    freshStarts.approve(start.successorId, approval)
    return { ...start, approval }
  }

  /** The files the person named are not what they approved: takes them as they are now for when the
   *  person sends again, and says so. */
  const holdForFiles = async (
    { successorId, approval }: StoredFreshStart,
    filesNow: ReadonlyMap<string, FileNow>
  ): Promise<boolean> => {
    const files = approval.files.map(({ path, digest }) => {
      const now = filesNow.get(path)
      return { path, digest, now: now && 'digest' in now ? now.digest : null }
    })
    const changed = files.filter(({ digest, now }) => now !== null && now !== digest)
    const missing = files.filter(({ now }) => now === null)
    if (changed.length === 0 && missing.length === 0) {
      return false
    }
    const named = (of: typeof files) => of.map(({ path }) => quotedFileName(path)).join(', ')
    await say(
      successorId,
      `held:${randomUUID()}`,
      [
        'Quirky didn’t send your message, because files you named are not as they were when you started this chat.',
        ...(changed.length > 0 ? [`Changed: ${named(changed)}.`] : []),
        ...(missing.length > 0 ? [`Missing or unreadable: ${named(missing)}.`] : []),
        'Send it again to go on with the files as they are now.'
      ].join(' ')
    )
    freshStarts.approve(successorId, {
      ...approval,
      files: files.flatMap(({ path, now }) => (now === null ? [] : [{ path, digest: now }])),
      missing: [...approval.missing, ...missing.map(({ path }) => path)]
    })
    return true
  }

  const attach: AttachFreshStart = async (sessionId) => {
    const owed = freshStarts.ofSuccessor(sessionId)
    if (!owed || owed.state === 'gone') {
      return null
    }
    // A crash can land after markSent persisted but before any provider turn
    // exists; only a successor turn proves the handoff landed, else it is owed again.
    if (owed.state === 'sent') {
      const journal = host().sessions.get(sessionId)?.journal
      if (!journal || journal.newestTurn()) {
        return null
      }
      freshStarts.oweAgain(sessionId)
    }
    if (owed.state === 'preparing') {
      freshStarts.markStarted(sessionId)
    }
    const directory = (await hostTurnWorkspace(deps(), sessionId))?.directory
    if (directory === undefined) {
      return 'held'
    }
    const start = await withFilesFoundAgain(owed, directory)
    const { approval } = start
    const [context, evidence, filesNow] = await Promise.all([
      chatContext.read(sessionId, { person: true }),
      checkPlan.evidenceNow(sessionId),
      filesAt(
        directory,
        [...approval.files, ...approval.changed].map(({ path }) => path)
      )
    ])
    if (await holdForFiles(start, filesNow)) {
      return 'held'
    }
    const handoff = freshStartHandoff({
      start,
      context,
      evidence,
      filesNow,
      directory,
      permissionMode: recordOf(sessionId)?.permissionMode
    })
    if (handoff.status === 'paused') {
      warn('the handoff of a fresh start can’t go out', sessionId, handoff)
      return 'held'
    }
    const { manifest, text } = handoff
    return {
      text,
      markSent: async () => {
        freshStarts.markSent(sessionId, manifest)
        const leftOut = manifest.audit.withheld.length
        if (leftOut > 0) {
          await say(
            sessionId,
            `left-out:${manifest.id}`,
            `Quirky left out ${leftOut === 1 ? 'one result or file' : `${leftOut} results or files`} of the earlier chat that no longer ${leftOut === 1 ? 'fits' : 'fit'} the workspace.`
          ).catch((error: unknown) =>
            warn('saying what a handoff left out failed', sessionId, error)
          )
        }
        return async () => freshStarts.oweAgain(sessionId)
      }
    }
  }

  return {
    attach,

    async preview(sessionId: string, { person }: FreshStartCaller): Promise<FreshStartPreview> {
      if (!person) {
        return refused('person-only')
      }
      return host().serialize(sessionId, async () => {
        const opened = await openedChat(sessionId)
        if (typeof opened === 'string') {
          return refused(opened)
        }
        const gathered = await gather(opened.record, opened.session)
        if (typeof gathered === 'string') {
          return refused(gathered)
        }
        const { material, approval, previewId, context, evidence, directory } = gathered
        const started = standing(freshStarts.ofRequest(sessionId, material.requestId))
        const endingLimits = endingLimitsOf(opened.record)
        const suggested = context.entries.filter(({ reason }) => reason === 'suggested').length
        return {
          ok: true,
          previewId,
          ...(started ? { startedAs: started.successorId } : {}),
          isWorking:
            stopCutsWork(host(), sessionId) || specialists()?.isWorking(sessionId) === true,
          kept: freshStartKept(approval, context, evidence, directory),
          left: [
            ...material.left,
            ...(suggested > 0 ? [{ kind: 'suggested-pins' as const, count: suggested }] : [])
          ],
          ...(endingLimits.length > 0 ? { endingLimits } : {}),
          ...(evidence.items.length > 0 && sendsCorrections(sessionId)
            ? {
                corrections: {
                  remaining: checkPlan.correctionsLeft(approval.spent),
                  ...(approval.spent.costMicros === null ? { costUnknown: true } : {})
                }
              }
            : {})
        }
      })
    },

    async start(
      params: AgentSessionFreshStartParams,
      { person }: FreshStartCaller,
      ports: FreshStartPorts
    ): Promise<FreshStartResult> {
      return person ? start(params, ports) : refused('person-only')
    },

    async onOpened(sessionId: string): Promise<void> {
      const journal = host().sessions.get(sessionId)?.journal
      if (!journal || deps().store.readOnly) {
        return
      }
      await tell(sessionId, journal).catch((error: unknown) =>
        warn('showing a fresh start in the old chat failed', sessionId, error)
      )
    }
  }
}
