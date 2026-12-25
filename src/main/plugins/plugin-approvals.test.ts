import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { chmod, mkdir, rm, symlink, truncate, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  PluginApprovalDecision,
  PluginApprovalRow,
  PluginApprovalSettings
} from '../../shared/plugins/plugin-approval'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import { fingerprintPluginConsent } from '../../shared/plugins/plugin-consent-fingerprint'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import {
  getPluginActivationState,
  type PluginActivationState
} from '../../shared/plugins/plugin-consent-state'
import { createPluginApprovals } from './plugin-approvals'
import {
  discoverPlugins,
  isInvalidDiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'
import { inspectPluginInstallTree, installStagedPluginTree } from './plugin-install-staging'
import { PLUGIN_PANEL_ENTRY_MAX_BYTES } from './plugin-artifact-validation'

const KEY = 'lab.pibolt'

let dir: string
let bin: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'plugin-approvals-'))
  bin = join(dir, 'bin')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

async function write(path: string, content: string, mode?: number): Promise<string> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  if (mode !== undefined) {
    await chmod(path, mode)
  }
  return path
}

async function install(version: string): Promise<void> {
  const real = await write(
    join(dir, 'cellar', version, 'pi-bolt'),
    `#!/bin/sh\n# ${version}`,
    0o755
  )
  await mkdir(bin, { recursive: true })
  await unlink(join(bin, 'pi-bolt')).catch(() => {})
  await symlink(real, join(bin, 'pi-bolt'))
}

type Parts = {
  command?: string
  args?: string[]
  versionArgs?: string[]
  view?: boolean
  worker?: boolean
  extension?: string
  modules?: string[]
}

async function plugin(
  root: string,
  {
    command = 'pi-bolt',
    args = [],
    versionArgs,
    view = false,
    worker = false,
    extension,
    modules = ['run-summary', 'later-module']
  }: Parts = {}
): Promise<ValidDiscoveredPlugin> {
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    id: 'pibolt',
    publisher: 'lab',
    name: 'Pi-Bolt',
    version: '1.0.0',
    engines: { quirky: '>=1.0.0' },
    ...(worker ? { main: 'worker.mjs' } : {}),
    requires: { agentHarness: 1, ...(view ? { chatView: 1 } : {}) },
    capabilities: [{ kind: 'agentHarness:run' }, ...(view ? [{ kind: 'chatView:appCode' }] : [])],
    contributes: {
      agentHarnesses: [
        {
          id: 'pi-bolt',
          title: 'Pi-Bolt',
          icon: 'icon.svg',
          driver: 'pi-rpc',
          command,
          args,
          version: { args: versionArgs, label: 'Pi-Bolt', supported: '>=1.5.0' },
          ...(extension === undefined ? {} : { extension: { entry: 'extension.mjs', modules } })
        }
      ],
      ...(view
        ? {
            chatViews: [
              { id: 'board', title: 'Board', entry: 'view/index.mjs', defaultFor: ['pi-bolt'] }
            ]
          }
        : {})
    }
  })
  await write(join(root, 'icon.svg'), '<svg/>')
  if (extension !== undefined) {
    await write(join(root, 'extension.mjs'), extension)
  }
  return {
    pluginKey: KEY,
    rootDir: root,
    manifest,
    consentFingerprint: fingerprintPluginConsent(manifest, root),
    contentHash: null,
    isDev: false
  }
}

function harness(initial: ValidDiscoveredPlugin) {
  let current = initial
  let stored: PluginApprovalSettings = {}
  let state: PluginActivationState = 'approved'
  const changes = new Set<() => void>()
  const approvals = createPluginApprovals({
    options: {
      approvalStore: {
        read: () => stored,
        write: (next) => {
          stored = next
        }
      },
      resolveLoginShellEnv: async () => ({ PATH: `relative:${bin}` })
    },
    getDiscovered: () => [current],
    findValidPlugin: (key) => (key === current.pluginKey ? current : null),
    activationState: () => state,
    onChanged: (listener) => {
      changes.add(listener)
      return () => changes.delete(listener)
    }
  })
  const notify = () => changes.forEach((listener) => listener())
  const row = async (
    kind: PluginApprovalRow['subject']['kind'] = 'agent'
  ): Promise<PluginApprovalRow> => {
    const found = (await approvals.rows()).find((entry) => entry.subject.kind === kind)
    if (!found) {
      throw new Error(`no ${kind} row`)
    }
    return found
  }
  const decide = async (
    kind: PluginApprovalRow['subject']['kind'] = 'agent',
    decision: PluginApprovalDecision['decision'] = 'approve',
    choice: Pick<PluginApprovalDecision, 'modules' | 'allowUntested' | 'cards'> = {}
  ) => {
    const reviewed = await row(kind)
    return approvals.decide({
      pluginKey: KEY,
      subject: reviewed.subject,
      reviewedFingerprint: reviewed.fingerprint ?? 'none',
      decision,
      ...choice
    })
  }
  return {
    approvals,
    row,
    decide,
    stored: () => stored,
    replace: (next: ValidDiscoveredPlugin) => {
      current = next
      notify()
    },
    setState: (next: PluginActivationState) => {
      state = next
      notify()
    }
  }
}

describe('plugin agent approvals', () => {
  it('shows the exact command and offers the agent only once approved', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1'), { args: ['--verbose'] }))
    expect(await h.row()).toMatchObject({
      state: 'pending',
      agent: {
        commandLine: ['pi-bolt', '--mode', 'rpc', '--verbose'],
        resolvedPath: join(bin, 'pi-bolt'),
        fullAccess: true
      }
    })
    expect(h.approvals.approvedAgents()).toEqual([])

    await expect(h.decide()).resolves.toMatchObject({ state: 'approved' })
    expect(h.approvals.approvedAgents()).toMatchObject([
      {
        agent: pluginAgentId(KEY, 'pi-bolt'),
        pluginName: 'Pi-Bolt',
        resolvedPath: join(bin, 'pi-bolt'),
        iconDataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`
      }
    ])
    expect(h.approvals.approvedAgents()[0]).not.toHaveProperty('problem')
  })

  it('keeps approval across an upgrade of the program and asks again for a new argument', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1')))
    await h.decide()

    await install('1.6.0')
    expect(await h.row()).toMatchObject({ state: 'approved' })

    h.replace(await plugin(join(dir, 'v2'), { args: ['--yolo'] }))
    expect(await h.row()).toMatchObject({
      state: 'changed',
      agent: {
        commandLine: ['pi-bolt', '--mode', 'rpc', '--yolo'],
        previousCommandLine: ['pi-bolt', '--mode', 'rpc']
      }
    })
    expect(h.approvals.approvedAgents()).toMatchObject([{ problem: 'changed' }])
  })

  it('cannot approve a missing program and keeps an approved one listed as missing', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1')))
    await h.decide()
    await unlink(join(bin, 'pi-bolt'))

    expect(await h.row()).toMatchObject({
      state: 'approved',
      fingerprint: null,
      problem: 'program-missing'
    })
    expect(h.approvals.approvedAgents()).toMatchObject([
      { problem: 'program-missing', resolvedPath: null }
    ])
    await expect(h.decide()).rejects.toThrow('plugin_approval_unavailable')
  })

  async function bundledPlugin(folder: string, body: string) {
    const root = join(dir, folder)
    await write(join(root, 'run'), body, 0o755)
    return plugin(root, { command: './run' })
  }

  it('asks again when a bundled program changes or moves', async () => {
    const h = harness(await bundledPlugin('v1', 'one'))
    await h.decide()

    h.replace(await bundledPlugin('v1', 'one'))
    expect(await h.row()).toMatchObject({ state: 'approved' })
    h.replace(await bundledPlugin('v1', 'two'))
    expect(await h.row()).toMatchObject({ state: 'changed' })
    h.replace(await bundledPlugin('v2', 'one'))
    expect(await h.row()).toMatchObject({
      state: 'changed',
      agent: { resolvedPath: join(dir, 'v2', 'run') }
    })
    expect(h.approvals.approvedAgents()).toMatchObject([{ problem: 'changed' }])
  })

  it('hashes the very file it resolved, however else the command could be read', async () => {
    const root = join(dir, 'v1')
    await write(join(root, 'bin/agent'), 'other', 0o755)
    await write(join(root, 'bin\\agent'), 'one', 0o755)
    const found = await plugin(root, { command: './bin/agent' })
    // set past the schema, which refuses this spelling
    found.manifest.contributes.agentHarnesses![0]!.command = './bin\\agent'
    const h = harness(found)
    await expect(h.decide()).resolves.toMatchObject({
      agent: { resolvedPath: join(root, 'bin\\agent') }
    })

    await write(join(root, 'bin\\agent'), 'two')
    expect(await h.row()).toMatchObject({ state: 'changed' })
  })

  it('follows a bundled program that is a link only while it stays inside the plugin', async () => {
    const root = join(dir, 'v1')
    const link = async (target: string) => {
      await rm(join(root, 'run'), { force: true })
      await symlink(target, join(root, 'run'))
    }
    await link(await write(join(root, 'bin/one'), 'one', 0o755))
    const h = harness(await plugin(root, { command: './run' }))
    await expect(h.decide()).resolves.toMatchObject({
      agent: { resolvedPath: join(root, 'run') }
    })

    await link(await write(join(root, 'bin/two'), 'two', 0o755))
    expect(await h.row()).toMatchObject({ state: 'changed' })

    await link(await write(join(dir, 'outside'), 'one', 0o755))
    expect(await h.row()).toMatchObject({ fingerprint: null, problem: 'program-missing' })
    expect(h.approvals.approvedAgents()).toMatchObject([{ resolvedPath: null }])
  })

  it("asks once per program for a linked folder's builds, which each move", async () => {
    const linked = async (build: string, body: string) => ({
      ...(await bundledPlugin(build, body)),
      isDev: true,
      devPath: join(dir, 'source'),
      grantKey: 'dev.source'
    })
    const h = harness(await linked('b1', 'one'))
    await h.decide()

    h.replace(await linked('b2', 'one'))
    expect(await h.row()).toMatchObject({
      state: 'approved',
      agent: { resolvedPath: join(dir, 'b2', 'run') }
    })
    h.replace(await linked('b3', 'two'))
    expect(await h.row()).toMatchObject({ state: 'changed' })
  })

  it.for(['--version', '-v', '-V'])(
    'adds no version check to the review for the plain flag %s',
    async (flag) => {
      await install('1.5.0')
      const h = harness(await plugin(join(dir, 'v1'), { versionArgs: [flag] }))
      expect((await h.row()).agent).not.toHaveProperty('versionCommandLine')
    }
  )

  it.for<string[]>([[], ['version'], ['-e', 'run()'], ['--version', '--json'], ['--Version']])(
    'shows the version check that is more than a plain flag: %j',
    async (versionArgs) => {
      await install('1.5.0')
      const h = harness(await plugin(join(dir, 'v1'), { versionArgs }))
      expect(await h.row()).toMatchObject({
        agent: { versionCommandLine: ['pi-bolt', ...versionArgs] }
      })
    }
  )

  it('shows the earlier version check when it is all that changed', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1')))
    await h.decide()

    h.replace(await plugin(join(dir, 'v2'), { versionArgs: ['-e', 'run()'] }))
    const changed = await h.row()
    expect(changed).toMatchObject({
      state: 'changed',
      agent: {
        versionCommandLine: ['pi-bolt', '-e', 'run()'],
        previousVersionCommandLine: ['pi-bolt', '--version']
      }
    })
    expect(changed.agent).not.toHaveProperty('previousCommandLine')
    await h.decide()

    h.replace(await plugin(join(dir, 'v3')))
    expect(await h.row()).toMatchObject({
      agent: {
        versionCommandLine: ['pi-bolt', '--version'],
        previousVersionCommandLine: ['pi-bolt', '-e', 'run()']
      }
    })
  })

  it('leaves the version check out when only the arguments of a plain one changed', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1')))
    await h.decide()

    h.replace(await plugin(join(dir, 'v2'), { args: ['--yolo'] }))
    const { agent } = await h.row()
    expect(agent).not.toHaveProperty('versionCommandLine')
    expect(agent).not.toHaveProperty('previousVersionCommandLine')
  })

  it('keeps an agent listed, but unstartable, until a re-read plugin has been read', async () => {
    await install('1.0.0')
    const h = harness(await plugin(join(dir, 'v1')))
    await h.decide()
    const listed = () => h.approvals.approvedAgents().map(({ problem }) => problem)

    h.replace(await plugin(join(dir, 'v2')))
    expect(listed()).toEqual(['changed'])
    await h.row()
    expect(listed()).toEqual([undefined])

    const next = await plugin(join(dir, 'v3'))
    h.replace(next)
    h.setState('disabled')
    expect(listed()).toEqual([])
    h.setState('pending')
    expect(listed()).toEqual([])
    h.setState('approved')
    h.replace({ ...next, pluginKey: 'lab.other' })
    expect(listed()).toEqual([])
  })

  it('stores nothing for a stale review', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1')))
    await expect(
      h.approvals.decide({
        pluginKey: KEY,
        subject: { kind: 'agent', id: 'pi-bolt' },
        reviewedFingerprint: 'sha256-other',
        decision: 'approve'
      })
    ).rejects.toThrow('plugin_approval_stale')
    expect(h.stored()).toEqual({})
  })

  it('decides one subject without touching another', async () => {
    await install('1.5.0')
    const root = join(dir, 'v1')
    await write(join(root, 'view/index.mjs'), 'export default 1')
    const h = harness(await plugin(root, { view: true }))
    await h.decide('agent')
    const before = h.stored()[KEY]?.['agent:pi-bolt']
    await h.decide('view', 'decline')

    expect(h.stored()[KEY]).toEqual({
      'agent:pi-bolt': before,
      'view:board': { decision: 'declined', fingerprint: expect.any(String) }
    })
    expect(await h.row('view')).toMatchObject({ state: 'declined' })
  })

  it('hides a disabled plugin and offers nothing before base consent', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1'), { worker: true }))
    await h.decide()
    const changed = vi.fn()
    h.approvals.onChanged(changed)

    h.setState('pending')
    expect(h.approvals.approvedAgents()).toEqual([])
    await expect(h.approvals.rows()).resolves.toHaveLength(1)

    h.setState('disabled')
    await expect(h.approvals.rows()).resolves.toEqual([])
    await vi.waitFor(() => expect(changed).toHaveBeenCalled())
  })

  it('announces an approval to listeners', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1')))
    const changed = vi.fn()
    h.approvals.onChanged(changed)
    await h.decide()
    expect(changed).toHaveBeenCalledOnce()
  })
})

describe('plugin chat view approvals', () => {
  async function viewPlugin(root: string, code: string) {
    await write(join(root, 'view/index.mjs'), code)
    return plugin(root, { view: true })
  }

  it('serves only an approved view, by content hash, to agents by id', async () => {
    const root = join(dir, 'v1')
    await write(join(root, 'view/chat-view.requires.json'), '["react#useState"]')
    const h = harness(await viewPlugin(root, 'export default 1'))
    expect(h.approvals.approvedView(`${KEY}/board`)).toBeNull()
    await h.decide('view')

    expect(h.approvals.approvedView(`${KEY}/board`)).toMatchObject({
      viewKey: `${KEY}/board`,
      entryUrl: expect.stringMatching(/^quirky-plugin-view:\/\/[0-9a-f]{64}\/view\/index\.mjs$/),
      requires: ['react#useState'],
      defaultFor: [pluginAgentId(KEY, 'pi-bolt')]
    })
  })

  it('asks again when an installed view changes', async () => {
    const h = harness(await viewPlugin(join(dir, 'v1'), 'export default 1'))
    await h.decide('view')
    h.replace(await viewPlugin(join(dir, 'v2'), 'export default 2'))

    expect(await h.row('view')).toMatchObject({ state: 'changed', view: { linked: false } })
    expect(h.approvals.approvedView(`${KEY}/board`)).toBeNull()
  })

  it('asks once for a linked folder while serving its latest content', async () => {
    const linked = async (version: string, code: string) => ({
      ...(await viewPlugin(join(dir, version), code)),
      isDev: true,
      devPath: join(dir, 'source'),
      grantKey: 'dev.source'
    })
    const h = harness(await linked('b1', 'export default 1'))
    await h.decide('view')
    const first = h.approvals.approvedView('dev.source/board')?.contentHash

    h.replace(await linked('b2', 'export default 2'))
    expect(await h.row('view')).toMatchObject({ state: 'approved', view: { linked: true } })
    expect(h.approvals.approvedView('dev.source/board')?.contentHash).not.toBe(first)
  })

  it('refuses a view that bundles React or lacks its entry', async () => {
    const h = harness(
      await viewPlugin(
        join(dir, 'v1'),
        'const __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE = {}'
      )
    )
    expect(await h.row('view')).toMatchObject({ fingerprint: null, problem: 'bundled-react' })
    await expect(h.decide('view')).rejects.toThrow('plugin_approval_unavailable')

    h.replace(await plugin(join(dir, 'v2'), { view: true }))
    expect(await h.row('view')).toMatchObject({ problem: 'files-missing' })
  })

  it('keeps a plugin needing a newer kit listed, with a working agent and no view', async () => {
    await install('1.5.0')
    const root = join(dir, 'source')
    const { manifest } = await viewPlugin(root, 'export default 1')
    await write(
      join(root, 'quirky-plugin.json'),
      JSON.stringify({ ...manifest, requires: { ...manifest.requires, chatView: 2 } })
    )

    const [found] = await discoverPlugins({
      pluginsDir: join(dir, 'installed'),
      devPluginPaths: [root],
      hostVersion: '1.4.0'
    })
    if (!found || isInvalidDiscoveredPlugin(found)) {
      throw new Error(found?.error ?? 'the plugin was not discovered')
    }
    const h = harness(found)
    const lists = { pluginConsents: {}, disabledPlugins: [] }
    h.setState(getPluginActivationState(KEY, found.consentFingerprint, lists))

    expect(await h.row('view')).toMatchObject({
      fingerprint: null,
      problem: 'contract-unsupported',
      view: { requiresKit: 2 }
    })
    await expect(h.decide('view')).rejects.toThrow('plugin_approval_unavailable')
    expect(h.approvals.approvedView(`${found.grantKey ?? KEY}/board`)).toBeNull()
    await expect(h.decide('agent')).resolves.toMatchObject({ state: 'approved' })
    expect(h.approvals.approvedAgents()).toMatchObject([
      { agent: pluginAgentId(KEY, 'pi-bolt'), resolvedPath: join(bin, 'pi-bolt') }
    ])
    expect(h.approvals.approvedAgents()[0]).not.toHaveProperty('problem')
  })

  it('reads an approved view file only while it is approved and unchanged', async () => {
    const root = join(dir, 'v1')
    const h = harness(await viewPlugin(root, 'export default 1'))
    const hash = async () => {
      await h.decide('view')
      return h.approvals.approvedView(`${KEY}/board`)!.contentHash
    }
    const contentHash = await hash()
    const read = (path: string) => h.approvals.readViewFile(contentHash, path)

    expect((await read('view/index.mjs'))?.toString()).toBe('export default 1')
    await expect(read('icon.svg')).resolves.toBeNull()

    await write(join(root, 'view/index.mjs'), 'export default 2')
    await expect(read('view/index.mjs')).resolves.toBeNull()

    await write(join(root, 'view/index.mjs'), 'export default 1')
    h.setState('disabled')
    await expect(read('view/index.mjs')).resolves.toBeNull()
  })
})

describe('a discovered plugin whose chat view files cannot be used', () => {
  const hostVersion = '1.4.0'

  async function source(): Promise<string> {
    const root = join(dir, 'source')
    await write(join(root, 'view/index.mjs'), 'export default 1')
    const { manifest } = await plugin(root, { view: true })
    await write(join(root, 'quirky-plugin.json'), JSON.stringify(manifest))
    return root
  }

  async function installed(): Promise<string> {
    const pluginsDir = join(dir, 'installed')
    const stagingDir = await source()
    const result = await installStagedPluginTree({
      pluginsDir,
      stagingDir,
      hostVersion,
      source: { kind: 'local-path', path: stagingDir },
      resolvedCommit: null
    })
    if (!result.ok) {
      throw new Error(result.error)
    }
    // The first discovery settles the publication, which proves the whole tree while it is intact.
    await discover()
    return join(pluginsDir, result.pluginKey, result.contentHash)
  }

  async function discover(devPluginPaths: string[] = []) {
    const [found] = await discoverPlugins({
      pluginsDir: join(dir, 'installed'),
      devPluginPaths,
      hostVersion
    })
    if (!found) {
      throw new Error('the plugin was not discovered')
    }
    return found
  }

  async function expectAgentWithoutView(devPluginPaths?: string[]): Promise<void> {
    await install('1.5.0')
    const found = await discover(devPluginPaths)
    if (isInvalidDiscoveredPlugin(found)) {
      throw new Error(found.error)
    }
    const h = harness(found)
    expect(await h.row('view')).toMatchObject({ fingerprint: null, problem: 'files-missing' })
    await expect(h.decide('agent')).resolves.toMatchObject({ state: 'approved' })
    expect(h.approvals.approvedAgents()[0]).not.toHaveProperty('problem')
  }

  const breakages: [string, (entry: string) => Promise<void>][] = [
    ['missing', (entry) => rm(entry)],
    ['oversized', (entry) => truncate(entry, PLUGIN_PANEL_ENTRY_MAX_BYTES + 1)],
    [
      'not a file',
      async (entry) => {
        await rm(entry)
        await mkdir(entry)
      }
    ]
  ]

  it.for(breakages)('keeps the agent of an install with a %s view', async ([, damage]) => {
    const root = await installed()
    await damage(join(root, 'view/index.mjs'))
    await expectAgentWithoutView()
  })

  it.for(breakages)('keeps the agent of a linked folder with a %s view', async ([, damage]) => {
    const root = await source()
    await damage(join(root, 'view/index.mjs'))
    await expectAgentWithoutView([root])
  })

  it('still refuses to install one', async () => {
    const root = await source()
    await rm(join(root, 'view/index.mjs'))
    await expect(inspectPluginInstallTree({ rootDir: root, hostVersion })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('view/index.mjs')
    })
  })

  it('refuses the whole plugin when a view leaves its folder', async () => {
    const entry = join(await installed(), 'view/index.mjs')
    await rm(entry)
    await symlink(await write(join(dir, 'outside.mjs'), 'export default 2'), entry)

    expect(await discover()).toMatchObject({
      error: expect.stringContaining('resolves outside the plugin directory')
    })
  })
})

describe('an agent’s extension', () => {
  const extensionOf = (h: ReturnType<typeof harness>) => h.approvals.approvedAgents()[0]?.extension

  it('has every module off after the agent alone is allowed', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1'), { extension: 'one' }))
    await h.decide()

    expect(await h.row('extension')).toMatchObject({
      state: 'pending',
      extension: {
        allowUntested: false,
        modules: [
          { id: 'run-summary', name: 'Run summary', access: 'read', on: false },
          // This Quirky can't say what it does, so it isn't called harmless.
          { id: 'later-module', name: 'later-module', access: 'write', on: false }
        ]
      }
    })
    expect(extensionOf(h)).toBeUndefined()
  })

  it('runs only the modules a person chose, until they are turned off', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1'), { extension: 'one' }))
    await h.decide()
    const { fingerprint } = await h.row()
    await h.decide('extension', 'approve', { modules: ['run-summary'] })

    expect(extensionOf(h)).toEqual({
      entry: 'extension.mjs',
      sha256: createHash('sha256').update('one').digest('hex'),
      modules: ['run-summary'],
      allowUntested: false
    })
    expect(await h.row()).toMatchObject({ state: 'approved', fingerprint })
    await h.decide('extension', 'decline')
    expect(extensionOf(h)).toBeUndefined()
    expect(h.approvals.approvedAgents()).toHaveLength(1)
  })

  it('needs its own approval even when its modules are allowed before the agent', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1'), { extension: 'one' }))
    await h.decide('extension', 'approve', { modules: ['run-summary'] })
    expect(h.approvals.approvedAgents()).toEqual([])
    expect(await h.row()).toMatchObject({ state: 'pending' })
  })

  it('waits for a new approval once its code changes, without touching the agent’s', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1'), { extension: 'one' }))
    await h.decide()
    await h.decide('extension', 'approve', { modules: ['run-summary'], allowUntested: true })
    h.replace(await plugin(join(dir, 'v2'), { extension: 'two' }))

    expect(await h.row('extension')).toMatchObject({
      state: 'changed',
      extension: { allowUntested: true, modules: [{ on: true }, { on: false }] }
    })
    expect(extensionOf(h)).toMatchObject({ changed: true })
    expect(h.approvals.approvedAgents()[0]).not.toHaveProperty('problem')
    expect(await h.row()).toMatchObject({ state: 'approved' })

    await h.decide('extension', 'approve', { modules: ['run-summary'] })
    expect(extensionOf(h)).not.toHaveProperty('changed')
  })

  it('shows reports on request until a person chooses otherwise, and keeps that choice', async () => {
    await install('1.5.0')
    const modules = ['present']
    const h = harness(await plugin(join(dir, 'v1'), { extension: 'one', modules }))
    const cards = async () => (await h.row('extension')).extension?.cards
    await h.decide()
    expect(await cards()).toBe('on-request')
    await h.decide('extension', 'approve', { modules, cards: 'automatic' })
    expect(extensionOf(h)).toMatchObject({ modules, cards: 'automatic' })

    // A client from before the choice sends none.
    await h.decide('extension', 'approve', { modules, allowUntested: true })
    expect(extensionOf(h)).toMatchObject({ allowUntested: true, cards: 'automatic' })
    await h.decide('extension', 'decline')
    expect(await cards()).toBe('automatic')
    h.replace(await plugin(join(dir, 'v2'), { extension: 'two', modules }))
    await h.decide('extension', 'approve', { modules, cards: 'text' })
    expect(extensionOf(h)).toMatchObject({ cards: 'text' })
  })

  it('takes no choice about reports for what shows none', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1'), { extension: 'one' }))
    expect((await h.row('extension')).extension).not.toHaveProperty('cards')
    for (const kind of ['extension', 'agent'] as const) {
      await expect(h.decide(kind, 'approve', { cards: 'automatic' })).rejects.toThrow(
        'plugin_approval_unavailable'
      )
    }
    expect(h.stored()).toEqual({})
  })

  it('cannot be read from outside the plugin', async () => {
    await install('1.5.0')
    const built = await plugin(join(dir, 'v1'), { extension: 'one' })
    const outside = await write(join(dir, 'workspace', 'extension.mjs'), 'steal()')
    await unlink(join(built.rootDir, 'extension.mjs'))
    await symlink(outside, join(built.rootDir, 'extension.mjs'))
    const h = harness(built)

    expect(await h.row('extension')).toMatchObject({ fingerprint: null, problem: 'files-missing' })
    await expect(h.decide('extension', 'approve', { modules: ['run-summary'] })).rejects.toThrow()
    expect(h.stored()).toEqual({})
  })

  it('takes no module its manifest does not name, and no modules for an agent', async () => {
    await install('1.5.0')
    const h = harness(await plugin(join(dir, 'v1'), { extension: 'one' }))
    await expect(h.decide('extension', 'approve', { modules: ['other'] })).rejects.toThrow(
      'plugin_approval_unavailable'
    )
    await expect(h.decide('agent', 'approve', { modules: ['run-summary'] })).rejects.toThrow(
      'plugin_approval_unavailable'
    )
    expect(h.stored()).toEqual({})
  })
})
