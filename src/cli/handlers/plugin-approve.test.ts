import { afterEach, expect, it, vi } from 'vitest'
import type { PluginApprovalRow } from '../../shared/plugins/plugin-approval'
import { RuntimeClient } from '../runtime-client'
import { pluginApprove } from './plugin-approve'

const agent: PluginApprovalRow = {
  pluginKey: 'lab.pibolt',
  pluginName: 'Pi-Bolt',
  pluginVersion: '1.0.0',
  subject: { kind: 'agent', id: 'pi-bolt' },
  title: 'Pi-Bolt',
  state: 'pending',
  fingerprint: 'sha256-agent',
  agent: {
    driver: 'pi-rpc',
    commandLine: ['pi-bolt', 'a b', '\u001b[2J'],
    resolvedPath: '/opt/bin/pi-bolt',
    fullAccess: true
  }
}
const view: PluginApprovalRow = {
  pluginKey: 'lab.pibolt',
  pluginName: 'Pi-Bolt',
  pluginVersion: '1.0.0',
  subject: { kind: 'view', id: 'board' },
  title: 'Board',
  state: 'pending',
  fingerprint: 'sha256-view',
  view: { linked: false, defaultFor: [] }
}

const extension: PluginApprovalRow = {
  pluginKey: 'lab.pibolt',
  pluginName: 'Pi-Bolt',
  pluginVersion: '1.0.0',
  subject: { kind: 'extension', id: 'pi-bolt' },
  title: 'Pi-Bolt',
  state: 'pending',
  fingerprint: 'sha256-extension',
  extension: {
    modules: [
      { id: 'run-summary', name: 'Run summary', access: 'read', on: false },
      { id: 'edit-guard', name: 'Edit guard', access: 'write', on: false }
    ],
    allowUntested: false,
    testedVersions: ['1.7.2']
  }
}

type Host = {
  window?: boolean
  basePending?: boolean
  answers?: string[]
  interactive?: boolean
  base?: Record<string, unknown>
  row?: PluginApprovalRow
  rows?: PluginApprovalRow[]
  system?: { enabled: boolean; headless: boolean }
}

function fixture({
  window = false,
  basePending = false,
  answers = [],
  interactive = true,
  base = {},
  row = agent,
  rows,
  system = { enabled: true, headless: true }
}: Host) {
  const client = new RuntimeClient('/temporary-profile')
  const decided: unknown[] = []
  const consented: unknown[] = []
  vi.spyOn(client, 'call').mockImplementation(async (name, params) => {
    const ok = (result: unknown) => ({
      ok: true as const,
      id: 'test',
      _meta: { runtimeId: 'fixture' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each stubbed method returns the shape its caller reads.
      result: result as never
    })
    if (name === 'plugins.approvals') {
      return ok(rows ?? [row, view])
    }
    if (name === 'plugins.system') {
      return ok({ ...system, errors: [] })
    }
    if (name === 'plugins.list') {
      return ok([
        {
          pluginKey: 'lab.pibolt',
          status: basePending ? 'pending' : 'idle',
          needsReconsent: false,
          consentFingerprint: 'sha256-base',
          capabilities: [{ kind: 'storage', description: 'Store data' }],
          hasWorker: false,
          services: [],
          ...base
        }
      ])
    }
    if (name === 'plugins.consent') {
      consented.push(params)
      return ok([])
    }
    if (window) {
      return ok({ kind: 'opened-in-app' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: decideApproval is the only other method the command calls.
    const request = params as { reviewedFingerprint: string; subject: { kind: string } }
    if (request.subject.kind === 'view') {
      throw new Error('plugin_approval_unavailable')
    }
    if (request.reviewedFingerprint !== `sha256-${request.subject.kind}`) {
      throw new Error('plugin_approval_stale')
    }
    decided.push(params)
    return ok({ kind: 'decided', row: { ...agent, state: 'approved' } })
  })
  const printed: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    printed.push(line)
  })
  const ask = vi.fn(async () => answers.shift() ?? '')
  const run = (flags: [string, string | boolean][] = [], json = false) =>
    pluginApprove({ interactive: () => interactive, ask })({
      client,
      cwd: '/',
      json,
      flags: new Map<string, string | boolean>([['key', 'lab.pibolt'], ...flags])
    })
  return { run, ask, decided, consented, output: () => printed.join('\n') }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('refuses an agent session before calling the host', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', 'session')
  const host = fixture({})
  await expect(host.run()).rejects.toThrow('person')
  expect(host.decided).toEqual([])
})

it('leaves the decision to the window when the host has one', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ window: true, basePending: true, interactive: false })
  await host.run()
  expect(host.output()).toContain('Finish approving this in Quirky, Settings, Plugins.')
  expect(host.ask).not.toHaveBeenCalled()
  expect(host.consented).toEqual([])
})

it('shows the command and approves only on a typed yes', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ answers: ['yes'] })
  await host.run()
  expect(host.output()).toContain('pi-bolt "a b" "\\u001b[2J"')
  expect(host.output()).toContain('/opt/bin/pi-bolt')
  expect(host.output()).toContain('Full access')
  expect(host.output()).toContain('desktop that shows')
  expect(host.ask).toHaveBeenCalledOnce()
  expect(host.decided).toEqual([
    {
      pluginKey: 'lab.pibolt',
      subject: { kind: 'agent', id: 'pi-bolt' },
      reviewedFingerprint: 'sha256-agent',
      decision: 'approve'
    }
  ])
})

it('prints a version check that is more than a plain flag, with the one before it', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({
    row: {
      ...agent,
      state: 'changed',
      agent: {
        ...agent.agent!,
        versionCommandLine: ['pi-bolt', '-e', '\u202E'],
        previousVersionCommandLine: ['pi-bolt', '--version']
      }
    }
  })
  await host.run()
  expect(host.output()).toContain('Version check before: pi-bolt --version\n')
  expect(host.output()).toContain('Version check:        pi-bolt -e "\\u202e"\n')
})

it('says nothing of a plain version check', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({})
  await host.run()
  expect(host.output()).not.toContain('Version check')
})

it('changes nothing for any other answer', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ answers: ['y'] })
  await host.run([['agent', 'pi-bolt']])
  expect(host.decided).toEqual([])
})

it('needs an interactive terminal on a host without a window, even with --json', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ interactive: false })
  await expect(host.run([], true)).rejects.toThrow('interactive terminal')
  expect(host.decided).toEqual([])
})

it('walks base consent first and stops when it is not given', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const refused = fixture({ basePending: true, answers: ['no'] })
  await refused.run()
  expect(refused.consented).toEqual([])
  expect(refused.ask).toHaveBeenCalledOnce()

  const allowed = fixture({ basePending: true, answers: ['yes', 'yes'] })
  await allowed.run()
  expect(allowed.consented).toEqual([
    { pluginKey: 'lab.pibolt', reviewedFingerprint: 'sha256-base', decision: 'approve' }
  ])
  expect(allowed.decided).toHaveLength(1)
})

it('says what a worker and services can do before asking for the plugin', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({
    basePending: true,
    base: {
      hasWorker: true,
      services: [
        {
          id: 'api',
          command: 'node',
          args: ['server.js'],
          resolvedCommand: '/opt/bin/node',
          env: [
            { name: 'HOME', pattern: 'HOME' },
            { name: 'AWS_KEY', pattern: 'AWS_*' },
            { name: 'AWS_REGION', pattern: 'AWS_*' }
          ]
        },
        { id: 'sync', command: 'sync\u001b', args: [], resolvedCommand: null, env: [] }
      ]
    }
  })
  let shown = ''
  host.ask.mockImplementation(async () => {
    shown = host.output()
    return 'no'
  })
  await host.run()
  expect(shown).toContain(
    'runs as a normal process on this computer with full access to your files, network, and other processes'
  )
  expect(shown).toContain('Run /opt/bin/node server.js')
  expect(shown).toContain('environment variables: HOME; AWS_* → AWS_KEY, AWS_REGION')
  expect(shown).toContain('Run "sync\\u001b"')
})

it('gives no worker warning for a plugin without a worker', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ basePending: true, answers: ['no'] })
  await host.run()
  expect(host.output()).not.toContain('full access to your files')
})

const workerOnly = { rows: [], basePending: true, base: { hasWorker: true }, answers: ['yes'] }

it('gives base consent to a plugin with no agents or views on a host with no window', async () => {
  const host = fixture(workerOnly)
  await host.run()
  expect(host.consented).toEqual([
    { pluginKey: 'lab.pibolt', reviewedFingerprint: 'sha256-base', decision: 'approve' }
  ])
})

it('leaves base consent to the app when the host has a window', async () => {
  const host = fixture({ ...workerOnly, system: { enabled: true, headless: false } })
  await host.run()
  expect(host.consented).toEqual([])
  expect(host.ask).not.toHaveBeenCalled()
})

it('names the command that turns plugins on before anything can be approved', async () => {
  const host = fixture({ ...workerOnly, system: { enabled: false, headless: true } })
  await expect(host.run()).rejects.toThrow('quirky plugin turn-on')
  expect(host.consented).toEqual([])
})

it('turns no module on when a whole plugin is approved', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ rows: [agent, extension], answers: ['yes', 'yes'] })
  await host.run()
  expect(host.decided).toMatchObject([{ subject: { kind: 'agent' } }])
  expect(host.output()).toContain('run-summary  Run summary, only reads, off')
  expect(host.output()).toContain(
    'quirky plugin approve lab.pibolt --extension pi-bolt --module <id>'
  )
})

it('turns on exactly the modules named, after a typed yes', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const flags: [string, string | boolean][] = [
    ['extension', 'pi-bolt'],
    ['module', 'run-summary'],
    ['allow-untested', true]
  ]
  const refused = fixture({ rows: [agent, extension], answers: ['y'] })
  await refused.run(flags)
  expect(refused.decided).toEqual([])

  const allowed = fixture({ rows: [agent, extension], answers: ['yes'] })
  await allowed.run(flags)
  expect(allowed.decided).toEqual([
    {
      pluginKey: 'lab.pibolt',
      subject: { kind: 'extension', id: 'pi-bolt' },
      reviewedFingerprint: 'sha256-extension',
      decision: 'approve',
      modules: ['run-summary'],
      allowUntested: true
    }
  ])
})

it('turns every module off without a question', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ rows: [agent, extension] })
  await host.run([
    ['extension', 'pi-bolt'],
    ['off', true]
  ])
  expect(host.decided).toMatchObject([{ subject: { kind: 'extension' }, decision: 'decline' }])
  expect(host.ask).not.toHaveBeenCalled()
})

it.each<[string, [string, string | boolean][]]>([
  [
    'No such module',
    [
      ['extension', 'pi-bolt'],
      ['module', 'other']
    ]
  ],
  ['--module <id>', [['module', 'run-summary']]],
  [
    '--module <id>',
    [
      ['extension', 'pi-bolt'],
      ['off', true],
      ['module', 'run-summary']
    ]
  ],
  [
    '--module <id>',
    [
      ['extension', 'pi-bolt'],
      ['allow-untested', true]
    ]
  ]
])('refuses with %s and decides nothing', async (message, flags) => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ rows: [agent, extension], answers: ['yes'] })
  await expect(host.run(flags)).rejects.toThrow(message)
  expect(host.decided).toEqual([])
})

const reports: PluginApprovalRow = {
  ...extension,
  state: 'approved',
  extension: {
    modules: [
      { id: 'run-summary', name: 'Run summary', access: 'read', on: false },
      { id: 'present', name: 'Reports', access: 'write', on: true }
    ],
    allowUntested: true,
    testedVersions: ['1.7.2'],
    cards: 'automatic'
  }
}

it('changes when reports are shown without a question, and keeps the modules as they are', async () => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ rows: [reports], interactive: false })
  await host.run([
    ['extension', 'pi-bolt'],
    ['cards', 'text']
  ])
  expect(host.ask).not.toHaveBeenCalled()
  expect(host.output()).toContain('--cards automatic')
  expect(host.output()).toContain('Reports are never shown')
  expect(host.decided).toEqual([
    {
      pluginKey: 'lab.pibolt',
      subject: { kind: 'extension', id: 'pi-bolt' },
      reviewedFingerprint: 'sha256-extension',
      decision: 'approve',
      modules: ['present'],
      allowUntested: true,
      cards: 'text'
    }
  ])
})

it.each<[string, PluginApprovalRow, [string, string | boolean][], string]>([
  [
    'the mode is unknown',
    reports,
    [['cards', 'often']],
    'Pass --cards text, on-request, automatic'
  ],
  [
    'the modules are turned off with it',
    reports,
    [
      ['cards', 'text'],
      ['off', true]
    ],
    'pass --module <id>'
  ],
  ['the host says nothing about it', extension, [['cards', 'text']], 'shows no reports'],
  ['no module is on', { ...reports, state: 'pending' }, [['cards', 'text']], 'No module is on']
])('changes nothing about reports when %s', async (_why, row, flags, message) => {
  vi.stubEnv('QUIRKY_AGENT_SESSION_ID', '')
  const host = fixture({ rows: [row], answers: ['yes'] })
  await expect(host.run([['extension', 'pi-bolt'], ...flags])).rejects.toThrow(message)
  expect(host.decided).toEqual([])
})
