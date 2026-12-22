import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claudeChecks } from './claude-checks.mjs'

const runOf = (id) => claudeChecks.find((check) => check.id === id).run

let directory
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'claude-checks-test-'))
})
afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

/** Each turn says what the extension logged and how Claude's reply ended. */
function fakeContext(turns, { signedIn = true } = {}) {
  const logFile = path.join(directory, 'log.jsonl')
  const remaining = [...turns]
  const answers = {
    get_providers: {
      providers: signedIn ? [{ id: 'anthropic', configured: true, credential: 'oauth' }] : []
    },
    get_available_models: { models: [{ provider: 'anthropic', id: 'claude-sonnet-5-6' }] }
  }
  const piBolt = {
    request: async ({ type }) => answers[type],
    async prompt() {
      const { log = [], reply = {} } = remaining.shift()
      for (const entry of log) {
        appendFileSync(logFile, `${JSON.stringify(entry)}\n`)
      }
      const message = { role: 'assistant', stopReason: 'stop', content: [], ...reply }
      return { events: [{ type: 'message_end', message }] }
    }
  }
  return { workspace: { logFile, projectDir: directory }, startPiBolt: async () => piBolt }
}

const thought = { reply: { content: [{ type: 'thinking', thinkingSignature: 'signed' }] } }
const failed = (errorMessage) => ({ stopReason: 'error', errorMessage })
const sent = (stage, facts) => ({ type: 'claude-request', stage, ...facts })
const received = (facts) => ({ type: 'claude-response', ...facts })

describe('signed compaction', () => {
  const run = (turns, options) => runOf('signed-compaction')(fakeContext(turns, options))

  it('works when the summary and the kept thinking come through', async () => {
    const summary = {
      log: [
        sent('compact'),
        received({ block: 'compaction' }),
        received({ stopReason: 'compaction' })
      ]
    }
    const next = {
      log: [sent('continue', { keptThinking: 1 }), received({ inputTransformations: 0 })]
    }

    await expect(run([thought, summary, next])).resolves.toEqual({ status: 'works' })
  })

  it.each([
    ['never runs the compaction step', {}, 'never sent'],
    [
      'does not show the summary',
      { log: [sent('compact'), received({ stopReason: 'end_turn' })] },
      'no signed summary'
    ],
    [
      'cannot read the reply that carries it',
      { log: [sent('compact')], reply: failed('Unhandled stop reason: compaction') },
      'no signed summary'
    ]
  ])('does not work when pi-bolt %s', async (_name, summary, actual) => {
    await expect(run([thought, summary])).resolves.toMatchObject({
      status: 'does-not-work',
      actual: expect.stringContaining(actual)
    })
  })

  it.each([
    ['429 {"type":"error","error":{"type":"rate_limit_error"}}', 'limit'],
    ['529 {"type":"error","error":{"type":"overloaded_error"}}', 'overloaded'],
    ['Connection error.', 'did not complete']
  ])('stays unchecked when the summary request fails with %s', async (message, reason) => {
    const summary = { log: [sent('compact')], reply: failed(message) }

    await expect(run([thought, summary])).rejects.toMatchObject({
      name: 'CouldNotCheckError',
      reason: expect.stringContaining(reason)
    })
  })

  it('stays unchecked without a sign-in or any thinking', async () => {
    await expect(run([], { signedIn: false })).rejects.toMatchObject({
      reason: expect.stringContaining("isn't signed in")
    })
    await expect(run([{}])).rejects.toMatchObject({
      reason: expect.stringContaining('no thinking')
    })
  })
})

describe('context clearing', () => {
  it('does not work when pi-bolt never runs the step', async () => {
    await expect(runOf('context-clearing')(fakeContext([{}]))).resolves.toMatchObject({
      status: 'does-not-work',
      actual: 'its hook did not run'
    })
  })
})
