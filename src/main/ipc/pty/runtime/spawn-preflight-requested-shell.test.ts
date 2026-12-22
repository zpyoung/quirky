import { describe, expect, it } from 'vitest'
import type { BrowserWindow } from 'electron'
import { getDefaultSettings } from '../../../../shared/constants'
import { finishPtyShutdown } from '../provider/liveness'
import { prepareRuntimePtySpawn } from './spawn-preflight'
import { buildRuntimePtySpawnOptions } from './spawn-options'
import { createRuntimePtySpawnState, type RuntimePtySpawnArgs } from './spawn-state'
import type { PtyRuntimeControllerDeps } from './controller-deps'

const HOST_DEFAULT_SHELL = '/bin/zsh'

function makeDeps(): PtyRuntimeControllerDeps {
  const noCodexResumeLaunch: PtyRuntimeControllerDeps['noCodexResumeLaunch'] = (command) => ({
    codexResumeHome: null,
    command,
    notifyResumeUnavailable: false,
    droppedResumeArgv: false,
    providerSession: null
  })
  return {
    store: undefined,
    getSettings: () => ({
      ...getDefaultSettings('/tmp'),
      terminalDefaultShell: HOST_DEFAULT_SHELL
    }),
    adoptStablePane: async () => null,
    getLocalPtyStartupPromise: () => undefined,
    getLocalPtyProviderStartupPromise: () => undefined,
    prepareCodexResumeHome: () => null,
    resolveCodexResumeLaunch: async (command) => noCodexResumeLaunch(command),
    noCodexResumeLaunch,
    reconcileSharedRuntimeResumeHome: async (resumeHome) => resumeHome.codexHomePath,
    stripSequencedStartupResumeArgv: (env) => env,
    assertWorkspaceAcceptsNewPty: () => undefined,
    resolvePtySpawnStartupCwd: (_worktreeId, cwd) => cwd,
    requestSerializedBuffer: async () => null,
    shutdownProviderAndDetectExit: async () => false,
    rememberSyntheticKillExit: () => {},
    rememberRetiredRejectedPty: () => {},
    sendPtyExitToRenderer: () => {},
    sendPtySpawnedToRenderer: () => {},
    finishPtyShutdown,
    trustedTerminalHandleEnv: new Set(),
    retiredRejectedPtyIds: new Map(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `operations.ts` (write/clearBuffer) reads `mainWindow`; the spawn preflight and option build never touch it, and a real BrowserWindow cannot exist in vitest.
    mainWindow: {} as BrowserWindow
  }
}

/** Runs the preflight and option build the way `spawnPtyFromRuntimeController` sequences them. */
async function resolveSpawnOptions(
  args: RuntimePtySpawnArgs
): Promise<ReturnType<typeof createRuntimePtySpawnState>['spawnOptions']> {
  const ctx = createRuntimePtySpawnState(makeDeps(), args)
  await prepareRuntimePtySpawn(ctx)
  await buildRuntimePtySpawnOptions(ctx)
  ctx.finishTerminalInstall()
  return ctx.spawnOptions
}

async function resolveSpawnShell(shellOverride: string | undefined): Promise<string | undefined> {
  return (await resolveSpawnOptions({ cols: 120, rows: 40, shellOverride })).shellOverride
}

describe('runtime pty spawn options: declared spawn intent', () => {
  it("hands a paired client's intent to the provider and omits it when undeclared", async () => {
    await expect(
      resolveSpawnOptions({ cols: 120, rows: 40, spawnIntent: 'automatic-restore' })
    ).resolves.toMatchObject({ spawnIntent: 'automatic-restore' })
    await expect(resolveSpawnOptions({ cols: 120, rows: 40 })).resolves.not.toHaveProperty(
      'spawnIntent'
    )
  })
})

describe('runtime pty spawn preflight: requested shell', () => {
  it('spawns the requested shell as the pty', async () => {
    await expect(resolveSpawnShell('/bin/bash')).resolves.toBe('/bin/bash')
  })

  it('keeps the host default shell when nothing was requested', async () => {
    await expect(resolveSpawnShell(undefined)).resolves.toBe(HOST_DEFAULT_SHELL)
  })
})
