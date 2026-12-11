// Gathers each tui-idle evaluation's evidence from runtime state; tui-idle-evidence.ts ranks it.
import type { AgentStatus } from '../../shared/agent-detection'
import type { RuntimeTerminalWaitBlockedReason } from '../../shared/runtime-types'
import type { TuiAgent } from '../../shared/tui-agent'
import type { TerminalCursorContext } from '../../shared/terminal-composer-draft'
import type { RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'
import {
  detectTerminalWaitBlockedReason,
  isKnownReadyPromptBody,
  isQuietReadyScreenBody
} from './terminal-wait-detection'
import { readScreenInputVeto, type RuledScreen } from './screen-input-veto'
import {
  evaluateAgentStateRules,
  readsTrustedScreen,
  type AgentStateVerdict
} from './agent-state-rules/agent-state-rules-engine'
import type { TuiIdleHookTurn } from './tui-idle-hook-lane'
import type {
  FirstPartyAgentStatus,
  TuiIdleEvaluationInput,
  TuiIdleEvidenceRecord
} from './tui-idle-evidence'

/** The runtime state every tui-idle site reads its evidence from. */
export type TuiIdleEvidenceSource = {
  quiescenceMs: number
  getAdoptedPtyIdleStatus(pty: RuntimePtyWorktreeRecord): AgentStatus | null
  getPaneAgent(ptyId: string | null | undefined): TuiAgent | null
  getFirstPartyAgentStatus(ptyId: string | null | undefined): FirstPartyAgentStatus
  /** The hook server's fresh row for the pane's main agent; absent on a host with no store. */
  getHookTurn?(ptyId: string, agent: TuiAgent): TuiIdleHookTurn | null
  readScreenLines(ptyId: string | null | undefined): readonly string[] | null
  /** The rows around the cursor of a screen model caught up on every PTY chunk; null when unknown. */
  readCursorLineContext?(ptyId: string, rowsAroundCursor: number): TerminalCursorContext | null
  /** The painted grid on the PTY's own size, which only agents whose rules read the trusted
   *  screen, and screen vetoes, use. Absent, they have no trustworthy screen. */
  readRuledScreen?(ptyId: string | null | undefined): RuledScreen | null
  /** A settled screen that proves the tail's blocked dialog was erased in place. */
  readScreenClearingBlockedTail?(ptyId: string): string | null
  /** The PTY's quiet clock: its last output, else when main began receiving its silent stream. */
  getOutputClockAt?(ptyId: string | null | undefined): number | null
}

/** One clock per terminal, read by ptyId. */
export function outputClockOf(
  source: Pick<TuiIdleEvidenceSource, 'getOutputClockAt'>,
  record: { ptyId: string | null; lastOutputAt: number | null }
): number | null {
  return source.getOutputClockAt?.(record.ptyId) ?? record.lastOutputAt
}

function evidenceRecord(
  source: TuiIdleEvidenceSource,
  record: TuiIdleEvidenceRecord & { ptyId: string | null },
  titleIsCurrent: boolean
): TuiIdleEvidenceRecord {
  return {
    lastAgentStatus: titleIsCurrent ? record.lastAgentStatus : null,
    lastOscTitle: titleIsCurrent ? record.lastOscTitle : null,
    lastOutputAt: outputClockOf(source, record)
  }
}

// Why per agent: every other agent keeps the live screen its rules were recorded against.
// Why read once: several lanes consult the rules, and one evaluation sees one screen.
function screenReader(
  source: TuiIdleEvidenceSource,
  agent: TuiAgent | null,
  ptyId: string | null | undefined
): () => readonly string[] | null {
  let lines: readonly string[] | null | undefined
  const read = readsTrustedScreen(agent)
    ? () => source.readRuledScreen?.(ptyId)?.lines ?? null
    : () => source.readScreenLines(ptyId)
  return () => (lines === undefined ? (lines = read()) : lines)
}

function readAgentRuleVerdict(
  agent: TuiAgent | null,
  record: TuiIdleEvidenceRecord,
  readScreenLines: () => readonly string[] | null,
  waitText: () => string
): AgentStateVerdict | null {
  return evaluateAgentStateRules(agent, {
    readScreenLines,
    readText: () => waitText().toLowerCase(),
    readTitleStatus: () => record.lastAgentStatus,
    hasOutputClock: record.lastOutputAt !== null
  })
}

function hookTurnReader(
  source: TuiIdleEvidenceSource,
  agent: TuiAgent | null,
  ptyId: string | null | undefined
): (() => TuiIdleHookTurn | null) | undefined {
  return source.getHookTurn && agent && ptyId
    ? () => source.getHookTurn?.(ptyId, agent) ?? null
    : undefined
}

function screenInputVetoReader(
  source: TuiIdleEvidenceSource,
  agent: TuiAgent | null,
  ptyId: string | null | undefined
): () => boolean | null {
  // Why memoized: the OMP lane and the veto over the verdict both ask within one evaluation.
  let read = false
  let veto: boolean | null = null
  return () => {
    if (!read) {
      veto = readScreenInputVeto(agent, () => source.readRuledScreen?.(ptyId) ?? null)
      read = true
    }
    return veto
  }
}

function lazyWaitText(readWaitText: () => string): () => string {
  let waitText: string | null = null
  return () => (waitText ??= readWaitText())
}

/**
 * The wait text and tail-blocked read for one terminal. The settled screen may clear a tail block a
 * dialog left behind (#24187); a clear tail never pays the screen read.
 */
function tailBlockEvidence(
  source: TuiIdleEvidenceSource,
  ptyId: string | null | undefined,
  readWaitText: () => string
): {
  waitText: () => string
  readTailBlockedReason: () => RuntimeTerminalWaitBlockedReason | null
} {
  const tailText = lazyWaitText(readWaitText)
  let clearingScreenText: string | null = null
  return {
    waitText: () => clearingScreenText ?? tailText(),
    readTailBlockedReason: () => {
      const reason = detectTerminalWaitBlockedReason(tailText())
      if (reason === null || !ptyId) {
        return reason
      }
      clearingScreenText = source.readScreenClearingBlockedTail?.(ptyId) ?? null
      return clearingScreenText === null ? reason : null
    }
  }
}

export function ptyTuiIdleEvidence(
  source: TuiIdleEvidenceSource,
  pty: RuntimePtyWorktreeRecord,
  readWaitText: () => string
): TuiIdleEvaluationInput {
  const { waitText, readTailBlockedReason } = tailBlockEvidence(source, pty.ptyId, readWaitText)
  const agent = source.getPaneAgent(pty.ptyId)
  const readScreen = screenReader(source, agent, pty.ptyId)
  const boundaryAt = pty.commandPaint?.latestBoundaryAt ?? null
  const titleAt = pty.lastOscTitleEpochMs ?? null
  const titleIsCurrent = boundaryAt === null || (titleAt !== null && titleAt > boundaryAt)
  const record = evidenceRecord(source, pty, titleIsCurrent)
  const firstParty = source.getFirstPartyAgentStatus(pty.ptyId)
  return {
    record,
    awaitingCurrentPaint: pty.commandPaint?.hasPainted() === false,
    readTailBlockedReason,
    readPositiveBodyEvidence: () =>
      (titleIsCurrent &&
        agent !== 'qoder' &&
        agent !== 'qoder-cn' &&
        agent !== 'hermes' &&
        source.getAdoptedPtyIdleStatus(pty) === 'idle') ||
      isKnownReadyPromptBody(
        waitText(),
        agent,
        readScreen,
        record.lastOutputAt !== null,
        (rowsAroundCursor) => source.readCursorLineContext?.(pty.ptyId, rowsAroundCursor) ?? null
      ),
    readQuietReadyBodyEvidence: () => isQuietReadyScreenBody(waitText(), agent, readScreen),
    readAgentRuleVerdict: () => readAgentRuleVerdict(agent, record, readScreen, waitText),
    readScreenInputVeto: screenInputVetoReader(source, agent, pty.ptyId),
    titleObservedAtEpochMs: titleIsCurrent ? titleAt : null,
    agent,
    firstPartyStatus:
      boundaryAt === null || (firstParty && firstParty.updatedAt > boundaryAt) ? firstParty : null,
    readHookTurn: hookTurnReader(source, agent, pty.ptyId),
    quiescenceMs: source.quiescenceMs
  }
}
