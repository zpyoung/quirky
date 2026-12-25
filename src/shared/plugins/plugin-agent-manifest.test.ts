import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildPiRpcLaunch } from '../../main/pi/rpc-launch'
import { HARNESS_MODULE_CONTRACTS } from '../harness-bridge/harness-module-contracts'
import { parsePluginManifest } from './plugin-manifest'

const HARNESS = {
  id: 'pi-bolt',
  title: 'Pi-Bolt',
  driver: 'pi-rpc',
  command: 'pi-bolt',
  args: [],
  version: { label: 'Pi-Bolt', supported: '>=1.5.0 <2.0.0' }
}
const VIEW = { id: 'bolt-view', title: 'Bolt', entry: 'view/index.mjs', defaultFor: ['pi-bolt'] }

function manifest(
  contributes: Record<string, unknown> = { agentHarnesses: [HARNESS], chatViews: [VIEW] },
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    manifestVersion: 1,
    id: 'pi-bolt',
    publisher: 'opensec',
    name: 'Pi-Bolt',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    pluginApi: 2,
    requires: { agentHarness: 1, chatView: 1 },
    capabilities: [{ kind: 'agentHarness:run' }, { kind: 'chatView:appCode' }],
    contributes,
    ...overrides
  }
}

function accepts(harness: Record<string, unknown>): boolean {
  return parsePluginManifest(
    manifest({ agentHarnesses: [{ ...HARNESS, ...harness }], chatViews: [VIEW] })
  ).ok
}

function acceptsView(view: Record<string, unknown>): boolean {
  return parsePluginManifest(
    manifest({ agentHarnesses: [HARNESS], chatViews: [{ ...VIEW, ...view }] })
  ).ok
}

/** The Pi-Bolt manifest with a host version filled in, as packing the plugin does. */
function shippedPiBolt(): ReturnType<typeof parsePluginManifest> {
  const text = readFileSync('plugins/pi-bolt/quirky-plugin.json', 'utf8')
  return parsePluginManifest(JSON.parse(text.replace('__FIRST_V2_HOST__', '2.0.0')))
}

describe('the Pi-Bolt plugin', () => {
  it('ships a manifest this parser accepts', () => {
    expect(shippedPiBolt()).toMatchObject({
      ok: true,
      manifest: {
        requires: { agentHarness: 1, chatView: 1 },
        contributes: {
          agentHarnesses: [{ driver: 'pi-rpc', command: 'pi-bolt' }],
          chatViews: [{ id: 'pi-bolt', defaultFor: ['pi-bolt'] }]
        }
      }
    })
  })
})

it('ships a module in Pi-Bolt’s extension for every one Quirky has a contract for', () => {
  const shipped = shippedPiBolt()
  expect(
    shipped.ok && shipped.manifest.contributes.agentHarnesses?.[0]?.extension?.modules
  ).toEqual(HARNESS_MODULE_CONTRACTS.map(({ id }) => id))
})

describe('plugin agent manifest', () => {
  it('parses an agent and its view, with the default version arguments', () => {
    const parsed = parsePluginManifest(manifest())
    expect(parsed).toMatchObject({
      ok: true,
      manifest: {
        contributes: {
          agentHarnesses: [{ ...HARNESS, version: { ...HARNESS.version, args: ['--version'] } }],
          chatViews: [VIEW]
        }
      }
    })
  })

  it('accepts either family alone', () => {
    expect(
      parsePluginManifest(
        manifest(
          { agentHarnesses: [HARNESS] },
          { requires: { agentHarness: 1 }, capabilities: [{ kind: 'agentHarness:run' }] }
        )
      ).ok
    ).toBe(true)
    expect(
      parsePluginManifest(
        manifest(
          { chatViews: [{ ...VIEW, defaultFor: [] }] },
          { requires: { chatView: 1 }, capabilities: [{ kind: 'chatView:appCode' }] }
        )
      ).ok
    ).toBe(true)
  })

  it('names the part a family is missing', () => {
    const agentOnly = { agentHarnesses: [HARNESS] }
    const cases = [
      [{}, { kind: 'agentHarness:run' }, { agentHarness: 1 }, 'contributes.agentHarnesses'],
      [agentOnly, null, { agentHarness: 1 }, 'capability agentHarness:run'],
      [agentOnly, { kind: 'agentHarness:run' }, {}, 'requires.agentHarness'],
      [{}, { kind: 'chatView:appCode' }, {}, 'contributes.chatViews, requires.chatView']
    ] as const
    for (const [contributes, capability, requires, missing] of cases) {
      const parsed = parsePluginManifest(
        manifest(contributes, { requires, capabilities: capability ? [capability] : [] })
      )
      expect(parsed).toMatchObject({ ok: false, error: expect.stringContaining(missing) })
    }
  })

  it('rejects an unknown contract major', () => {
    expect(
      parsePluginManifest(manifest(undefined, { requires: { agentHarness: 2, chatView: 1 } }))
    ).toMatchObject({ ok: false, error: expect.stringContaining('agentHarness@2') })
  })

  it('requires pluginApi 2 for each part', () => {
    for (const [contributes, overrides] of [
      [{ agentHarnesses: [HARNESS] }, { capabilities: [] }],
      [{ chatViews: [VIEW] }, { capabilities: [] }],
      [{}, { capabilities: [{ kind: 'agentHarness:run' }] }],
      [{}, { capabilities: [{ kind: 'chatView:appCode' }] }]
    ]) {
      expect(
        parsePluginManifest(
          manifest(contributes, { pluginApi: 1, requires: undefined, ...overrides })
        )
      ).toMatchObject({ ok: false, error: expect.stringContaining('pluginApi 2') })
    }
  })

  it('limits the number of entries and rejects duplicate ids', () => {
    const harnesses = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...HARNESS, id: `agent-${index}` }))
    const view = { ...VIEW, defaultFor: [] }
    const parse = (agentHarnesses: unknown[], chatViews: unknown[] = [view]) =>
      parsePluginManifest(manifest({ agentHarnesses, chatViews })).ok
    expect(parse(harnesses(4))).toBe(true)
    expect(parse(harnesses(5))).toBe(false)
    expect(parse([])).toBe(false)
    expect(parse([HARNESS, HARNESS])).toBe(false)
    expect(parse([HARNESS], [view, { ...view, id: 'second' }])).toBe(false)
  })

  it('bounds ids, titles and unknown keys', () => {
    expect(accepts({ id: `a${'b'.repeat(26)}` })).toBe(false)
    expect(acceptsView({ id: `a${'b'.repeat(26)}` })).toBe(true)
    for (const id of [`a${'b'.repeat(27)}`, 'Pi', '1pi', 'pi.bolt', 'pi_bolt', '']) {
      expect(accepts({ id })).toBe(false)
      expect(acceptsView({ id })).toBe(false)
    }
    for (const title of ['', 'a'.repeat(41), 'two\nlines', 'bell\u0007']) {
      expect(accepts({ title })).toBe(false)
      expect(acceptsView({ title })).toBe(false)
    }
    expect(accepts({ title: 'a'.repeat(40) })).toBe(true)
    expect(accepts({ extra: true })).toBe(false)
    expect(accepts({ driver: 'stdio' })).toBe(false)
  })

  it('takes a bare program name or a ./ path inside the plugin', () => {
    for (const command of ['pi-bolt', './bin/agent']) {
      expect(accepts({ command })).toBe(true)
    }
    for (const command of [
      '',
      '.',
      '..',
      '/usr/bin/pi',
      'bin/agent',
      '../agent',
      './../agent',
      './bin/../../agent',
      './',
      'bin\\agent',
      './bin\\agent',
      './bin\\..\\agent',
      './bin//agent',
      './/agent',
      './bin/./agent',
      './agent/',
      'pi\n'
    ]) {
      expect(accepts({ command })).toBe(false)
    }
  })

  it('bounds arguments, the version rule and the install command', () => {
    const args = Array.from({ length: 32 }, () => 'a'.repeat(1024))
    expect(accepts({ args })).toBe(true)
    expect(accepts({ args: [...args, 'x'] })).toBe(false)
    expect(accepts({ args: ['a'.repeat(1025)] })).toBe(false)
    expect(accepts({ args: undefined })).toBe(false)
    const version = HARNESS.version
    expect(accepts({ version: { ...version, args: [...args, 'x'] } })).toBe(false)
    expect(accepts({ version: { ...version, label: '' } })).toBe(false)
    expect(accepts({ version: { ...version, label: 'a'.repeat(41) } })).toBe(false)
    for (const supported of ['1.5.0', '>=1.5.0', '>1.0.0 <=2.0.0-rc.1', '=1.5.0']) {
      expect(accepts({ version: { ...version, supported } })).toBe(true)
    }
    for (const supported of [
      '',
      'latest',
      '>=1.5',
      '>= 1.5.0',
      '^1.5.0',
      '1.x',
      '>=1.0.0,<2.0.0'
    ]) {
      expect(accepts({ version: { ...version, supported } })).toBe(false)
    }
    expect(accepts({ install: 'a'.repeat(512) })).toBe(true)
    expect(accepts({ install: 'a'.repeat(513) })).toBe(false)
    for (const install of ['', 'brew install a\nrm -rf b', 'a\rb', 'a\u2028b']) {
      expect(accepts({ install })).toBe(false)
    }
  })

  it('limits icon, entry and style to their file types inside the plugin', () => {
    expect(accepts({ icon: 'assets/icon.svg' })).toBe(true)
    expect(accepts({ icon: 'icon.png' })).toBe(true)
    for (const icon of ['icon.jpg', '../icon.svg', '/icon.svg']) {
      expect(accepts({ icon })).toBe(false)
    }
    expect(acceptsView({ style: 'view/style.css' })).toBe(true)
    for (const entry of ['view.js', '../view.mjs', '/view.mjs', '.git/view.mjs']) {
      expect(acceptsView({ entry })).toBe(false)
    }
    expect(acceptsView({ style: 'style.scss' })).toBe(false)
    expect(acceptsView({ style: '../style.css' })).toBe(false)
  })

  it('takes an extension only for a pi-rpc agent, from one .mjs file with named modules', () => {
    const extension = { entry: 'extension/index.mjs', modules: ['run-summary'] }
    expect(accepts({ extension })).toBe(true)
    expect(accepts({ extension, driver: 'acp' })).toBe(false)
    for (const entry of ['extension/index.js', '../index.mjs', '/index.mjs', '-e.ts']) {
      expect(accepts({ extension: { ...extension, entry } })).toBe(false)
    }
    for (const modules of [[], ['run-summary', 'run-summary'], ['Run Summary'], undefined]) {
      expect(accepts({ extension: { ...extension, modules } })).toBe(false)
    }
  })

  it('takes default agents only from the same plugin, once each', () => {
    expect(acceptsView({ defaultFor: ['other'] })).toBe(false)
    expect(acceptsView({ defaultFor: ['pi-bolt', 'pi-bolt'] })).toBe(false)
    expect(acceptsView({ defaultFor: undefined })).toBe(false)
  })

  it('refuses for pi-rpc every argument the Pi launch refuses', () => {
    const refused = [
      ['--mode', 'json'],
      ['--mode=json'],
      ['--print'],
      ['-p'],
      ['--no-session'],
      ['--session', 'a'],
      ['-r'],
      ['--resume'],
      ['-c'],
      ['--continue'],
      ['--fork', 'a'],
      ['--provider', 'openai'],
      ['--provider'],
      ['--model'],
      ['--model='],
      ['-m', '--print']
    ]
    for (const args of refused) {
      expect(() =>
        buildPiRpcLaunch({ command: 'pi', cwd: '/', fullAccess: true, extraArgs: args })
      ).toThrow()
      expect(accepts({ args })).toBe(false)
      expect(accepts({ driver: 'acp', args })).toBe(true)
    }
    expect(accepts({ args: ['--provider', 'openai', '--model', 'gpt', '--thinking=high'] })).toBe(
      true
    )
  })
})
