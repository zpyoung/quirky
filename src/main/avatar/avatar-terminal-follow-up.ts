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

  constructor(private readonly deps: AvatarTerminalFollowUpDeps) {
    this.news = new TerminalAgentTurnNews({
      readHookRow: deps.readHookRow,
      setTimer: deps.setTimer,
      allClearOnly: true,
      prepare: (news) => {
        const turn = this.turns.get(news.paneKey)
        if (turn === undefined || !this.finishedRow(news.row, turn)) {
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
        this.cancel(change.paneKey, previous)
      }
      this.waitsByPane.set(change.paneKey, wait)
    }
    if (wait !== null && change.kind !== 'seeded') {
      const row = this.deps.readHookRow(change.paneKey)
      if (
        (change.kind === 'moved' && change.to === 'rest') ||
        (handle !== null && (this.deps.personInputAt(handle) ?? -1) > wait.requestedAt)
      ) {
        this.cancel(change.paneKey, wait)
      } else if (handle !== null && this.isLiveTerminal(row) && row.state === 'working') {
        this.observeWorking(change.paneKey, handle, wait, row.turnStartedAt)
      }
    }
    this.news.observe(change)
  }

  /** Cancels deferred finishes and their waits when this observer detaches. */
  dispose(): void {
    this.news.dispose()
    for (const [paneKey, wait] of this.waitsByPane) {
      this.cancel(paneKey, wait)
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
        this.cancel(paneKey, wait)
      } else if (
        startedAt === previous.startedAt ||
        (startedAt === undefined && previous.resumedWithoutStart)
      ) {
        previous.finished = false
      } else if (previous.finished && (startedAt === undefined || startedAt >= wait.requestedAt)) {
        // a milestone can resume without a new opening event, which clears the host's turn clock
        this.turns.set(paneKey, {
          ...previous,
          startedAt: startedAt ?? previous.startedAt,
          resumedWithoutStart: startedAt === undefined,
          finished: false
        })
      } else {
        this.cancel(paneKey, wait)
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
        endAvatarChatReportWait(launchWait)
        return terminalWait
      }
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

  private cancel(paneKey: string, wait: AvatarChatReportWait): void {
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
    if (
      this.turns.get(news.paneKey) !== turn ||
      pendingAvatarChatReport(wait.agentKey) !== wait ||
      !this.isLiveTerminal(current) ||
      !this.finishedRow(current, turn) ||
      current.stateStartedAt !== news.row.stateStartedAt ||
      this.deps.getHandle(news.paneKey) !== handle ||
      this.deps.getProcessIncarnation(handle) !== turn.processIncarnation
    ) {
      return
    }
    this.cancel(news.paneKey, wait)
    if ((this.deps.personInputAt(handle) ?? -1) > wait.requestedAt) {
      return
    }
    offerToAvatar(
      finishedTurnOfferInput({
        terminalHandle: handle,
        paneKey: news.paneKey,
        workspaceId: news.worktreeId,
        turnId: `${turn.processIncarnation}-${turn.startedAt}`,
        lastAssistantMessage: current.lastAssistantMessage
      })
    )
  }
}
