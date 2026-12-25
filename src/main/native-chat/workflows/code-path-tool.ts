import { z } from 'zod'
import type { AnalyzerPluginHost } from '../../behavior-review/analyzed-workspace'
import { readCitedAnswer } from '../../flow-queries/cited-answer'

/** A chat workflow that lists this tool asks for a path of the code. Quirky answers, not its plugin. */
export const CODE_PATH_TOOL = 'code-path'

const BYTES = { default: 3000, max: 8000 }

const codePathQuestion = z.strictObject({
  ask: z.enum(['trace_flow', 'change_impact']),
  /** Code Intelligence checks what a path can start from. */
  start: z.record(z.string(), z.unknown()),
  depth: z.int().min(1).max(12).optional(),
  maxBytes: z.int().min(1024).max(BYTES.max).default(BYTES.default)
})

export type CodePathCall = {
  input: unknown
  /** Where the chat runs. The agent can't name a workspace. */
  workspaceId: string
  signal?: AbortSignal
}

/** Reads only. It moves no step of the workflow, so a chat goes on the same without an answer. */
export async function readCodePath(
  { input, workspaceId, signal }: CodePathCall,
  plugins: AnalyzerPluginHost | null
) {
  const { maxBytes, ...question } = codePathQuestion.parse(input)
  const answer = await readCitedAnswer(
    { workspace: { workspaceId }, question, maxBytes, signal },
    plugins,
    { kind: 'local-cli', subject: 'chat-workflow' }
  )
  if (!answer.answered) {
    return { status: 'unavailable' as const, reason: answer.reason, text: answer.text }
  }
  const { text, citations, shown, total, projectKey, question: asked, cursor } = answer
  return {
    status: 'ok' as const,
    text,
    citations,
    shown,
    total,
    projectKey,
    question: asked,
    cursor
  }
}
