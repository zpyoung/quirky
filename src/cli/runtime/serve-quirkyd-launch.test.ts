import { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { formatServeRuntimeSelection } from '../../shared/quirkyd-local-serve-selection'
import { spawnProcess } from '@quirky/process-host'
import type * as ProcessHost from '@quirky/process-host'
import { resolveLocalServeRuntime, serveWithQuirkyd } from './serve-quirkyd-launch'
import { quirkydServeArgs, serveOptionArgs } from '../../shared/quirkyd-serve-argv'

type RunProcess = typeof ProcessHost.runProcess

function answering(stdout: string, code = 0): RunProcess {
  return vi.fn<RunProcess>(async () => ({
    code,
    signal: null,
    stdout,
    stderr: '',
    timedOut: false
  }))
}

vi.mock('@quirky/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  spawnProcess: vi.fn(() => {
    const child = new ChildProcess()
    queueMicrotask(() => child.emit('exit', 0, null))
    return child
  })
}))

const options = {
  executable: '/Applications/Quirky.app/Contents/MacOS/Quirky',
  appRoot: '/Applications/Quirky.app/Contents/Resources/app.asar',
  userDataPath: '/Users/u/Library/Application Support/quirky',
  usesMacUpdateHandoff: false
}

describe('quirky serve asking the app which host to run', () => {
  it("runs the app's own selection entry as plain Node and reads its answer", async () => {
    const selection = {
      kind: 'quirkyd' as const,
      runtime: '/rt/node',
      entry: '/slot/quirkyd.js',
      version: '1'
    }
    const run = answering(`noise\n${formatServeRuntimeSelection(selection)}\n`)
    expect(await resolveLocalServeRuntime(options, run)).toEqual(selection)
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        program: options.executable,
        args: [
          `${options.appRoot}/out/main/quirkyd/quirkyd-local-serve-selection-entry.js`,
          '--user-data',
          options.userDataPath,
          '--app-root',
          options.appRoot
        ],
        env: expect.objectContaining({ ELECTRON_RUN_AS_NODE: '1' }),
        stdio: ['ignore', 'pipe', 'inherit']
      })
    )
  })

  it('keeps packaged macOS on Electron without starting the app to ask', async () => {
    const run = answering('')
    expect(await resolveLocalServeRuntime({ ...options, usesMacUpdateHandoff: true }, run)).toEqual(
      {
        kind: 'electron',
        reason: expect.stringContaining('packaged macOS')
      }
    )
    expect(run).not.toHaveBeenCalled()
  })

  it('serves on Electron, and says why, when the app gives no answer', async () => {
    expect(await resolveLocalServeRuntime(options, answering('', 1))).toEqual({
      kind: 'electron',
      reason: expect.stringContaining('did not answer')
    })
    const failing = vi.fn<RunProcess>(async () => {
      throw new Error('spawn ENOENT')
    })
    expect(await resolveLocalServeRuntime(options, failing)).toEqual({
      kind: 'electron',
      reason: expect.stringContaining('spawn ENOENT')
    })
  })

  it('forwards every desktop serve flag and binds loopback unless --bind widens it', () => {
    expect(
      quirkydServeArgs({
        json: true,
        port: '6768',
        pairingAddress: '10.0.0.5',
        noPairing: true,
        recipeJson: true,
        projectRoot: '/work/app'
      })
    ).toEqual([
      '--bind',
      '127.0.0.1',
      '--json',
      '--port',
      '6768',
      '--pairing-address',
      '10.0.0.5',
      '--no-pairing',
      '--recipe-json',
      '--project-root',
      '/work/app'
    ])
    expect(quirkydServeArgs({})).toEqual(['--bind', '127.0.0.1'])
    expect(quirkydServeArgs({ bind: '0.0.0.0' })).toEqual(['--bind', '0.0.0.0'])
    expect(quirkydServeArgs({ mobilePairing: true })).toEqual([
      '--bind',
      '0.0.0.0',
      '--mobile-pairing'
    ])
  })

  it('passes an explicit standalone bind exactly once and otherwise uses the host default', () => {
    expect(quirkydServeArgs({ port: '6768' }, undefined, null)).toEqual(['--port', '6768'])
    expect(quirkydServeArgs({ bind: '127.0.0.1' }, undefined, null)).toEqual([
      '--bind',
      '127.0.0.1'
    ])
  })

  // #30100: the slot carries no browser client, so without this quirkyd served no web page.
  it("hands quirkyd the app's browser client directory when the app has one", () => {
    expect(
      quirkydServeArgs({ port: '6768' }, '/opt/Quirky/resources/app.asar.unpacked/out/web')
    ).toEqual([
      '--bind',
      '127.0.0.1',
      '--port',
      '6768',
      '--web-client-root',
      '/opt/Quirky/resources/app.asar.unpacked/out/web'
    ])
  })

  it('spells the same flags with the --serve- prefix for the Electron host', () => {
    expect(
      serveOptionArgs(
        {
          json: true,
          port: '6768',
          pairingAddress: '10.0.0.5',
          noPairing: true,
          mobilePairing: true,
          grantDesktopControl: true,
          recipeJson: true,
          projectRoot: '/work/app'
        },
        '--serve-'
      )
    ).toEqual([
      '--serve-json',
      '--serve-port',
      '6768',
      '--serve-pairing-address',
      '10.0.0.5',
      '--serve-no-pairing',
      '--serve-mobile-pairing',
      '--serve-grant-desktop-control',
      '--serve-recipe-json',
      '--serve-project-root',
      '/work/app'
    ])
    expect(serveOptionArgs({ recipeJson: true }, '--serve-')).toEqual([])
  })
})

describe('quirky serve launching quirkyd', () => {
  const standalone = {
    kind: 'quirkyd' as const,
    runtime: '/standalone/quirkyd',
    entry: '',
    version: '1'
  }

  it('omits --bind by default so standalone quirkyd binds to loopback', async () => {
    await serveWithQuirkyd(standalone, { json: true }, undefined, {})

    expect(spawnProcess).toHaveBeenLastCalledWith(
      expect.objectContaining({ program: standalone.runtime, args: ['--json'] })
    )
  })

  it('passes only the explicit bind address to standalone quirkyd', async () => {
    await serveWithQuirkyd(standalone, { bind: '0.0.0.0', json: true }, undefined, {})

    expect(spawnProcess).toHaveBeenLastCalledWith(
      expect.objectContaining({
        program: standalone.runtime,
        args: ['--bind', '0.0.0.0', '--json']
      })
    )
  })

  it("lets an explicit bind override a desktop slot's loopback default", async () => {
    const selection = { ...standalone, runtime: '/rt/node', entry: '/slot/quirkyd.js' }
    await serveWithQuirkyd(selection, { bind: '127.0.0.1' }, options.userDataPath, {})

    expect(spawnProcess).toHaveBeenLastCalledWith(
      expect.objectContaining({
        program: selection.runtime,
        args: [selection.entry, '--bind', '127.0.0.1']
      })
    )
  })
})
