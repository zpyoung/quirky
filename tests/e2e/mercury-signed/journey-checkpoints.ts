// Early, bounded waits for the signed journeys' bot work, so a stall fails at the first step that
// didn't happen and says what was seen there: counts, states and error codes, never a payload.
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect } from '../helpers/quirky-app'
import type { JourneyMessagesProvider } from './journey-messages-provider'
import { toolAnswer } from './journey-tool-result'
import { call } from './signed-migration-steps'

/** How a turn's tool results read: 'ok' or the refusal's code, never the result itself. */
export function resultCodes(toolResults: readonly string[]): string[] {
  return toolResults.map((result) => {
    const answer = toolAnswer(result)
    return answer.ok ? 'ok' : answer.code
  })
}

/** How every turn of one scenario went, as the codes of its tool results. */
export function turnFacts(
  provider: JourneyMessagesProvider,
  scenario: string
): { turns: number; results: string[][] } {
  const turns = provider.forScenario(scenario)
  return { turns: turns.length, results: turns.map((turn) => resultCodes(turn.toolResults)) }
}

/**
 * Waits up to `timeout` for `reached` to say true, failing at once on a provider problem, on any
 * host tool that failed outright, or when `reached` names a reason it never will (an explicit
 * refusal), and names the step and what `facts` saw.
 */
export async function checkpoint(
  provider: JourneyMessagesProvider,
  step: string,
  reached: () => Promise<boolean | string> | boolean | string,
  facts: () => Promise<unknown> | unknown,
  timeout = 180_000
): Promise<void> {
  const last: { outcome: boolean | string } = { outcome: false }
  await provider
    .unlessProblem(
      expect
        .poll(
          async () => {
            last.outcome = toolFailed(provider) ? 'a host tool failed outright' : await reached()
            return last.outcome !== false
          },
          { timeout, intervals: [2_000], message: step }
        )
        .toBe(true)
    )
    .catch(async (error: unknown) => {
      throw new Error(`${step}; last seen ${JSON.stringify(await facts())}`, { cause: error })
    })
  if (typeof last.outcome === 'string') {
    throw new Error(`${step}: ${last.outcome}; last seen ${JSON.stringify(await facts())}`)
  }
}

// no scripted call expects tool_failed: every refusal the journeys provoke carries its own code
function toolFailed(provider: JourneyMessagesProvider): boolean {
  return provider.requests.some((request) =>
    resultCodes(request.toolResults).includes('tool_failed')
  )
}

/** Whether each bot's own Mercury profile may take work you didn't send now, as the host says. */
export async function unattendedReady(page: Page, botIds: string[]): Promise<boolean[]> {
  const listed = z
    .object({
      profiles: z.array(z.looseObject({ botId: z.string().nullable(), profileKey: z.string() }))
    })
    .parse(await call(page, 'mercuryProfiles.list', {}))
  const summary = z
    .object({
      profiles: z.array(z.looseObject({ profileKey: z.string(), unattendedReady: z.boolean() }))
    })
    .parse(await call(page, 'mercurySpend.summary', {}))
  return botIds.map((botId) => {
    const key = listed.profiles.find((profile) => profile.botId === botId)?.profileKey
    return summary.profiles.find((profile) => profile.profileKey === key)?.unattendedReady ?? false
  })
}
