// Early, bounded waits for the signed journeys' bot work, so a stall fails at the first step that
// didn't happen and says what was seen there: counts, states and error codes, never a payload.
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect } from '../helpers/quirky-app'
import type { JourneyMessagesProvider } from './journey-messages-provider'
import { toolAnswer } from './journey-tool-result'
import { call } from './signed-migration-steps'

/** How one scenario's turns went: how many, and how each tool result of the latest one read. */
export function turnFacts(
  provider: JourneyMessagesProvider,
  scenario: string
): { turns: number; latest: string[] } {
  const turns = provider.forScenario(scenario)
  return {
    turns: turns.length,
    latest: (turns.at(-1)?.toolResults ?? []).map((result) => {
      const answer = toolAnswer(result)
      return answer.ok ? 'ok' : answer.code
    })
  }
}

/**
 * Waits up to `timeout` for `reached`, failing at once on a provider problem, and on a timeout
 * names the step and what `facts` saw.
 */
export async function checkpoint(
  provider: JourneyMessagesProvider,
  step: string,
  reached: () => Promise<boolean> | boolean,
  facts: () => Promise<unknown> | unknown,
  timeout = 180_000
): Promise<void> {
  await provider
    .unlessProblem(expect.poll(reached, { timeout, intervals: [2_000], message: step }).toBe(true))
    .catch(async (error: unknown) => {
      throw new Error(`${step}; last seen ${JSON.stringify(await facts())}`, { cause: error })
    })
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
