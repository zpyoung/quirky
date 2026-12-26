import type { TuiAgent } from '../tui-agent'

/** The CLI a loop's judge runs on: its own agent's when it is one of these, Claude's otherwise. */
export type LoopJudgeBinary = 'claude' | 'codex'

export type LoopJudgeSupport = {
  /** The judge can be given pictures. */
  readsPictures: boolean
  /** The judge runs with its tools off, seeing only the evidence in its prompt. */
  judgesWithoutTools: boolean
  /** The judge's own cost can be bounded and is reported per call. */
  boundsCost: boolean
}

/**
 * What each judge CLI verifiedly supports. A read-only sandbox is not tool-free:
 * Codex can still read files and run shell commands there, so nothing codex-judged
 * may claim to see only the evidence in its prompt. A rubric is therefore judged
 * only by a judge that runs without tools, chosen explicitly when that differs
 * from the loop agent's own judge; an explicitly chosen Codex critic is refused
 * at setup rather than silently substituted.
 */
export const LOOP_JUDGE_SUPPORT: Record<LoopJudgeBinary, LoopJudgeSupport> = {
  claude: { readsPictures: true, judgesWithoutTools: true, boundsCost: true },
  codex: { readsPictures: false, judgesWithoutTools: false, boundsCost: false }
}

export function judgeBinaryForAgent(agent: TuiAgent): LoopJudgeBinary {
  return agent === 'codex' ? 'codex' : 'claude'
}

export function judgeSupportForAgent(agent: TuiAgent): LoopJudgeSupport {
  return LOOP_JUDGE_SUPPORT[judgeBinaryForAgent(agent)]
}

/** An explicitly selected rubric assessor. Its presence is the consent to send rubric evidence to that judge. */
export type LoopRubricAssessorSelection = LoopJudgeBinary

/**
 * The judge a rubric may run on, or null when none may. Without a selection the loop agent's own
 * judge binary decides, so a Claude loop keeps its judge and a Codex loop fails closed; a selection
 * is honoured only when that judge runs without tools.
 */
export function rubricAssessorBinary(
  agent: TuiAgent,
  selection: LoopRubricAssessorSelection | undefined
): LoopJudgeBinary | null {
  const chosen = selection ?? judgeBinaryForAgent(agent)
  return LOOP_JUDGE_SUPPORT[chosen].judgesWithoutTools ? chosen : null
}
