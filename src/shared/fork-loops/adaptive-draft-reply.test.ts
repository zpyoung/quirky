import { describe, expect, it } from 'vitest'
import { readObjectiveDraftReply } from './adaptive-draft-reply'

const improve = {
  goal: 'improve',
  metric: { label: 'Parse time', command: 'node bench.mjs', unit: 'ms' },
  better: 'lower',
  minimumChange: 5
}

describe('readObjectiveDraftReply', () => {
  it('reads a goal and names every setting the reply left out', () => {
    expect(readObjectiveDraftReply(JSON.stringify(improve))).toEqual({
      ok: true,
      adaptive: {
        version: 1,
        evidenceScope: 'loop',
        objective: {
          kind: 'improve',
          metric: {
            label: 'Parse time',
            command: 'node bench.mjs',
            unit: 'ms',
            timeoutSeconds: 300
          },
          direction: 'decrease',
          minimumChange: 5
        }
      },
      caps: {},
      notSuggested: ['target', 'constraints', 'maxIterations', 'maxActiveMinutes', 'maxCostUsd']
    })
  })

  it('drops an invalid optional setting and says so', () => {
    const draft = readObjectiveDraftReply(
      JSON.stringify({ ...improve, target: 'fast', limits: { maxIterations: 12, maxCostUsd: -1 } })
    )
    expect(draft).toMatchObject({ ok: true, caps: { maxIterations: 12 } })
    expect(draft.ok && draft.notSuggested).toEqual(expect.arrayContaining(['target', 'maxCostUsd']))
  })

  it('removes characters that would hide or reorder what the person reads', () => {
    const { metric } = improve
    const draft = readObjectiveDraftReply(
      JSON.stringify({
        ...improve,
        metric: { ...metric, label: 'Parse\u202e time', unit: 'm\u200bs' }
      })
    )
    expect(draft).toMatchObject({
      ok: true,
      adaptive: { objective: { metric: { label: 'Parse time', unit: 'ms' } } }
    })
  })

  it.each([
    [
      'a command that hides part of itself',
      JSON.stringify({ ...improve, metric: { ...improve.metric, command: 'node \u202ebench' } })
    ],
    ['prose', 'Run the tests until they pass.'],
    ['a member it does not know', JSON.stringify({ ...improve, agentPool: ['codex'] })],
    ['a goal with nothing to check', JSON.stringify({ goal: 'complete' })],
    ['a metric without a direction', JSON.stringify({ ...improve, better: undefined })]
  ])('refuses %s', (_name, reply) => {
    expect(readObjectiveDraftReply(reply)).toEqual({ ok: false, reason: 'unusable-reply' })
  })
})
