import { describe, expect, it, vi } from 'vitest'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-resolution'
import {
  adapterFor,
  claudeFrame,
  fakeClaude,
  identityFor,
  recordingJournalSink,
  USER_MESSAGE
} from './claude-structured-session-test-support'

async function started(maxBudgetUsd?: number, launch: Partial<ClaudeStructuredLaunch> = {}) {
  const claude = fakeClaude({ replayUuid: 'turn-a' })
  const adapter = adapterFor(claude, { supportsPromptSuggestions: async () => true, ...launch })
  const budgetSpent = vi.fn()
  await adapter.acquire({
    identity: identityFor(),
    fence: 7,
    spawnToken: 'spawn-9',
    events: { ...recordingJournalSink(), budgetSpent, wantsPromptSuggestions: () => true },
    ...(maxBudgetUsd === undefined ? {} : { maxBudgetUsd })
  })
  const connection = claude.connections[0]!
  return { adapter, connection, options: connection.launch.options, budgetSpent }
}

describe('a Claude chat with a cost limit', () => {
  it('starts with its budget, and without the tools that start other agents', async () => {
    const { options } = await started(0.3)
    expect(options.maxBudgetUsd).toBe(0.3)
    expect(options.disallowedTools).toEqual(expect.arrayContaining(['Agent', 'Task', 'Workflow']))
  })

  it('adds to what an isolated launch leaves out, and hands over that it inherits nothing', async () => {
    const { connection, options } = await started(0.3, {
      options: { disallowedTools: ['WebFetch'] },
      inheritsNoEnv: true
    })
    expect(options.disallowedTools).toEqual(expect.arrayContaining(['WebFetch', 'Agent']))
    expect(connection.launch.inheritsNoEnv).toBe(true)
  })

  it('asks for no prompt suggestions, whose cost no turn tells', async () => {
    expect((await started(0.3)).options).not.toHaveProperty('promptSuggestions')
    expect((await started()).options).toMatchObject({ promptSuggestions: true })
  })

  it('leaves a chat without a limit as it was', async () => {
    const extraArgs = { 'max-budget-usd': '5', 'fallback-model': 'haiku' }
    const { options } = await started(undefined, { options: { extraArgs } })
    expect(options).toMatchObject({ extraArgs })
    expect(options).not.toHaveProperty('maxBudgetUsd')
    expect(options).not.toHaveProperty('disallowedTools')
  })

  it.each([
    { name: "keeps the person's own lower budget", configured: '0.1', budget: 0.1 },
    { name: "takes the limit over the person's higher budget", configured: '5', budget: 0.3 }
  ])('$name and drops the fallback model', async ({ configured, budget }) => {
    const { options } = await started(0.3, {
      options: {
        extraArgs: { 'max-budget-usd': configured, 'fallback-model': 'haiku', verbose: null }
      }
    })
    expect(options).toMatchObject({ maxBudgetUsd: budget, extraArgs: { verbose: null } })
    expect(Object.keys(options.extraArgs ?? {})).toEqual(['verbose'])
  })

  it.each([
    { subtype: 'error_max_budget_usd', spent: 1 },
    { subtype: 'error_during_execution', spent: 0 }
  ])('reports the budget as spent $spent times for $subtype', async ({ subtype, spent }) => {
    const { adapter, connection, budgetSpent } = await started(0.3)
    await adapter.dispatch({
      sessionId: 'session-1',
      clientMessageId: 'client-1',
      body: USER_MESSAGE,
      fence: 7
    })
    claudeFrame(connection, {
      type: 'result',
      subtype,
      is_error: true,
      uuid: 'result-1',
      total_cost_usd: 0.31,
      errors: ['Reached maximum budget ($0.3)']
    })
    expect(budgetSpent).toHaveBeenCalledTimes(spent)
  })
})
