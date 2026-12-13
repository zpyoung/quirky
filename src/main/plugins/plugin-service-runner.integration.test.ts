import { allocateFreeLoopbackPort } from './plugin-service-readiness'
import { parsePluginManifest } from '../../shared/plugins/plugin-manifest'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import {
  discoverPlugins,
  isInvalidDiscoveredPlugin,
  type ValidDiscoveredPlugin
} from './plugin-discovery'
import { PluginServiceController } from './plugin-service-controller'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { PluginServiceContribution } from '../../shared/plugins/plugin-service-manifest'
import { supervisedPosixLaunch } from '../provider-process/provider-process-supervisor'
import { PluginServicePidLedger } from './plugin-service-pid-ledger'
import { proxyServiceFetch } from './plugin-service-proxy'
import { PluginServiceRunner } from './plugin-service-runner'

// Writes its pid and its grandchild's pid, then serves 200 on /health only when the token header matches.
const SERVICE_SCRIPT = String.raw`
  const http = require('node:http'), fs = require('node:fs'), cp = require('node:child_process')
  const path = require('node:path')
  const dir = process.env.QUIRKY_PLUGIN_DATA_DIR
  if (process.argv[1] === 'crash-once') {
    const marker = path.join(dir, 'crashed')
    if (!fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); process.exit(1) }
  }
  const grandchild = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 100000)'], { stdio: 'ignore' })
  fs.writeFileSync(path.join(dir, 'pids.json'), JSON.stringify({ service: process.pid, grandchild: grandchild.pid }))
  http.createServer((req, res) => {
    if (req.headers['x-quirky-service-token'] !== process.env.QUIRKY_SERVICE_TOKEN) { res.writeHead(403).end(); return }
    res.end('ok')
  }).listen(Number(process.env.PORT), '127.0.0.1')
`

// Stands in for Quirky: owns the supervisor, and a holder keeps the supervisor's stdin open so only the owner watch can stop it.
const OWNER_SCRIPT = String.raw`
  const { spawn } = require('node:child_process')
  const spec = JSON.parse(Buffer.from(process.env.QUIRKY_PROVIDER_SUPERVISOR_SPEC, 'base64').toString())
  spec.ownerPid = process.pid
  const supervisor = spawn(process.execPath, JSON.parse(process.env.QUIRKY_TEST_SUPERVISOR_ARGS), {
    env: { ...process.env, QUIRKY_PROVIDER_SUPERVISOR_SPEC: Buffer.from(JSON.stringify(spec)).toString('base64') },
    stdio: ['pipe', 'ignore', 'ignore'],
    detached: true
  })
  const holder = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
    stdio: ['ignore', supervisor.stdin, 'ignore']
  })
  process.stdout.write(JSON.stringify({ supervisor: supervisor.pid, holder: holder.pid }) + '\n')
  setInterval(() => {}, 60000)
`

const IDLE_SCRIPT = 'setInterval(() => {}, 100000)'
const PLUGIN_KEY = 'acme.hub'

const tempDirs: string[] = []
const recordedPids = new Set<number>()

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-service-'))
  tempDirs.push(dir)
  return dir
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('condition not met in time')
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

function readServicePids(dataDir: string): { service: number; grandchild: number } {
  const parsed: unknown = JSON.parse(readFileSync(join(dataDir, 'pids.json'), 'utf8'))
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'service' in parsed &&
    'grandchild' in parsed &&
    typeof parsed.service === 'number' &&
    typeof parsed.grandchild === 'number'
  ) {
    recordedPids.add(parsed.service)
    recordedPids.add(parsed.grandchild)
    return { service: parsed.service, grandchild: parsed.grandchild }
  }
  throw new Error('unexpected pids file')
}

function createRunner(mode: string): {
  runner: PluginServiceRunner
  dataDir: string
  ledger: PluginServicePidLedger
  pluginsDataDir: string
} {
  const pluginsDataDir = tempDir()
  const dataDir = join(pluginsDataDir, PLUGIN_KEY)
  mkdirSync(dataDir, { recursive: true })
  const ledger = new PluginServicePidLedger(pluginsDataDir, { log: () => undefined })
  const service: PluginServiceContribution = {
    id: 'hub',
    command: process.execPath,
    args: ['-e', SERVICE_SCRIPT, mode],
    port: 'auto',
    start: 'startup',
    health: { path: '/health' },
    env: []
  }
  const runner = new PluginServiceRunner({
    pluginKey: PLUGIN_KEY,
    rootDir: dataDir,
    service,
    dataDir,
    resolveLoginShellEnv: async () => ({ PATH: '/usr/bin:/bin' }),
    readSecret: () => null,
    ledger,
    awaitSweep: async () => undefined,
    log: () => undefined,
    onChange: () => undefined,
    onStatus: () => undefined,
    onEvent: () => undefined
  })
  return { runner, dataDir, ledger, pluginsDataDir }
}

afterEach(() => {
  for (const pid of recordedPids) {
    if (alive(pid)) {
      process.kill(pid, 'SIGKILL')
    }
  }
  recordedPids.clear()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform !== 'darwin')('PluginServiceRunner with a real process', () => {
  it.each(['auto', 'fixed'])(
    'rolls back a failed %s service and publishes a healthy replacement',
    async (mode) => {
      const controller = new PluginServiceController({
        pluginsDataDir: tempDir(),
        resolveLoginShellEnv: async () => ({ PATH: '/usr/bin:/bin' }),
        log: () => undefined,
        publishPush: () => undefined,
        notifyServicesChanged: () => undefined
      })
      const port = mode === 'auto' ? 'auto' : await allocateFreeLoopbackPort()
      const pluginKey = 'acme.hub'
      async function build(code: string): Promise<ValidDiscoveredPlugin> {
        const rootDir = tempDir()
        const listenPort = port === 'auto' ? 'Number(process.env.PORT)' : String(port)
        await writeFile(
          join(rootDir, 'service.cjs'),
          code === 'bad'
            ? 'process.exit(1)'
            : `require('node:http').createServer((req,res)=>res.end('${code}:'+process.pid)).listen(${listenPort},'127.0.0.1')`
        )
        const manifest = parsePluginManifest({
          manifestVersion: 1,
          pluginApi: 2,
          publisher: 'acme',
          id: 'hub',
          name: 'Hub',
          version: '1.0.0',
          engines: { quirky: '>=1.0.0' },
          requires: { services: 1 },
          capabilities: [{ kind: 'service' }],
          contributes: {
            services: [
              {
                id: 'web',
                command: process.execPath,
                args: ['service.cjs'],
                port,
                prepareSafe: mode === 'auto',
                health: { path: '/health' }
              }
            ]
          }
        })
        if (!manifest.ok) {
          throw new Error(manifest.error)
        }
        return {
          pluginKey,
          manifest: manifest.manifest,
          isDev: true,
          generation: code,
          rootDir,
          consentFingerprint: 'approved',
          contentHash: null
        }
      }
      const read = async () => (await controller.fetch(pluginKey, 'web', '/health', undefined)).body
      const prepare = async (code: string) =>
        controller.prepare(await build(code), new AbortController().signal, () => true)
      try {
        await controller.reconcile([await build('first')])
        await waitFor(() => controller.snapshot(pluginKey)[0]?.state === 'running')
        const before = await read()
        await expect(prepare('bad')).rejects.toThrow('service_unavailable')
        expect(await read()).toMatch(/^first:/)
        const next = await prepare('next')
        if (port === 'auto') {
          expect(await read()).toBe(before)
        }
        next.publish()
        await next.discard()
        expect(await read()).toMatch(/^next:/)
        await waitFor(() => !alive(Number(before.split(':')[1])))
      } finally {
        await controller.dispose()
      }
    },
    45000
  )

  it('serves changed bytes at the same path without restarting an unchanged service', async () => {
    const roots = [tempDir(), tempDir()]
    const pluginsDir = tempDir()
    const controller = new PluginServiceController({
      pluginsDataDir: tempDir(),
      resolveLoginShellEnv: async () => ({ PATH: '/usr/bin:/bin' }),
      log: () => undefined,
      publishPush: () => undefined,
      notifyServicesChanged: () => undefined
    })
    const write = (root: string, value: string) =>
      writeFile(
        join(root, 'service.cjs'),
        `require('node:http').createServer((req,res)=>res.end('${value}:'+process.pid)).listen(Number(process.env.PORT),'127.0.0.1')`
      )
    for (const [index, root] of roots.entries()) {
      await write(root, 'one')
      await writeFile(
        join(root, 'quirky-plugin.json'),
        JSON.stringify({
          manifestVersion: 1,
          pluginApi: 1,
          publisher: 'acme',
          id: `hub${index}`,
          name: 'Hub',
          version: '1.0.0',
          engines: { quirky: '>=1.0.0' },
          capabilities: [{ kind: 'service' }],
          contributes: {
            services: [
              {
                id: 'hub',
                command: process.execPath,
                args: ['service.cjs'],
                port: 'auto',
                health: { path: '/health' }
              }
            ]
          }
        })
      )
    }
    const refresh = async () => {
      const plugins = await discoverPlugins({
        pluginsDir,
        devPluginPaths: roots,
        hostVersion: '1.4.0'
      })
      await controller.reconcile(
        plugins.filter((p): p is ValidDiscoveredPlugin => !isInvalidDiscoveredPlugin(p))
      )
      await waitFor(() =>
        roots.every((_, index) => controller.snapshot(`acme.hub${index}`)[0]?.state === 'running')
      )
    }
    const read = async (index: number) =>
      (await controller.fetch(`acme.hub${index}`, 'hub', '/health', undefined)).body
    try {
      await refresh()
      const before = await read(0)
      const control = await read(1)
      expect(before).toMatch(/^one:[0-9]+$/)
      await write(roots[0]!, 'two')
      await refresh()
      const after = await read(0)
      expect(after).toMatch(/^two:[0-9]+$/)
      expect(after.split(':')[1]).not.toBe(before.split(':')[1])
      await waitFor(() => !alive(Number(before.split(':')[1])))
      await refresh()
      expect(await read(0)).toBe(after)
      expect(await read(1)).toBe(control)
    } finally {
      await controller.dispose()
    }
  }, 30000)

  it('becomes running through health, serves the proxy, and stops the whole group', async () => {
    const { runner, dataDir, ledger } = createRunner('run')
    await runner.start()
    expect(runner.snapshot().state).toBe('running')
    const endpoint = runner.endpoint()
    expect(endpoint).not.toBeNull()
    const response = await proxyServiceFetch({ endpoint: endpoint!, path: '/health' })
    expect(response).toMatchObject({ status: 200, body: 'ok' })
    expect(ledger.read(PLUGIN_KEY)).toHaveLength(1)

    const pids = readServicePids(dataDir)
    expect(alive(pids.service)).toBe(true)
    expect(alive(pids.grandchild)).toBe(true)
    await runner.stop()

    expect(runner.snapshot().state).toBe('stopped')
    expect(alive(pids.service)).toBe(false)
    expect(alive(pids.grandchild)).toBe(false)
    expect(ledger.read(PLUGIN_KEY)).toEqual([])
  }, 30_000)

  it('restarts after a crash and keeps the failure count until ten healthy minutes', async () => {
    const { runner } = createRunner('crash-once')
    await runner.start()
    expect(runner.snapshot()).toMatchObject({ state: 'restarting', consecutiveFailures: 1 })
    expect(runner.snapshot().nextRetryAt).not.toBeNull()

    await waitFor(() => runner.snapshot().state === 'running')
    expect(runner.snapshot()).toMatchObject({ consecutiveFailures: 1, lastError: null })
    await runner.stop()
  }, 30_000)

  it('stops the service group when its owner is killed', async () => {
    const dataDir = tempDir()
    const launch = supervisedPosixLaunch(
      { command: process.execPath, args: ['-e', SERVICE_SCRIPT, 'run'], cwd: dataDir },
      {
        QUIRKY_PLUGIN_DATA_DIR: dataDir,
        QUIRKY_SERVICE_TOKEN: 'token',
        PORT: '0'
      },
      {}
    )
    const owner = spawn(process.execPath, ['-e', OWNER_SCRIPT], {
      env: { ...launch.env, QUIRKY_TEST_SUPERVISOR_ARGS: JSON.stringify(launch.args) },
      stdio: ['ignore', 'pipe', 'ignore']
    })
    recordedPids.add(owner.pid!)
    const ownedPids = await new Promise<{ supervisor: number; holder: number }>((resolve) => {
      owner.stdout.once('data', (chunk: Buffer) => resolve(JSON.parse(chunk.toString())))
    })
    recordedPids.add(ownedPids.supervisor)
    recordedPids.add(ownedPids.holder)
    await waitFor(() => existsSync(join(dataDir, 'pids.json')))
    const pids = readServicePids(dataDir)

    owner.kill('SIGKILL')

    await waitFor(() => !alive(pids.service) && !alive(pids.grandchild))
  }, 30_000)
})

describe.skipIf(process.platform !== 'darwin')('PluginServicePidLedger sweep', () => {
  function spawnIdle(): number {
    const child = spawn(process.execPath, ['-e', IDLE_SCRIPT], { detached: true, stdio: 'ignore' })
    child.unref()
    const pid = child.pid!
    recordedPids.add(pid)
    return pid
  }

  it('kills a group whose leader command line equals the record and spares near misses', async () => {
    const pluginsDataDir = tempDir()
    mkdirSync(join(pluginsDataDir, PLUGIN_KEY), { recursive: true })
    const ledger = new PluginServicePidLedger(pluginsDataDir, { log: () => undefined })
    const matching = spawnIdle()
    const differentArgs = spawnIdle()
    const suffixed = spawnIdle()
    const base = { supervisorPid: 1, resolvedCommand: process.execPath, startedAt: 0 }
    ledger.add(PLUGIN_KEY, {
      ...base,
      serviceId: 'match',
      servicePgid: matching,
      args: ['-e', IDLE_SCRIPT]
    })
    ledger.add(PLUGIN_KEY, {
      ...base,
      serviceId: 'different-args',
      servicePgid: differentArgs,
      args: ['-e', 'a different program']
    })
    // the recorded line is a strict prefix of the live command line
    ledger.add(PLUGIN_KEY, {
      ...base,
      serviceId: 'suffixed',
      servicePgid: suffixed,
      args: ['-e']
    })

    await new PluginServicePidLedger(pluginsDataDir, { log: () => undefined }).sweep()

    await waitFor(() => !alive(matching))
    expect(alive(differentArgs)).toBe(true)
    expect(alive(suffixed)).toBe(true)
    expect(ledger.read(PLUGIN_KEY)).toEqual([])
  }, 30_000)
})
