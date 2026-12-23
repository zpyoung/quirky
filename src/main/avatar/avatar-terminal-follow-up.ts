import type { AgentStatusIpcPayload } from '../../shared/agent-status-ipc-payload'
import type { AgentPaneChange } from '../agent-hooks/agent-transition-detector'
import {
  TerminalAgentTurnNews,
  type TerminalAgentTurnNewsItem
} from '../runtime/terminal-agent-turn-news'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport,
  type AvatarChatReportWait
} from './avatar-chat-follow-up'
import { offerToAvatar } from './avatar-offer'
import { finishedTurnOfferInput } from './avatar-offer-inputs'

export type AvatarTerminalFollowUpDeps = {
  readHookRow(paneKey: string): AgentStatusIpcPayload | null
  getHandle(paneKey: string): string | null
  getProcessIncarnation(handle: string): string | null
  personInputAt(handle: string): number | null
  setTimer(run: () => void, delayMs: number): { cancel(): void }
}

type AwaitedTerminalTurn = {
  handle: string
  wait: AvatarChatReportWait
  processIncarnation: string
  startedAt: number
  finished: boolean
  resumedWithoutStart: boolean
}

type AwaitedTerminalReport = { news: TerminalAgentTurnNewsItem; turn: AwaitedTerminalTurn }

/** Relays the observed end of an avatar-requested terminal turn through the chat report channel. */
export class AvatarTerminalFollowUp {
  private readonly news: TerminalAgentTurnNews<AwaitedTerminalReport | null>
  private readonly turns = new Map<string, AwaitedTerminalTurn>()
  private readonly waitsByPane = new Map<string, AvatarChatReportWait>()
  private readonly explicitOnly = new WeakSet<AvatarChatReportWait>()
  private readonly processes = new WeakMap<
    AvatarChatReportWait,
    { handle: string; incarnation: string }
  >()

  constructor(private readonly deps: AvatarTerminalFollowUpDeps) {
    this.news = new TerminalAgentTurnNews({
      readHookRow: deps.readHookRow,
      setTimer: deps.setTimer,
      allClearOnly: true,
      prepare: (news) => {
        const turn = this.turns.get(news.paneKey)
        if (
          turn === undefined ||
          this.explicitOnly.has(turn.wait) ||
          !this.finishedRow(news.row, turn)
        ) {
          const wait = turn?.wait ?? this.waitFor(news.paneKey, this.deps.getHandle(news.paneKey))
          if (wait !== null) {
            this.dropped(
              news.paneKey,
              wait,
              turn === undefined ? 'no fresh opening' : 'turn changed; awaiting explicit report'
            )
          }
          return null
        }
        turn.finished = true
        return { news, turn }
      },
      deliver: (report) => {
        if (report !== null) {
          this.report(report)
        }
      }
    })
  }

  /** Follows live terminal turns only; restored and structured rows cannot produce a report. */
  observe(change: AgentPaneChange): void {
    const handle = this.deps.getHandle(change.paneKey)
    const wait = this.waitFor(change.paneKey, handle)
    if (wait !== null) {
      const previous = this.waitsByPane.get(change.paneKey)
      if (previous !== undefined && previous !== wait) {
        this.cancel(change.paneKey, previous, 'newer request')
      }
      this.waitsByPane.set(change.paneKey, wait)
      const incarnation = handle === null ? null : this.deps.getProcessIncarnation(handle)
      const expectedProcess = this.processes.get(wait)
      if (
        expectedProcess !== undefined &&
        handle !== null &&
        (expectedProcess.handle !== handle || expectedProcess.incarnation !== incarnation)
      ) {
        this.cancel(change.paneKey, wait, 'process changed')
        this.news.observe(change)
        return
      }
      if (handle !== null && incarnation !== null && expectedProcess === undefined) {
        this.processes.set(wait, { handle, incarnation })
      }
    }
    if (wait !== null && change.kind !== 'seeded') {
      const row = this.deps.readHookRow(change.paneKey)
      if (
        (change.kind === 'moved' && change.to === 'rest') ||
        (handle !== null && (this.deps.personInputAt(handle) ?? -1) > wait.requestedAt)
      ) {
        this.cancel(
          change.paneKey,
          wait,
          change.kind === 'moved' && change.to === 'rest' ? 'pane rested' : 'person takeover'
        )
      } else if (handle !== null && this.isLiveTerminal(row) && row.state === 'working') {
        this.observeWorking(change.paneKey, handle, wait, row.turnStartedAt)
      }
    }
    this.news.observe(change)
  }

  /** Accepts the addressed agent's one-way result even when its opening or Stop hook was lost. */
  receiveReport(input: {
    paneKey: string
    handle: string
    workspaceId: string
    messageId: string
    result: string
  }): boolean {
    const { paneKey, handle, workspaceId, messageId, result } = input
    const wait = this.waitFor(paneKey, handle)
    const turn = this.turns.get(paneKey)
    const processIncarnation = this.deps.getProcessIncarnation(handle)
    const expectedProcess = wait === null ? undefined : this.processes.get(wait)
    const reason =
      wait === null || wait.messageId !== messageId
        ? 'report is not awaited'
        : this.deps.getHandle(paneKey) !== handle
          ? 'handle changed'
          : processIncarnation === null ||
              (expectedProcess !== undefined &&
                (expectedProcess.handle !== handle ||
                  expectedProcess.incarnation !== processIncarnation)) ||
              (turn?.wait === wait && turn.processIncarnation !== processIncarnation)
            ? 'process changed'
            : (this.deps.personInputAt(handle) ?? -1) > wait.requestedAt
              ? 'person takeover'
              : null
    if (reason !== null || wait === null) {
      console.info(
        `[avatar-terminal-follow-up] dropped ${JSON.stringify({ paneKey, messageId, reason })}`
      )
      return false
    }
    this.cancel(paneKey, wait)
    offerToAvatar(
      finishedTurnOfferInput({
        terminalHandle: handle,
        paneKey,
        workspaceId,
        turnId: `${processIncarnation}-${messageId}`,
        lastAssistantMessage: result
      })
    )
    return true
  }

  /** Cancels deferred finishes and their waits when this observer detaches. */
  dispose(): void {
    this.news.dispose()
    for (const [paneKey, wait] of this.waitsByPane) {
      this.cancel(paneKey, wait, 'observer detached')
    }
  }

  private observeWorking(
    paneKey: string,
    handle: string,
    wait: AvatarChatReportWait,
    startedAt: number | undefined
  ): void {
    const processIncarnation = this.deps.getProcessIncarnation(handle)
    const previous = this.turns.get(paneKey)
    if (previous?.wait === wait) {
      if (processIncarnation !== previous.processIncarnation) {
        this.cancel(paneKey, wait, 'process changed')
      } else if (!this.explicitOnly.has(wait)) {
        if (
          startedAt === previous.startedAt ||
          (startedAt === undefined && previous.resumedWithoutStart)
        ) {
          previous.finished = false
        } else if (
          previous.finished &&
          (startedAt === undefined || startedAt >= wait.requestedAt)
        ) {
          // a milestone can resume without a new opening event, which clears the host's turn clock
          this.turns.set(paneKey, {
            ...previous,
            startedAt: startedAt ?? previous.startedAt,
            resumedWithoutStart: startedAt === undefined,
            finished: false
          })
        } else {
          this.dropped(paneKey, wait, 'turn changed while working; awaiting explicit report')
          this.explicitOnly.add(wait)
        }
      }
    } else if (
      processIncarnation !== null &&
      startedAt !== undefined &&
      startedAt >= wait.requestedAt
    ) {
      this.turns.set(paneKey, {
        handle,
        wait,
        processIncarnation,
        startedAt,
        finished: false,
        resumedWithoutStart: false
      })
    }
  }

  private waitFor(paneKey: string, handle: string | null): AvatarChatReportWait | null {
    const terminalWait =
      handle === null ? null : pendingAvatarChatReport(avatarTerminalReportKey(handle))
    const launchWait = pendingAvatarChatReport(avatarTerminalReportKey(paneKey))
    if (terminalWait !== null && launchWait !== null) {
      if (terminalWait.requestedAt >= launchWait.requestedAt) {
        this.dropped(paneKey, launchWait, 'newer terminal request')
        endAvatarChatReportWait(launchWait)
        return terminalWait
      }
      this.dropped(paneKey, terminalWait, 'newer launch request')
      endAvatarChatReportWait(terminalWait)
    }
    const tracked = this.waitsByPane.get(paneKey)
    return (
      launchWait ??
      terminalWait ??
      (tracked !== undefined && pendingAvatarChatReport(tracked.agentKey) === tracked
        ? tracked
        : null)
    )
  }

  private isLiveTerminal(row: AgentStatusIpcPayload | null): row is AgentStatusIpcPayload {
    return row !== null && !row.structuredHost && !row.isReplay && !row.restoredUnconfirmed
  }

  private finishedRow(row: AgentStatusIpcPayload, turn: AwaitedTerminalTurn): boolean {
    return (
      row.state === 'done' &&
      (row.turnStartedAt === turn.startedAt ||
        (row.turnStartedAt === undefined && turn.resumedWithoutStart))
    )
  }

  private dropped(paneKey: string, wait: AvatarChatReportWait, reason: string): void {
    console.info(
      `[avatar-terminal-follow-up] dropped ${JSON.stringify({ paneKey, messageId: wait.messageId, reason })}`
    )
  }

  private cancel(paneKey: string, wait: AvatarChatReportWait, reason?: string): void {
    if (reason !== undefined) {
      this.dropped(paneKey, wait, reason)
    }
    endAvatarChatReportWait(wait)
    if (this.waitsByPane.get(paneKey) === wait) {
      this.waitsByPane.delete(paneKey)
    }
    if (this.turns.get(paneKey)?.wait === wait) {
      this.turns.delete(paneKey)
    }
  }

  private report({ news, turn }: AwaitedTerminalReport): void {
    const current = this.deps.readHookRow(news.paneKey)
    const { handle, wait } = turn
    const reason =
      this.turns.get(news.paneKey) !== turn
        ? 'tracked turn replaced'
        : pendingAvatarChatReport(wait.agentKey) !== wait
          ? 'request no longer pending'
          : this.explicitOnly.has(wait)
            ? 'awaiting explicit report'
            : !this.isLiveTerminal(current)
              ? 'row is not live terminal evidence'
              : !this.finishedRow(current, turn)
                ? 'turn no longer finished'
                : current.stateStartedAt !== news.row.stateStartedAt
                  ? 'finish changed'
                  : this.deps.getHandle(news.paneKey) !== handle
                    ? 'handle changed'
                    : this.deps.getProcessIncarnation(handle) !== turn.processIncarnation
                      ? 'process changed'
                      : (this.deps.personInputAt(handle) ?? -1) > wait.requestedAt
                        ? 'person takeover'
                        : null
    if (reason !== null || current === null) {
      this.dropped(news.paneKey, wait, reason ?? 'row missing')
      return
    }
    this.cancel(news.paneKey, wait)
    offerToAvatar(
      finishedTurnOfferInput({
        terminalHandle: handle,
        paneKey: news.paneKey,
        workspaceId: news.worktreeId,
        turnId: `${turn.processIncarnation}-${wait.messageId}`,
        lastAssistantMessage: current.lastAssistantMessage
      })
    )
  }
}
