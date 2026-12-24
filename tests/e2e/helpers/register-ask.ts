import { randomUUID } from 'node:crypto'
import type { Page } from '@stablyai/playwright-test'
type RuntimeRpcReply<T> = { ok: true; result: T } | { ok: false; error?: { message?: string } }
type RegisterAskOutcome = { askId: string } | { error: string; retryable: boolean }

/** Registers a real ask on the pane over the same RPC the CLI uses. The contextBridge API is
 * deep-frozen, so nothing here can be intercepted from the page; the card, the answer, and the
 * draft all have to travel the production path and be observed where the registry reports them.
 * Attribution needs main to have bound the pane to its live PTY, which can trail the renderer's
 * own layout on a slow host, so an `unavailable` answer is retried until the deadline. */
export async function registerAsk(
  page: Page,
  args: {
    paneKey: string
    worktreeId: string
    questionId: string
    question: string
    questionType?: 'text' | 'confirm'
    requestId?: string
    followUps?: string[]
  }
): Promise<string> {
  const requestId = args.requestId ?? `e2e-ask-${randomUUID()}`
  const deadline = Date.now() + 15_000
  let outcome: RegisterAskOutcome
  do {
    outcome = await page.evaluate(
      async ({
        paneKey,
        worktreeId,
        questionId,
        question,
        questionType,
        followUps,
        requestId
      }): Promise<RegisterAskOutcome> => {
        const call = (method: string, params: unknown) =>
          window.api.runtime.call({ method, params })
        const active = (await call('terminal.resolveActive', {})) as RuntimeRpcReply<{
          handle: string | null
        }>
        const terminalHandle = active.ok ? (active.result.handle ?? undefined) : undefined
        const response = (await call('ask.register', {
          spec: {
            questions: [
              { id: questionId, type: questionType ?? 'text', question },
              ...(followUps ?? []).map((followUp, index) => ({
                id: `${questionId}-${index}`,
                type: 'text',
                question: followUp
              }))
            ]
          },
          requestId,
          paneKey,
          ...(terminalHandle ? { terminalHandle } : {}),
          worktreeId,
          cwd: '/'
        })) as RuntimeRpcReply<{ askId?: string; status?: string; reason?: string }>
        if (!response.ok) {
          return {
            error: `ask.register failed: ${response.error?.message ?? 'unknown error'}`,
            retryable: false
          }
        }
        if (response.result.askId) {
          return { askId: response.result.askId }
        }
        const terminals = await call('terminal.list', {})
        return {
          error:
            `ask.register registered nothing: ${JSON.stringify(response.result)}; ` +
            `paneKey=${paneKey}; resolveActive=${JSON.stringify(active)}; ` +
            `terminal.list=${JSON.stringify(terminals).slice(0, 2000)}`,
          retryable: true
        }
      },
      { ...args, requestId }
    )
    if ('askId' in outcome) {
      return outcome.askId
    }
    if (!outcome.retryable) {
      break
    }
    await page.waitForTimeout(250)
  } while (Date.now() < deadline)
  throw new Error(outcome.error)
}
