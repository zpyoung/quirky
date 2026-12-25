import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PluginAgentModelOutcome } from '../../shared/plugins/plugin-agent-model'
import { RuntimeClient } from '../runtime-client'
import { pluginApproveModel } from './plugin-agent-models'

const KEY = 'canary-key-0123456789'
const saved: PluginAgentModelOutcome = {
  kind: 'saved',
  models: { title: 'Pi Durable', models: [], unattended: false, spending: [] }
}
const FLAGS: [string, string | boolean][] = [
  ['key', 'quirky.pi-durable'],
  ['model', 'custom/vendor/fable-test'],
  ['endpoint', 'https://models.example'],
  ['context-window', '100000'],
  ['rates', '2,10'],
  ['daily-limit', '1.5']
]

function fixture({
  answer = 'yes',
  outcome = saved
}: { answer?: string; outcome?: PluginAgentModelOutcome } = {}) {
  const client = new RuntimeClient('/temporary-profile')
  const sent: { method: string; params: unknown }[] = []
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    sent.push({ method, params })
    return {
      ok: true as const,
      id: 'test',
      _meta: { runtimeId: 'fixture' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: approveAgentModel is the only method the command calls.
      result: outcome as never
    }
  })
  const printed: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    printed.push(line)
  })
  const askSecret = vi.fn(async () => KEY)
  const run = (flags = FLAGS) =>
    pluginApproveModel({ interactive: () => true, ask: async () => answer, askSecret })({
      client,
      cwd: '/',
      json: false,
      flags: new Map(flags)
    })
  return { run, sent, askSecret, output: () => printed.join('\n') }
}

beforeEach(() => vi.stubEnv('QUIRKY_AGENT_SESSION_ID', ''))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('says what a model costs, then sends the typed key and never prints it', async () => {
  const cli = fixture()
  await cli.run()
  expect(cli.output()).toContain('charged to your account')
  expect(cli.output()).toContain('$1.50 a day')
  expect(cli.sent).toEqual([
    {
      method: 'plugins.approveAgentModel',
      params: {
        pluginKey: 'quirky.pi-durable',
        provider: 'custom',
        model: 'vendor/fable-test',
        endpoint: 'https://models.example',
        rates: { input: 2, output: 10, cacheRead: 2, cacheWrite: 2 },
        efforts: [],
        contextWindow: 100_000,
        maxOutputTokens: 8_192,
        dailyLimitMicros: 1_500_000,
        apiKey: KEY
      }
    }
  ])
  expect(cli.output()).not.toContain(KEY)
})

it('asks for no key and sends nothing without a yes', async () => {
  const cli = fixture({ answer: 'y' })
  await cli.run()
  expect(cli.askSecret).not.toHaveBeenCalled()
  expect(cli.sent).toEqual([])
})

it('refuses an agent before it reaches the host', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', 'session')
  const cli = fixture()
  await expect(cli.run()).rejects.toThrow('Only a person')
  expect(cli.sent).toEqual([])
})

it('repeats why the host refused a subscription, without asking for a key', async () => {
  const message = 'It runs on a subscription sign-in.'
  const cli = fixture({
    outcome: { kind: 'refused', problem: 'unsupported-subscription', message }
  })
  await expect(
    cli.run([
      ['key', 'quirky.pi-durable'],
      ['model', 'openai-codex/fable-test'],
      ['context-window', '100000']
    ])
  ).rejects.toThrow(message)
  expect(cli.askSecret).not.toHaveBeenCalled()
})

it.each(['2', '2,,1', '-1,2', '1,2,3,4,5'])('refuses the rates "%s"', async (rates) => {
  const cli = fixture()
  await expect(cli.run([...FLAGS, ['rates', rates]])).rejects.toThrow('--rates')
  expect(cli.sent).toEqual([])
})
