import type * as QuirkydBrowserProviderModule from './quirkyd-browser-provider'
import type { ProcessSpec } from '@quirky/process-host/process-spec'
import { existsSync } from 'node:fs'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type * as RunProcessModule from '@quirky/process-host'
import type * as FsPromisesModule from 'node:fs/promises'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/browser-command-contracts'
import { RuntimeBrowserPageRegistry } from '../runtime/runtime-browser-page-registry'
import { readRuntimeMetadataAsync } from '../runtime/runtime-metadata'

const { spawnProcessMock, lockedRemovalPaths } = vi.hoisted(() => ({
  spawnProcessMock:
    vi.fn<(spec: ProcessSpec) => ReturnType<typeof RunProcessModule.spawnProcess>>(),
  lockedRemovalPaths: new Set<string>()
}))

// Stands in for Windows, where the killed sidecar's helpers still hold its profile for a moment.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>()
  const rm: typeof actual.rm = async (path, options) => {
    if (lockedRemovalPaths.has(String(path))) {
      throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${String(path)}'`), {
        code: 'EBUSY'
      })
    }
    return actual.rm(path, options)
  }
  return { ...actual, rm, default: { ...actual, rm } }
})

// Why wrap rather than fake: the provider must still go through the real spawn
// path (argv/env handling, a real pid to signal); only the program is swapped
// for a stub that speaks the sidecar's serve protocol.
vi.mock('@quirky/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof RunProcessModule>()),
  spawnProcess: spawnProcessMock
}))

import {
  BROWSER_EXPECT_URL_RUNTIME_CAPABILITY,
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY
} from '../../shared/browser-runtime-capabilities'
import { BROWSER_SIDECAR_OWNER_ENV } from '../../shared/browser-sidecar-lifetime'
import { headlessServeOzonePlatformSwitches } from '../../shared/headless-serve-ozone-platform'
import { ElectronServeBrowserProcess } from './electron-serve-browser-process'
import { startQuirkydBrowserProvider } from './quirkyd-browser-startup'
import { resolveQuirkydBrowserProvider } from './quirkyd-browser-provider'
import {
  createRuntimeBrowserCommands,
  runtimeBrowserCommandsFactorySupportsEngineCapability,
  setRuntimeBrowserCommandsFactory
} from '../runtime/runtime-browser-commands-factory'

vi.mock('./quirkyd-browser-provider', () => ({ resolveQuirkydBrowserProvider: vi.fn() }))

vi.mock('electron', () => ({ app: { getPath: () => harnessRoot }, ipcMain: {} }))
vi.mock('../browser/browser-manager', () => ({ browserManager: {} }))
vi.mock('../browser/browser-cookie-import', () => ({
  detectInstalledBrowsers: () => [{ family: 'chrome', profiles: [], selectedProfile: 'Default' }],
  importCookiesFromBrowser: async () => ({ ok: true, summary: {} })
}))
import { browserSessionRegistry } from '../browser/browser-session-registry'
import { browserProfileRpcFixture } from '../runtime/browser/browser-profile-rpc-test-fixture'

const actual = await vi.importActual<typeof QuirkydBrowserProviderModule>(
  './quirkyd-browser-provider'
)

const FAKE_SIDECAR = join(import.meta.dirname, '__fixtures__', 'fake-quirkyd-electron-sidecar.cjs')
const INSTALLED_EXECUTABLE = join('/Applications', 'Quirky.app', 'Contents', 'MacOS', 'Quirky')

/** Every key the provider must strip so the sidecar cannot inherit quirkyd's own browser config. */
const AGENT_BROWSER_ENVIRONMENT_KEYS = [
  'AGENT_BROWSER_ARGS',
  'AGENT_BROWSER_AUTO_CONNECT',
  'AGENT_BROWSER_CDP',
  'AGENT_BROWSER_ENGINE',
  'AGENT_BROWSER_EXECUTABLE_PATH',
  'AGENT_BROWSER_HEADED',
  'AGENT_BROWSER_PROFILE',
  'AGENT_BROWSER_PROVIDER',
  'AGENT_BROWSER_SESSION',
  'AGENT_BROWSER_SESSION_NAME',
  'AGENT_BROWSER_STATE'
]

type SidecarRequest = { method: string; params: Record<string, unknown>; authToken: string | null }

const host: RuntimeBrowserCommandHost = {
  getRuntimeId: () => 'owner',
  getAgentBrowserBridge: () => null,
  // Why an id distinct from the selector: it proves the registry fences on the
  // resolved worktree id, not on whatever string the caller passed.
  resolveWorktreeSelector: async (selector) => ({ id: `id-${selector}` }),
  resolveBrowserWorkspace: async (selector) => ({ id: `id-${selector}` }),
  // Unused by the sidecar command paths under test; the daemon's real host is
  // QuirkyRuntimeService, which owns the client-hosted registries.
  resolveBrowserNetworkExecutionHost: () => {
    throw new Error('No browser network execution host')
  },
  getBrowserHostLeaseRegistry: () => {
    throw new Error('No browser host lease registry')
  },
  getRuntimeBrowserPageRegistry: () => {
    throw new Error('No runtime browser page registry')
  },
  getAuthoritativeWindow: () => {
    throw new Error('No renderer')
  },
  getAvailableAuthoritativeWindow: () => null,
  getOffscreenBrowserBackend: () => null
}

let harnessRoot: string
let logPath: string
let controlPath: string
let sidecarMode: string | undefined
let started: ElectronServeBrowserProcess[]

async function setControl(control: Record<string, unknown>): Promise<void> {
  await writeFile(controlPath, JSON.stringify(control))
}

async function sidecarRequests(): Promise<SidecarRequest[]> {
  const raw = await readFile(logPath, 'utf8')
  return raw
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as SidecarRequest)
}

async function browserRequests(): Promise<SidecarRequest[]> {
  return (await sidecarRequests()).filter((request) => request.method !== 'status.get')
}

async function startProvider(): Promise<ElectronServeBrowserProcess> {
  const processHandle = new ElectronServeBrowserProcess(INSTALLED_EXECUTABLE, harnessRoot)
  started.push(processHandle)
  await processHandle.start()
  return processHandle
}

function spawnedProfile(call: number): string {
  const spec: ProcessSpec = spawnProcessMock.mock.calls[call][0]
  return (spec.args ?? []).find((arg) => arg.startsWith('--user-data-dir='))!.slice(16)
}

async function sidecarPid(profile: string): Promise<number> {
  const metadata = await readRuntimeMetadataAsync(profile)
  if (!metadata) {
    throw new Error(`No runtime metadata in ${profile}`)
  }
  return metadata.pid
}

function spawnSpec(): ProcessSpec {
  return spawnProcessMock.mock.calls[0][0]
}

beforeEach(async () => {
  harnessRoot = await mkdtemp(join(tmpdir(), 'quirkyd-electron-harness-'))
  logPath = join(harnessRoot, 'requests.jsonl')
  controlPath = join(harnessRoot, 'control.json')
  sidecarMode = undefined
  started = []
  await writeFile(logPath, '')
  await setControl({})
  const actual = await vi.importActual<typeof RunProcessModule>('@quirky/process-host')
  spawnProcessMock.mockReset()
  spawnProcessMock.mockImplementation((spec: ProcessSpec) =>
    actual.spawnProcess({
      ...spec,
      program: process.execPath,
      args: [FAKE_SIDECAR, ...(spec.args ?? [])],
      env: {
        ...spec.env,
        QUIRKY_FAKE_SIDECAR_LOG: logPath,
        QUIRKY_FAKE_SIDECAR_CONTROL: controlPath,
        ...(sidecarMode ? { QUIRKY_FAKE_SIDECAR_MODE: sidecarMode } : {})
      }
    })
  )
})

afterEach(async () => {
  for (const processHandle of started) {
    await processHandle.stop()
  }
  setRuntimeBrowserCommandsFactory(null)
  vi.unstubAllEnvs()
  await rm(harnessRoot, { recursive: true, force: true })
})

describe('ElectronServeBrowserProcess start-up', () => {
  it('opens an owner IPC channel for automatic browser cleanup after parent loss', async () => {
    await startProvider()
    expect(spawnSpec().stdio).toEqual(['pipe', 'pipe', 'pipe', 'ipc'])
    expect(spawnSpec().serialization).toBe('json')
    expect(spawnSpec().env?.[BROWSER_SIDECAR_OWNER_ENV]).toBe('1')
  })

  it('does not launch when startup is already cancelled', async () => {
    const processHandle = new ElectronServeBrowserProcess(INSTALLED_EXECUTABLE, harnessRoot)
    started.push(processHandle)
    await expect(processHandle.start(AbortSignal.abort())).rejects.toThrow()
    expect(spawnProcessMock).not.toHaveBeenCalled()
  })

  it('cancels readiness polling and cleans up the unready sidecar', async () => {
    await setControl({ capabilities: [['runtime.v1']] })
    const controller = new AbortController()
    const processHandle = new ElectronServeBrowserProcess(INSTALLED_EXECUTABLE, harnessRoot)
    started.push(processHandle)
    const starting = processHandle.start(controller.signal)
    const outcome = starting.then(
      () => ({ rejected: false }),
      () => ({ rejected: true })
    )
    try {
      await vi.waitFor(async () => expect(await sidecarRequests()).not.toHaveLength(0), {
        timeout: 10_000
      })
    } finally {
      controller.abort()
      await outcome
    }
    expect(await outcome).toEqual({ rejected: true })
    expect(processHandle.isAvailable()).toBe(false)
    const userDataPath = (spawnSpec().args ?? [])
      .find((arg) => arg.startsWith('--user-data-dir='))!
      .slice('--user-data-dir='.length)
    const metadata = JSON.parse(await readFile(join(userDataPath, 'quirky-runtime.json'), 'utf8'))
    await processHandle.stop()
    expect(existsSync(userDataPath)).toBe(false)
    expect(() => process.kill(metadata.pid, 0)).toThrow()
  })

  it('launches the installed app in headless serve mode without quirkyd browser env', async () => {
    for (const key of AGENT_BROWSER_ENVIRONMENT_KEYS) {
      vi.stubEnv(key, `leaked-${key}`)
    }
    vi.stubEnv('QUIRKY_HARNESS_UNRELATED', 'preserved')
    for (const key of ['QUIRKY_E2E_USER_DATA_DIR', 'QUIRKY_USER_DATA', 'QUIRKY_USER_DATA_PATH']) {
      vi.stubEnv(key, harnessRoot)
    }
    const isolatedHome = join(harnessRoot, 'home')
    vi.stubEnv('QUIRKY_E2E_HOME_DIR', isolatedHome)
    vi.stubEnv('HOME', isolatedHome)
    vi.stubEnv('XDG_DATA_HOME', join(isolatedHome, 'data'))
    vi.stubEnv('XDG_STATE_HOME', join(isolatedHome, 'state'))

    const processHandle = await startProvider()

    const spec = spawnSpec()
    expect(spec.program).toBe(INSTALLED_EXECUTABLE)
    const args = [...(spec.args ?? [])]
    expect(args).toEqual(
      expect.arrayContaining([
        '--serve',
        '--serve-port',
        '--serve-json',
        '--serve-no-pairing',
        // The sidecar is a headless serve too, so on Linux it must not inherit Wayland.
        ...headlessServeOzonePlatformSwitches(process.platform)
      ])
    )
    const port = Number(args[args.indexOf('--serve-port') + 1])
    expect(Number.isInteger(port) && port > 0 && port < 65_536).toBe(true)
    const userDataArg = args.find((arg) => arg.startsWith('--user-data-dir='))
    expect(userDataArg).toBeDefined()
    for (const key of AGENT_BROWSER_ENVIRONMENT_KEYS) {
      expect(spec.env).not.toHaveProperty(key)
    }
    expect(spec.env?.QUIRKY_HARNESS_UNRELATED).toBe('preserved')
    for (const key of ['QUIRKY_USER_DATA', 'QUIRKY_USER_DATA_PATH']) {
      expect(spec.env).not.toHaveProperty(key)
    }
    expect(spec.env?.QUIRKY_E2E_USER_DATA_DIR).toBe(userDataArg?.slice('--user-data-dir='.length))
    expect(spec.env?.QUIRKY_E2E_HOME_DIR).toBe(isolatedHome)
    expect(spec.env?.HOME).toBe(isolatedHome)
    expect(spec.env?.XDG_DATA_HOME).toBe(join(isolatedHome, 'data'))
    expect(spec.env?.XDG_STATE_HOME).toBe(join(isolatedHome, 'state'))
    expect(args).toEqual(expect.arrayContaining(['--password-store=basic', '--use-mock-keychain']))
    expect(processHandle.isAvailable()).toBe(true)
  })

  it('marks the launch as the quirkyd sidecar so the installed app hands user opens on', async () => {
    await startProvider()

    expect(spawnSpec().env?.QUIRKY_QUIRKYD_SIDECAR).toBe('1')
  })

  it('keeps polling until the sidecar advertises browser.headless.v1', async () => {
    await setControl({
      capabilities: [['runtime.v1'], ['runtime.v1'], ['runtime.v1', 'browser.headless.v1']]
    })

    const processHandle = await startProvider()

    const statusCalls = (await sidecarRequests()).filter(
      (request) => request.method === 'status.get'
    )
    expect(statusCalls).toHaveLength(3)
    expect(processHandle.isAvailable()).toBe(true)
  })

  it('fails fast when the installed app exits before publishing runtime metadata', async () => {
    sidecarMode = 'exit-before-ready'
    const processHandle = new ElectronServeBrowserProcess(INSTALLED_EXECUTABLE, harnessRoot)
    started.push(processHandle)

    await expect(processHandle.start()).rejects.toThrow(/did not become ready/)
    expect(processHandle.isAvailable()).toBe(false)
  })

  it('removes the profile a killed quirkyd left behind on the next start', async () => {
    await startProvider()
    started.length = 0
    const leftover = spawnedProfile(0)
    process.kill(await sidecarPid(leftover), 'SIGKILL')

    await startProvider()

    expect(spawnedProfile(1)).not.toBe(leftover)
    expect(existsSync(leftover)).toBe(false)
  })

  it('stops a sidecar a crashed quirkyd left running before removing its profile', async () => {
    await startProvider()
    started.length = 0
    const orphanProfile = spawnedProfile(0)
    const orphanPid = await sidecarPid(orphanProfile)

    await startProvider()

    expect(() => process.kill(orphanPid, 0)).toThrow()
    expect(existsSync(orphanProfile)).toBe(false)
  })

  it('leaves a recorded pid alone when it cannot prove it is the sidecar', async () => {
    await startProvider()
    started.length = 0
    const orphanProfile = spawnedProfile(0)
    const metadataPath = join(orphanProfile, 'quirky-runtime.json')
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8'))
    const strangerPid = await sidecarPid(orphanProfile)
    try {
      // A dead endpoint stands in for a recycled pid that cannot answer with the sidecar's token.
      metadata.transports = [{ kind: 'unix', endpoint: join(harnessRoot, 'gone.sock') }]
      await writeFile(metadataPath, JSON.stringify(metadata))

      await startProvider()

      expect(() => process.kill(strangerPid, 0)).not.toThrow()
    } finally {
      process.kill(strangerPid, 'SIGKILL')
    }
  })

  it('never removes a recorded profile it does not privately own', async () => {
    const planted = await mkdtemp('/tmp/quirkyd-browser-')
    try {
      await chmod(planted, 0o755)
      await writeFile(join(planted, 'keep'), '')
      await writeFile(
        join(harnessRoot, 'browser-sidecar-profile.json'),
        JSON.stringify({ profilePath: planted })
      )

      await startProvider()

      expect(existsSync(join(planted, 'keep'))).toBe(true)
    } finally {
      await rm(planted, { recursive: true, force: true })
    }
  })

  it('stops the sidecar process and removes its user data directory', async () => {
    const processHandle = await startProvider()
    const userDataPath = (spawnSpec().args ?? [])
      .find((arg) => arg.startsWith('--user-data-dir='))!
      .slice('--user-data-dir='.length)
    const metadata = JSON.parse(
      await readFile(join(userDataPath, 'quirky-runtime.json'), 'utf8')
    ) as { pid: number }

    await processHandle.stop()

    expect(processHandle.isAvailable()).toBe(false)
    expect(existsSync(userDataPath)).toBe(false)
    expect(() => process.kill(metadata.pid, 0)).toThrow()
  })

  it('still stops cleanly when the sidecar profile stays locked after the process exits', async () => {
    const processHandle = await startProvider()
    const userDataPath = (spawnSpec().args ?? [])
      .find((arg) => arg.startsWith('--user-data-dir='))!
      .slice('--user-data-dir='.length)
    const metadata = JSON.parse(
      await readFile(join(userDataPath, 'quirky-runtime.json'), 'utf8')
    ) as { pid: number }
    lockedRemovalPaths.add(userDataPath)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    try {
      await expect(processHandle.stop()).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledWith(
        '[quirkyd] Electron browser sidecar data was not removed:',
        expect.objectContaining({ code: 'EBUSY' })
      )
      expect(() => process.kill(metadata.pid, 0)).toThrow()
    } finally {
      lockedRemovalPaths.delete(userDataPath)
      warn.mockRestore()
      await rm(userDataPath, { recursive: true, force: true })
    }
  })
})

describe('ElectronServeBrowserProcess command routing', () => {
  it('rejects commands before start and after stop', async () => {
    const processHandle = new ElectronServeBrowserProcess(INSTALLED_EXECUTABLE, harnessRoot)
    await expect(
      processHandle.createCommands(host).browserGoto({ url: 'https://example.test/' })
    ).rejects.toMatchObject({ code: 'browser_unavailable' })

    const runningHandle = await startProvider()
    const commands = runningHandle.createCommands(host)
    await runningHandle.stop()
    await expect(commands.browserGoto({ url: 'https://example.test/' })).rejects.toMatchObject({
      code: 'browser_unavailable'
    })
  })

  it('refuses screencast without reaching the sidecar', async () => {
    const processHandle = await startProvider()

    await expect(
      processHandle
        .createCommands(host)
        .browserScreencast({ worktree: 'wt-a', format: 'jpeg' }, { sendBinary: () => true })
    ).rejects.toMatchObject({ code: 'browser_screencast_unavailable' })
    expect(await browserRequests()).toEqual([])
  })

  it('forwards the sidecar auth token and strips the worktree selector from params', async () => {
    const commands = (await startProvider()).createCommands(host)

    const created = (await commands.browserTabCreate({ worktree: 'wt-a' })) as {
      browserPageId: string
    }
    await commands.browserGoto({ worktree: 'wt-a', url: 'https://example.test/' })

    const requests = await browserRequests()
    expect(requests.map((request) => request.method)).toEqual(['browser.tabCreate', 'browser.goto'])
    for (const request of requests) {
      expect(request.authToken).toBe('fake-sidecar-auth-token')
      expect(request.params).not.toHaveProperty('worktree')
    }
    // The active page is targeted implicitly once the worktree resolves.
    expect(requests[1].params.page).toBe(created.browserPageId)
  })

  it('leaves targetless methods untargeted and renumbers listed tabs per worktree', async () => {
    const commands = (await startProvider()).createCommands(host)
    const first = (await commands.browserTabCreate({ worktree: 'wt-a' })) as {
      browserPageId: string
    }
    const second = (await commands.browserTabCreate({ worktree: 'wt-a' })) as {
      browserPageId: string
    }
    await commands.browserTabCreate({ worktree: 'wt-b' })

    const listed = (await commands.browserTabList({ worktree: 'wt-a' })) as {
      tabs: { browserPageId: string; index: number }[]
    }

    expect(listed.tabs).toEqual([
      expect.objectContaining({ browserPageId: first.browserPageId, index: 0 }),
      expect.objectContaining({ browserPageId: second.browserPageId, index: 1 })
    ])
    const listRequest = (await browserRequests()).find(
      (request) => request.method === 'browser.tabList'
    )
    expect(listRequest?.params).not.toHaveProperty('page')
  })

  it('fences pages to the worktree that created them without calling the sidecar', async () => {
    const commands = (await startProvider()).createCommands(host)
    const created = (await commands.browserTabCreate({ worktree: 'wt-a' })) as {
      browserPageId: string
    }
    const before = (await browserRequests()).length

    await expect(
      commands.browserGoto({
        worktree: 'wt-b',
        page: created.browserPageId,
        url: 'https://example.test/'
      })
    ).rejects.toMatchObject({ code: 'browser_tab_not_found' })
    expect(await browserRequests()).toHaveLength(before)
  })

  it('routes browserTabCurrent to browser.tabShow for the active page', async () => {
    const commands = (await startProvider()).createCommands(host)
    const created = (await commands.browserTabCreate({ worktree: 'wt-a' })) as {
      browserPageId: string
    }

    await expect(commands.browserTabCurrent({ worktree: 'wt-a' })).resolves.toMatchObject({
      tab: { browserPageId: created.browserPageId, worktreeId: 'id-wt-a' }
    })

    const request = (await browserRequests()).at(-1)
    expect(request?.method).toBe('browser.tabShow')
    expect(request?.params.page).toBe(created.browserPageId)
  })

  it('re-creating a known page id is idempotent and issues no sidecar request', async () => {
    const commands = (await startProvider()).createCommands(host)
    const created = (await commands.browserTabCreate({ worktree: 'wt-a' })) as {
      browserPageId: string
    }
    const before = (await browserRequests()).length

    await expect(
      commands.browserTabCreate({ worktree: 'wt-a', page: created.browserPageId })
    ).resolves.toEqual({ browserPageId: created.browserPageId })
    expect(await browserRequests()).toHaveLength(before)
  })

  it('forgets a page the sidecar reports as closed', async () => {
    const commands = (await startProvider()).createCommands(host)
    await commands.browserTabCreate({ worktree: 'wt-a' })
    await setControl({
      errors: { 'browser.goto': { code: 'browser_tab_closed', message: 'Tab was closed.' } }
    })

    await expect(
      commands.browserGoto({ worktree: 'wt-a', url: 'https://example.test/' })
    ).rejects.toMatchObject({ code: 'browser_tab_closed' })

    await setControl({})
    await expect(commands.browserTabCurrent({ worktree: 'wt-a' })).rejects.toMatchObject({
      code: 'browser_no_tab'
    })
  })

  it('refuses --expect-url when the installed app would drop it, without reaching the sidecar', async () => {
    const commands = (await startProvider()).createCommands(host)

    await expect(
      commands.browserClick({ page: 'p', element: '@e1', expectUrl: 'https://example.test/a' })
    ).rejects.toMatchObject({ code: 'browser_expect_url_unsupported' })
    expect(await browserRequests()).toEqual([])
  })

  it('forwards --expect-url to a sidecar that enforces it and names the caller’s page', async () => {
    await setControl({
      capabilities: [['browser.headless.v1', BROWSER_EXPECT_URL_RUNTIME_CAPABILITY]]
    })
    const commands = (await startProvider()).createCommands(host)
    await commands.browserTabCreate({ worktree: 'wt-a', page: 'public-page' })
    const expectUrl = 'https://example.test/a'
    const sidecarPage = 'sidecar-1'
    await setControl({
      errors: {
        'browser.click': {
          code: 'browser_expected_url_mismatch',
          message: 'moved',
          data: {
            expectedUrl: expectUrl,
            actualUrl: 'https://example.test/b',
            browserPageId: sidecarPage,
            mayHaveStarted: false
          }
        }
      }
    })

    await expect(
      commands.browserClick({ page: 'public-page', element: '@e1', expectUrl })
    ).rejects.toMatchObject({
      code: 'browser_expected_url_mismatch',
      message: expect.stringContaining('Browser page public-page is at'),
      data: { expectedUrl: expectUrl, browserPageId: 'public-page' }
    })
    expect((await browserRequests()).at(-1)).toMatchObject({
      method: 'browser.click',
      params: { page: sidecarPage, expectUrl }
    })
  })

  it('scopes a folder workspace through the browser-workspace resolver', async () => {
    // The git-only selector cannot name a folder workspace; only the browser resolver can.
    const folderHost: RuntimeBrowserCommandHost = {
      ...host,
      resolveWorktreeSelector: async () => {
        throw new Error('selector_not_found')
      },
      resolveBrowserWorkspace: async () => ({ id: 'folder:docs' })
    }
    const commands = (await startProvider()).createCommands(folderHost)

    const created = z
      .object({ browserPageId: z.string() })
      .parse(await commands.browserTabCreate({ worktree: 'id:folder:docs' }))
    await commands.browserGoto({ worktree: 'id:folder:docs', url: 'https://example.test/' })

    const request = (await browserRequests()).at(-1)
    expect(request?.method).toBe('browser.goto')
    expect(request?.params.page).toBe(created.browserPageId)
  })

  // Why this matters: the runtime advertises browser.tabCreate.known-id.v1
  // unconditionally, so a web client will send a provisional id for a page that does
  // not exist yet. Requiring it first made every such create throw.
  it('creates a tab under a caller-chosen page id', async () => {
    const commands = (await startProvider()).createCommands(host)

    await expect(
      commands.browserTabCreate({ worktree: 'wt-a', page: 'provisional-page-1' })
    ).resolves.toEqual({ browserPageId: 'provisional-page-1' })
  })
})

it('forwards tab commands through startup to the Electron sidecar', async () => {
  const browser = await startProvider()
  vi.mocked(resolveQuirkydBrowserProvider).mockResolvedValueOnce({
    kind: 'electron',
    factory: (commandHost) => browser.createCommands(commandHost),
    isAvailable: () => browser.isAvailable(),
    stop: () => browser.stop()
  })
  const startup = startQuirkydBrowserProvider({ userDataPath: harnessRoot })
  await startup.ready
  try {
    // The runtime that composes the provider owns a page registry, which startup consults.
    const commands = createRuntimeBrowserCommands({
      ...host,
      getRuntimeBrowserPageRegistry: () => new RuntimeBrowserPageRegistry()
    })
    await commands.browserTabCreate({ worktree: 'wt-a', placement: { kind: 'server' } })
    await commands.browserTabList({ worktree: 'wt-a' })
    expect((await browserRequests()).map((request) => request.method)).toEqual([
      'browser.tabCreate',
      'browser.tabList'
    ])
    const providerCommands = browser.createCommands(host)
    expect('browserTabList' in providerCommands).toBe(true)
    expect('then' in providerCommands).toBe(false)
    expect(Symbol.iterator in providerCommands).toBe(false)
  } finally {
    await startup.stop()
  }
})

// Subprocess forwarding contract; executed by CI or an admitted QA machine.
it.each([false, true])(
  'forwards owner stamps and renegotiates per-profile cookie clear support (Google clear first: %s)',
  async (googleFirst) => {
    const [capability, otherCapability] = googleFirst
      ? [BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY, BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY]
      : [BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY, BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY]
    const commandHost = {
      ...host,
      getRuntimeBrowserPageRegistry: () => new RuntimeBrowserPageRegistry()
    }
    browserSessionRegistry.configureForQuirkyProfile({
      quirkyProfileId: 'fixture',
      profileDirectory: harnessRoot
    })
    const owner = browserProfileRpcFixture('S2').profiles
    const list = await owner.browserProfileList()
    const imported = await owner.browserProfileImportFromBrowser({
      profileId: 'default',
      browserFamily: 'chrome'
    })
    await setControl({
      capabilities: [['browser.headless.v1', capability]],
      results: { 'browser.profileList': list, 'browser.profileImportFromBrowser': imported }
    })
    vi.mocked(resolveQuirkydBrowserProvider).mockImplementation((options) =>
      actual.resolveQuirkydBrowserProvider({
        ...options,
        resolveInstalledElectronExecutable: async () => INSTALLED_EXECUTABLE
      })
    )
    const startup = startQuirkydBrowserProvider({ userDataPath: harnessRoot })
    await startup.ready
    try {
      expect(runtimeBrowserCommandsFactorySupportsEngineCapability(capability)).toBe(true)
      expect(runtimeBrowserCommandsFactorySupportsEngineCapability(otherCapability)).toBe(false)
      const commands = createRuntimeBrowserCommands(commandHost)
      await commands.browserTabList({})
      expect(await commands.browserProfileList()).toEqual(list)
      expect(
        await commands.browserProfileImportFromBrowser({
          profileId: 'default',
          browserFamily: 'chrome'
        })
      ).toMatchObject({ ok: true, executorRuntimeId: 'S2' })
      const clearParams = { profileId: 'default', executorRuntimeId: 'S1' }
      if (googleFirst) {
        await commands.browserProfileClearGoogleCookies(clearParams)
      } else {
        await commands.browserProfileClearCookies(clearParams)
      }
      expect((await browserRequests()).at(-1)).toMatchObject({
        method: googleFirst ? 'browser.profileClearGoogleCookies' : 'browser.profileClearCookies',
        params: clearParams
      })
    } finally {
      await startup.stop()
    }
    expect(runtimeBrowserCommandsFactorySupportsEngineCapability(capability)).toBe(false)
    await setControl({ capabilities: [['browser.headless.v1', otherCapability]] })
    const restarted = startQuirkydBrowserProvider({ userDataPath: harnessRoot })
    await restarted.ready
    try {
      expect(runtimeBrowserCommandsFactorySupportsEngineCapability(capability)).toBe(false)
      expect(runtimeBrowserCommandsFactorySupportsEngineCapability(otherCapability)).toBe(true)
      await createRuntimeBrowserCommands(commandHost).browserTabList({})
    } finally {
      await restarted.stop()
    }
  }
)
