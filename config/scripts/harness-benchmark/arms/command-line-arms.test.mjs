import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeCodeArm } from './claude-code-arm.mjs'
import { codexArm } from './codex-arm.mjs'

let folder

beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'harness-arm-test-'))
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

const lines = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join('')

/** Opens a session of a program that prints one recorded turn after another. */
async function openRecorded(arm, turns, { exitCode = 0, ...changes } = {}) {
  const command = path.join(folder, 'program')
  await Promise.all(
    turns.map((records, index) => writeFile(`${command}.${index + 1}`, lines(records)))
  )
  await writeFile(
    command,
    `#!/bin/sh
cat > /dev/null
echo "$@" >> "$0.args"
turn=$(wc -l < "$0.args" | tr -d ' ')
cat "$0.$turn"
exit ${exitCode}
`
  )
  await chmod(command, 0o700)
  const session = await arm.open({
    command,
    workspace: folder,
    folder,
    environment: { PATH: process.env.PATH },
    selection: { model: 'model-a', effort: 'high' },
    prices: null,
    tools: ['read', 'search', 'edit'],
    maxCostUsd: 1,
    ...changes
  })
  const startedWith = async () => (await readFile(`${command}.args`, 'utf8')).trim().split('\n')
  return { session, startedWith }
}

describe('Claude Code', () => {
  const turn = (total_cost_usd, usage, changes = {}) => [
    { type: 'system', subtype: 'init', session_id: 'recorded' },
    { type: 'assistant', message: { model: 'model-a', content: [] } },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      total_cost_usd,
      usage,
      modelUsage: { 'model-a': { costUSD: total_cost_usd } },
      permission_denials: [],
      ...changes
    }
  ]

  it('takes the running cost of a resumed session once', async () => {
    const { session, startedWith } = await openRecorded(claudeCodeArm, [
      turn(
        0.015,
        { input_tokens: 4000, output_tokens: 200 },
        { permission_denials: [{ tool_name: 'Write' }] }
      ),
      turn(0.01875, { input_tokens: 1000, output_tokens: 50 })
    ])
    expect(await session.turn('one')).toEqual({ failure: null })
    expect(await session.turn('two')).toEqual({ failure: null })
    expect(session.totals()).toEqual({
      cost: { currency: 'USD', micros: '18750', quality: 'reported' },
      usage: { input: 5000, output: 250, cacheRead: 0, cacheWrite: 0 },
      modelsServed: ['model-a'],
      humanRequests: 1
    })
    const [first, second] = await startedWith()
    expect(first).toContain('--max-budget-usd 1.0000')
    expect(first).toContain('--tools Read,Glob,Grep,Edit,Write')
    expect(second).toContain('--max-budget-usd 0.9850')
    expect(second).toContain('--resume')
  })

  it('tells its own spending limit from a model error', async () => {
    const limited = await openRecorded(claudeCodeArm, [
      turn(1.01, {}, { subtype: 'error_max_budget_usd', is_error: true })
    ])
    expect(await limited.session.turn('one')).toEqual({ failure: 'attempt-budget' })
  })

  it('has no cost to report when it ends without a result', async () => {
    const { session } = await openRecorded(claudeCodeArm, [[{ type: 'system' }]], { exitCode: 1 })
    expect(await session.turn('one')).toEqual({ failure: 'harness-exited' })
    expect(session.totals()).toMatchObject({ cost: { quality: 'unavailable' }, usage: null })
  })
})

describe('Codex', () => {
  const turn = (input_tokens, cached_input_tokens, output_tokens) => [
    { type: 'thread.started', thread_id: 'recorded-thread' },
    { type: 'turn.started' },
    { type: 'turn.completed', usage: { input_tokens, cached_input_tokens, output_tokens } }
  ]
  const prices = { input: 1, cachedInput: 0.1, output: 10 }

  it('prices the running usage of a resumed thread once', async () => {
    const { session, startedWith } = await openRecorded(
      codexArm,
      [turn(2000, 400, 100), turn(3000, 600, 150)],
      { prices }
    )
    expect(await session.turn('one')).toEqual({ failure: null })
    expect(await session.turn('two')).toEqual({ failure: null })
    expect(session.totals()).toMatchObject({
      cost: { currency: 'USD', micros: '3960', quality: 'estimated' },
      usage: { input: 2400, output: 150, cacheRead: 600, cacheWrite: 0 }
    })
    expect((await startedWith())[1]).toMatch(/^exec resume .*recorded-thread -$/)
  })

  it('does not invent a cost without prices', async () => {
    const { session } = await openRecorded(codexArm, [turn(2000, 400, 100)])
    await session.turn('one')
    expect(session.totals()).toMatchObject({
      cost: { micros: null, quality: 'unavailable' },
      usage: { input: 1600 }
    })
  })

  it('reports a refused turn as a model error', async () => {
    const { session } = await openRecorded(
      codexArm,
      [[{ type: 'turn.started' }, { type: 'turn.failed', error: { message: 'no' } }]],
      { exitCode: 1 }
    )
    expect(await session.turn('one')).toEqual({ failure: 'model-error' })
  })
})
