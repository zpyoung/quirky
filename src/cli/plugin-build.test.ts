import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcess } from '@quirky/process-host'
import { PluginWorkflows } from '../main/plugins/plugin-workflows'
import { PluginWorkflowClient } from '../main/plugins/plugin-workflow-client'
import { PluginWorkflowStore } from '../main/plugins/plugin-workflow-store'
import { pluginManifestSchema } from '../shared/plugins/plugin-manifest'
import { expect, it, vi } from 'vitest'
import { buildPlugin, createPlugin, packPlugin, watchPlugin } from './plugin-build'
import { readPluginReady } from '../main/plugins/plugin-dev-build'
import { discoverPlugins, isInvalidDiscoveredPlugin } from '../main/plugins/plugin-discovery'
import { PluginContentVerifier } from '../main/plugins/plugin-content-integrity'
import { inspectPluginInstallTree } from '../main/plugins/plugin-install-staging'

async function authorProject(base: string, id: string) {
  const root = await createPlugin(base, id, 'lab')
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules', 'esbuild'), join(modules, 'esbuild'), 'dir')
  return root
}

it('packs Follow-ups and replays events using only its own SDK', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-follow-ups-'))
  try {
    const root = await authorProject(base, 'follow-ups')
    await cp(resolve('examples', 'plugins', 'follow-ups'), root, { recursive: true })
    const result = await buildPlugin(root, '2026.1212.0')
    expect((await readdir(result.path)).sort()).toEqual([
      'queue.html',
      'quirky-plugin.json',
      'worker.mjs'
    ])
    const suite = await runProcess({
      program: process.execPath,
      args: ['--test', 'test.mjs'],
      cwd: root,
      timeoutMs: 15000
    })
    expect(suite.code, suite.stderr + suite.stdout).toBe(0)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
it('resumes the built Follow-ups worker across a database reopen and observes one approved provider request', async () => {
  const base = await mkdtemp(join(tmpdir(), 'follow-up-restart-'))
  let db = new PluginWorkflowStore(base)
  let workflows: PluginWorkflows | undefined
  try {
    const root = await authorProject(base, 'follow-ups')
    await cp(resolve('examples', 'plugins', 'follow-ups'), root, { recursive: true })
    const result = await buildPlugin(root, '2026.1212.0')
    const manifest = pluginManifestSchema.parse(
      JSON.parse(await readFile(join(result.path, 'quirky-plugin.json'), 'utf8'))
    )
    const { preparePlugin } = await import(pathToFileURL(join(root, 'sdk', 'test.js')).href)
    const worker = await import(pathToFileURL(join(result.path, 'worker.mjs')).href)
    const prepare = () =>
      preparePlugin(
        worker.default,
        ['queue.list', 'queue.open', 'review.step', 'queue.panel'],
        ['agent.session.completed']
      )
    let invoke = await prepare()
    vi.stubEnv('QUIRKY_PLUGIN_LAUNCH_LIMIT', '1')
    vi.useFakeTimers()
    vi.spyOn(PluginWorkflowClient.prototype, 'call').mockImplementation(
      async (owner, method, input) => db.run(owner, method, input)
    )
    const key = 'lab.follow-ups'
    const project = 'project:repo:demo'
    const event = {
      session: 'finished',
      eventId: 'completion',
      projectId: project,
      cursor: 'cursor',
      completedAt: Date.now() - 65000
    }
    const start = vi.fn(async () => ({ session: 'review', state: 'running' }))
    let status: string | undefined
    const propose = vi.fn((params: { operationId: string }) => {
      expect(params.operationId).toBe('completion')
      status = 'pending'
    })
    const exportCall = vi.fn(async (command: string, input?: unknown, caller?: unknown) =>
      invoke(command, { ...context, invocation: caller }, input)
    )
    let context: Record<string, unknown>
    workflows = new PluginWorkflows(
      base,
      {
        completed: () => [event],
        start,
        message: async () => {
          throw new Error('unexpected message')
        },
        inspect: async () => ({
          session: 'review',
          state: 'completed',
          summary: 'Check the remaining task'
        })
      },
      async (_, command, params) => invoke(command, context, params),
      () => true,
      async (_, item) => invoke.emit('agent.session.completed', context, item),
      undefined,
      async () => ({
        commands: ['queue.list'],
        invokeCommand: exportCall,
        deliverEvent: vi.fn(),
        inFlightCount: () => 0,
        lastActivityAt: () => 0,
        dispose: async () => {},
        kill: vi.fn(),
        onExit: vi.fn()
      })
    )
    const host = workflows
    function activate(generation: string) {
      const plugin = {
        pluginKey: key,
        rootDir: result.path,
        manifest,
        projectId: 'scope:stable',
        projectScopes: [project, 'folder:other'],
        revision: result.hash,
        consentFingerprint: 'grant',
        contentHash: null,
        isDev: true,
        generation
      }
      host.reconcile([plugin])
      const call = host.bind(plugin)
      const route = (name: string) => (input: unknown) => call(name, input)
      context = {
        records: {
          get: route('records.get'),
          commit: route('records.commit'),
          list: route('records.list')
        },
        jobs: {
          verify: route('jobs.verify'),
          enqueue: route('jobs.enqueue'),
          checkpoint: route('jobs.checkpoint')
        },
        agents: { start: route('agents.start'), inspect: route('agents.inspect') },
        invocation: { kind: 'job', subject: 'test', projectKeys: [project] },
        requests: {
          send: ({
            name,
            projectKey,
            input
          }: {
            name: string
            projectKey: string
            input: { operationId: string }
          }) => {
            expect(projectKey).toBe(project)
            if (name === 'propose') {
              propose(input)
            }
            return {
              available: true,
              result: status
                ? { ok: true, value: { operationId: 'completion', status } }
                : { ok: false, code: 'not_found' }
            }
          }
        },
        panels: { publish: async () => {} }
      }
      return call
    }
    const old = activate('first')
    await vi.advanceTimersByTimeAsync(2000)
    expect(start).toHaveBeenCalledOnce()
    host.reconcile([])
    db.close()
    db = new PluginWorkflowStore(base)
    invoke = await prepare()
    activate('second')
    await expect(old('records.list', {})).rejects.toThrow('stale_generation')
    await vi.advanceTimersByTimeAsync(16000)
    expect(propose).toHaveBeenCalledOnce()
    status = 'applied'
    await vi.advanceTimersByTimeAsync(32000)
    expect(start).toHaveBeenCalledOnce()
    const read = (consumer: string) => host.callExport(key, project, consumer, 'reminders', 1, {})
    await expect(read('avatar')).resolves.toEqual([{ id: 'completion', status: 'applied' }])
    expect(exportCall).toHaveBeenCalledWith(
      'queue.list',
      {},
      { kind: 'avatar', subject: 'avatar', projectKeys: [project] }
    )
    await expect(
      host.callExport(key, 'folder:other', 'avatar', 'reminders', 1, {})
    ).resolves.toEqual([])
    await expect(
      host.callExport(key, 'folder:private', 'avatar', 'reminders', 1, {})
    ).rejects.toThrow('scope_denied')
    await expect(read('other')).rejects.toThrow('scope_denied')
    host.reconcile([])
    await expect(read('avatar')).rejects.toThrow('scope_denied')
  } finally {
    workflows?.close()
    db.close()
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await rm(base, { recursive: true, force: true })
  }
})

it('packs Run History with only the public SDK and queries quirky.pipelines v1 exports', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-history-'))
  try {
    const root = await authorProject(base, 'run-history')
    await cp(resolve('examples', 'plugins', 'run-history'), root, { recursive: true })
    const result = await buildPlugin(root, '2026.1212.0')
    expect((await readdir(result.path)).sort()).toEqual([
      'history.html',
      'quirky-plugin.json',
      'worker.mjs'
    ])
    const { preparePlugin } = await import(pathToFileURL(join(root, 'sdk', 'test.js')).href)
    const plugin = await import(pathToFileURL(join(result.path, 'worker.mjs')).href)
    const invoke = await preparePlugin(plugin.default, [
      'history.projects',
      'history.list',
      'history.get',
      'history.changes',
      'panel.list',
      'panel.get',
      'panel.changes',
      'panel.follow',
      'panel.stages',
      'panel.unfollow',
      'tools.dispatch',
      'provide.captures.resolve',
      'history.filter',
      'history.save'
    ])
    const requests: unknown[] = []
    const context = {
      invocation: { kind: 'desktop', subject: 'owner', projectKeys: ['project:p1'] },
      requests: {
        send: async (req: unknown) => {
          requests.push(req)
          return { available: true, result: { runs: [], cursor: null, coverage: 'complete' } }
        }
      }
    }
    await invoke('history.list', context, { projectKey: 'project:p1', cursor: 'next' })
    expect(requests).toEqual([
      {
        pluginKey: 'quirky.pipelines',
        name: 'runs.list',
        version: 1,
        projectKey: 'project:p1',
        input: { limit: 25, cursor: 'next' }
      }
    ])
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

it('packs workflow HTML and publishes panel-only edits as a new verified dev revision', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-workflow-panel-'))
  const hostVersion = '2026.1212.0'
  try {
    const root = await authorProject(base, 'check-in')
    const example = 'examples/plugins/check-in'
    const manifest = pluginManifestSchema.parse(
      JSON.parse(
        (await readFile(join(example, 'quirky-plugin.json'), 'utf8')).replace(
          '__FIRST_V2_HOST__',
          hostVersion
        )
      )
    )
    await writeFile(
      join(root, 'quirky-plugin.json'),
      JSON.stringify({
        ...manifest,
        workflowPanels: [{ workflowId: 'pulse', entry: 'workflow.html' }]
      })
    )
    await cp(join(example, 'src', 'worker.ts'), join(root, 'src', 'worker.ts'))
    const ui = join(root, 'src', 'ui')
    const script = join(ui, 'view.ts')
    await writeFile(join(ui, 'workflow.html'), '<main></main><!-- quirky:inline view.ts -->')
    await writeFile(script, "document.title = 'First version'")

    const release = await packPlugin(root, hostVersion)
    try {
      expect((await readdir(release.path)).sort()).toEqual([
        'quirky-plugin.json',
        'worker.mjs',
        'workflow.html'
      ])
      expect(await readFile(join(release.path, 'workflow.html'), 'utf8')).toContain('First version')
      expect(await inspectPluginInstallTree({ rootDir: release.path, hostVersion })).toMatchObject({
        ok: true,
        contentHash: release.hash
      })
    } finally {
      await rm(release.path, { recursive: true, force: true })
    }

    const discover = async () => {
      const [plugin] = await discoverPlugins({
        pluginsDir: join(base, 'installed'),
        devPluginPaths: [root],
        hostVersion
      })
      if (!plugin || isInvalidDiscoveredPlugin(plugin)) {
        throw new Error(plugin?.error ?? 'missing plugin')
      }
      return plugin
    }

    const first = await discover()
    const verifier = new PluginContentVerifier()
    expect(first.revision).toBe(release.hash)
    expect(await verifier.readWorkflowPanel(first, 'pulse')).toContain('First version')

    await writeFile(script, "document.title = 'Second version'")
    await buildPlugin(root, hostVersion)
    const second = await discover()
    expect(second.revision).not.toBe(first.revision)
    expect(second.runtimeRevision).toBe(first.runtimeRevision)
    expect(second.consentFingerprint).toBe(first.consentFingerprint)
    expect(await verifier.readWorkflowPanel(second, 'pulse')).toContain('Second version')

    await writeFile(join(first.rootDir, 'workflow.html'), '<p>unverified replacement</p>')
    await expect(verifier.readWorkflowPanel(first, 'pulse')).rejects.toThrow(
      'artifact hash mismatch'
    )
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

it('builds a standalone scaffold and leaves its last complete marker intact after an error', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-author-'))
  const hostVersion = '2026.1212.0'
  try {
    const root = await authorProject(base, 'example')
    const ui = join(root, 'src', 'ui')
    await writeFile(
      join(ui, 'home.html'),
      '<!-- quirky:inline theme.css --><p id="out"></p><!-- quirky:inline view.ts -->'
    )
    const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
    expect(lock.packages[''].name).toBe('example')
    expect(lock.packages['node_modules/esbuild'].integrity).toMatch(/^sha512-/)
    await writeFile(
      join(ui, 'view.ts'),
      "import {invoke} from '@quirky/plugin-sdk/panel'; void invoke('hello')"
    )
    const release = await packPlugin(root, hostVersion)
    try {
      expect(release.path.startsWith(root)).toBe(false)
      const html = await readFile(join(release.path, 'home.html'), 'utf8')
      expect(html).toContain('var(--ring)')
      expect(html).not.toContain('@import')
      expect(html).toContain('window.quirky.commands.invoke')
      expect(html).not.toContain('quirky:inline')
    } finally {
      await rm(release.path, { recursive: true, force: true })
    }
    const result = await buildPlugin(root, hostVersion)
    expect(result.hash).toBe(release.hash)
    expect((await readdir(result.path)).sort()).toEqual([
      'home.html',
      'quirky-plugin.json',
      'worker.mjs'
    ])
    expect(await inspectPluginInstallTree({ rootDir: result.path, hostVersion })).toMatchObject({
      ok: true,
      contentHash: result.hash,
      pluginKey: 'lab.example'
    })
    const { preparePlugin } = await import(pathToFileURL(join(root, 'sdk', 'test.js')).href)
    const plugin = await import(pathToFileURL(join(result.path, 'worker.mjs')).href)
    const invoke = await preparePlugin(plugin.default, ['hello'])
    expect(await invoke('hello', {})).toBe('Hello from lab.example')
    const worker = join(root, 'src', 'worker.ts')
    await writeFile(worker, 'export default {')
    await expect(buildPlugin(root, hostVersion)).rejects.toThrow()
    expect(await readPluginReady(root)).toMatchObject({ hash: result.hash })
    expect(await readFile(join(result.path, 'worker.mjs'), 'utf8')).toContain(
      'Hello from lab.example'
    )
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

function agentProject(root: string) {
  const put = async (path: string, content: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  const declare = (
    command: string,
    extra: { main?: string; icon?: string; extension?: string } = {}
  ) =>
    put(
      'quirky-plugin.json',
      JSON.stringify({
        manifestVersion: 1,
        pluginApi: 2,
        id: 'watched',
        publisher: 'lab',
        name: 'Watched',
        version: '1.0.0',
        engines: { quirky: '>=1.0.0' },
        ...(extra.main ? { main: extra.main } : {}),
        requires: { agentHarness: 1 },
        capabilities: [{ kind: 'agentHarness:run' }],
        contributes: {
          agentHarnesses: [
            {
              id: 'agent',
              title: 'Agent',
              ...(extra.icon ? { icon: extra.icon } : {}),
              driver: extra.extension ? 'pi-rpc' : 'acp',
              ...(extra.extension
                ? { extension: { entry: extra.extension, modules: ['run-summary'] } }
                : {}),
              command,
              args: [],
              version: { label: 'Agent', supported: '>=1.0.0' }
            }
          ]
        }
      })
    )
  return { put, declare }
}

it('gives a rebuild and its running copy a program made executable after the first build', async () => {
  const base = await mkdtemp(join(tmpdir(), 'quirky-mode-'))
  const root = join(base, 'source')
  const { put, declare } = agentProject(root)
  const executable = async (folder: string) =>
    ((await stat(join(folder, 'bin', 'agent'))).mode & 0o111) !== 0
  const running = async () => {
    const [plugin] = await discoverPlugins({
      pluginsDir: join(base, 'installed'),
      devPluginPaths: [root],
      hostVersion: '2026.1212.0'
    })
    if (!plugin || isInvalidDiscoveredPlugin(plugin)) {
      throw new Error(plugin?.error ?? 'missing plugin')
    }
    return plugin.rootDir
  }
  try {
    await declare('./bin/agent')
    await put('bin/agent', 'one')
    await chmod(join(root, 'bin', 'agent'), 0o644)
    const first = await buildPlugin(root, '2026.1212.0')
    expect(await executable(await running())).toBe(false)

    await chmod(join(root, 'bin', 'agent'), 0o755)
    const second = await buildPlugin(root, '2026.1212.0')
    expect(second.hash).toBe(first.hash)
    expect(await executable(second.path)).toBe(true)
    expect(await executable(await running())).toBe(true)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

it('bundles an agent’s extension, SDK included, into the one file Pi loads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-extension-'))
  const { put, declare } = agentProject(root)
  try {
    await declare('agent', { extension: 'extension/index.mjs' })
    await put(
      'src/extension/agent.ts',
      `import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
export default harnessExtension([])`
    )
    await cp(resolve('src/packages/plugin-sdk'), join(root, 'sdk'), { recursive: true })
    await mkdir(join(root, 'node_modules', '@quirky'), { recursive: true })
    await symlink(join(root, 'sdk'), join(root, 'node_modules', '@quirky', 'plugin-sdk'), 'dir')
    await symlink(resolve('node_modules', 'esbuild'), join(root, 'node_modules', 'esbuild'), 'dir')
    const built = await buildPlugin(root, '2026.1212.0')
    const entry = join(built.path, 'extension', 'index.mjs')

    expect(await readFile(entry, 'utf8')).not.toContain('@quirky/plugin-sdk')
    const extension = await import(pathToFileURL(entry).href)
    // Loaded by a Pi outside Quirky, it listens to nothing.
    const on = vi.fn()
    extension.default({ on })
    expect(on).not.toHaveBeenCalled()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('watches sources added to an agent-only project, through their removal and return', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-watch-src-'))
  const { put, declare } = agentProject(root)
  const rebuiltWith = (content: string) =>
    vi.waitFor(
      async () => {
        const marker = await readPluginReady(root)
        const worker = join(root, '.quirky', 'builds', marker!.hash, 'worker.mjs')
        expect(await readFile(worker, 'utf8')).toContain(content)
      },
      { timeout: 10_000, interval: 50 }
    )
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
  let stop = () => {}
  let watching: Promise<void> | undefined
  try {
    await declare('agent')
    await mkdir(join(root, 'node_modules'))
    await symlink(resolve('node_modules', 'esbuild'), join(root, 'node_modules', 'esbuild'), 'dir')
    watching = watchPlugin(root, '2026.1212.0', new Promise<void>((done) => (stop = done)))
    await vi.waitFor(() => expect(console.log).toHaveBeenCalled(), { timeout: 10_000 })

    await put('src/worker.ts', "export default 'added-source'")
    await declare('agent', { main: 'worker.mjs' })
    await rebuiltWith('added-source')
    await put('src/worker.ts', "export default 'edited-source'")
    await rebuiltWith('edited-source')

    failed.mockClear()
    await rm(join(root, 'src'), { recursive: true })
    await vi.waitFor(() => expect(failed).toHaveBeenCalled(), { timeout: 10_000 })
    await put('src/worker.ts', "export default 'returned-source'")
    await rebuiltWith('returned-source')
    await put('src/worker.ts', "export default 'last-source'")
    await rebuiltWith('last-source')
  } finally {
    stop()
    await watching
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  }
})

it('rebuilds a project with no sources when a declared program or icon changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-watch-'))
  const project = agentProject(root)
  const { put } = project
  const declare = (command: string) => project.declare(command, { icon: 'art/icon.svg' })
  const built = async (path: string) => {
    const marker = await readPluginReady(root)
    return readFile(join(root, '.quirky', 'builds', marker!.hash, path), 'utf8')
  }
  const rebuiltWith = (path: string, content: string) =>
    vi.waitFor(async () => expect(await built(path)).toBe(content), {
      timeout: 10_000,
      interval: 50
    })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  let stop = () => {}
  let watching: Promise<void> | undefined
  try {
    await declare('./bin/agent')
    await put('bin/agent', 'one')
    await put('art/icon.svg', '<svg/>')
    watching = watchPlugin(root, '2026.1212.0', new Promise<void>((done) => (stop = done)))
    await rebuiltWith('bin/agent', 'one')

    await put('bin/agent', 'two')
    await rebuiltWith('bin/agent', 'two')
    await put('art/icon.svg', '<svg id="next"/>')
    await rebuiltWith('art/icon.svg', '<svg id="next"/>')

    // Declared before it exists, so its arrival is what completes the build.
    await declare('./tools/next/agent')
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled(), { timeout: 10_000 })
    await put('tools/next/agent', 'three')
    await rebuiltWith('tools/next/agent', 'three')
    await put('tools/next/agent', 'four')
    await rebuiltWith('tools/next/agent', 'four')
  } finally {
    stop()
    await watching
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  }
})
