import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parsePluginManifest } from './plugin-manifest'

type Harness = Record<string, unknown>

function parseWith(change: { harness?: Harness; requires?: Record<string, number> }) {
  const shipped = JSON.parse(readFileSync('plugins/pi-durable/quirky-plugin.json', 'utf8'))
  const [harness] = shipped.contributes.agentHarnesses
  return parsePluginManifest({
    ...shipped,
    ...(change.requires ? { requires: change.requires } : {}),
    contributes: { agentHarnesses: [{ ...harness, ...change.harness }] }
  })
}

describe('the pi-durable driver in a manifest', () => {
  it('is accepted as the plugin ships it', () => {
    expect(parseWith({})).toMatchObject({ ok: true })
  })

  it.each([
    ['without its contract', { requires: { agentHarness: 1 } }],
    ['under its contract on another driver', { harness: { driver: 'acp' } }]
  ])('is refused %s, so no host can run it as anything else', (_case, change) => {
    expect(parseWith(change)).toMatchObject({
      ok: false,
      error: expect.stringContaining('must be declared together')
    })
  })

  it('is refused by name on a host that does not have the contract version it needs', () => {
    expect(parseWith({ requires: { agentHarness: 1, 'agentHarness.durable': 2 } })).toMatchObject({
      ok: false,
      error: expect.stringContaining('unsupported_contract: agentHarness.durable@2')
    })
  })

  it('runs only a program the approval covers', () => {
    expect(parseWith({ harness: { command: 'pi-durable-worker' } })).toMatchObject({
      ok: false,
      error: expect.stringContaining('must be a "./" path inside the plugin')
    })
  })
})
