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
 * may claim to see only the evidence in its prompt. Rubrics and comparisons are
 * therefore judged by the Claude CLI for every loop agent; an explicitly chosen
 * Codex critic is refused at setup rather than silently substituted.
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

/** The one judge CLI verified to run without tools; rubrics are judged by it for any loop agent. */
export const RUBRIC_JUDGE_BINARY: LoopJudgeBinary = 'claude'

export function rubricJudgeSupport(): LoopJudgeSupport {
  return LOOP_JUDGE_SUPPORT[RUBRIC_JUDGE_BINARY]
}
