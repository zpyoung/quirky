// Where a new PTY starts and in which shell/runtime, for both the window and the host spawn lane.

import type { LocalWindowsTerminalRuntimeOptions } from '../../../shared/local-windows-terminal-runtime'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/project-execution-runtime'
import type { StartupCwdFallback } from '../../../shared/startup-cwd-fallback'
import type { TerminalStartupCwdMissingDirFallback } from '../../../shared/terminal-startup-cwd'
import type { CodexAccountSelectionTarget } from '../../codex-accounts/runtime-selection'
import {
  resolveLocalProjectRuntimeForWorktreeId,
  resolveLocalPtyOptions,
  type ProjectRuntimeResolutionStore
} from '../../local-project-runtime-resolution'
import type { PtySpawnResult } from '../../providers/pty-provider-contract'
import { getCodexSelectionTargetForPty } from './host-env/codex-home'
import { probeLocalStartupCwdDirectory } from './host-env/startup-cwd-directory-exists'

// TEMPORARY (row 13b removes it): the window uses the renderer's runtime; the host reads the store.
export type PtySpawnProjectRuntimeSource =
  | { kind: 'sent'; projectRuntime: ProjectExecutionRuntimeResolution | undefined }
  | { kind: 'store'; store: ProjectRuntimeResolutionStore | undefined }

export type PtySpawnStartupTarget = {
  cwd: string | undefined
  /** Already proven to exist by the WSL probe. */
  prevalidatedCwd?: string
  startupCwdFallback?: StartupCwdFallback
  correctStartupCwd?: string
  /** The cwd before any fallback; a reattach keeps it as the saved start folder. */
  requestedCwd: string | undefined
  terminalRuntimeOptions: LocalWindowsTerminalRuntimeOptions
  expectedWslDistro: string | null
  codexSelectionTarget: CodexAccountSelectionTarget
}

type PtySpawnStartupArgs = {
  worktreeId: string | undefined
  cwd: string | undefined
  /** Its worktree can imply the WSL distro. */
  sessionId: string | undefined
  shellOverride: string | undefined
  /** The PTY an agent launch's command was quoted for. */
  plannedPty?: LocalWindowsTerminalRuntimeOptions
  projectRuntimeSource: PtySpawnProjectRuntimeSource
  /** A known live pane never uses the cwd, so it skips the existence probe. */
  preAdopted: boolean
  getSettings: (() => Parameters<typeof resolveLocalPtyOptions>[0]) | undefined
  resolveStartupCwd: (
    worktreeId: string | undefined,
    cwd: string | undefined,
    missingDirFallback?: TerminalStartupCwdMissingDirFallback
  ) => string | undefined
}

export async function resolvePtySpawnStartupTarget(
  args: PtySpawnStartupArgs
): Promise<PtySpawnStartupTarget> {
  const source = args.projectRuntimeSource
  const terminalRuntimeOptions =
    args.plannedPty ??
    resolveLocalPtyOptions(
      args.getSettings?.(),
      source.kind === 'sent'
        ? source.projectRuntime
        : resolveLocalProjectRuntimeForWorktreeId(source.store, args.worktreeId),
      args.shellOverride,
      process.env.COMSPEC || 'powershell.exe'
    )
  const startup = args.preAdopted
    ? {
        cwd: args.resolveStartupCwd(args.worktreeId, args.cwd),
        startupCwdFallback: undefined,
        correctStartupCwd: undefined
      }
    : await resolveStartupCwdWithFallback(args)
  const expectedWslDistro = null
  return {
    ...startup,
    requestedCwd: startup.startupCwdFallback
      ? args.resolveStartupCwd(args.worktreeId, args.cwd)
      : startup.cwd,
    terminalRuntimeOptions,
    expectedWslDistro,
    codexSelectionTarget: getCodexSelectionTargetForPty(
      terminalRuntimeOptions.shellOverride,
      startup.cwd,
      expectedWslDistro
    )
  }
}

/** Reported only for a process proven started at the request's cwd, never for an attach. */
export function startupCwdFallbackOutcome(
  fallback: StartupCwdFallback | undefined,
  result: Pick<PtySpawnResult, 'startupCwdSource' | 'isReattach'>
): StartupCwdFallback | undefined {
  return fallback && result.startupCwdSource === 'request' && result.isReattach !== true
    ? fallback
    : undefined
}

async function resolveStartupCwdWithFallback({
  worktreeId,
  resolveStartupCwd,
  ...args
}: PtySpawnStartupArgs): Promise<
  Pick<PtySpawnStartupTarget, 'cwd' | 'startupCwdFallback' | 'correctStartupCwd'>
> {
  let didFallbackToWorkspaceRootCwd = false
  let missingCwdProvenAbsent = false
  const probedDirectories = new Map<string, boolean | null>()
  let unprobedDirectory: string | undefined
  const missingDirFallback = (
    onFallbackToWorkspaceRoot?: () => void
  ): TerminalStartupCwdMissingDirFallback => ({
    directoryExists: (path) => {
      const verdict = probedDirectories.get(path)
      if (verdict === undefined) {
        unprobedDirectory ??= path
      }
      missingCwdProvenAbsent ||= verdict === false
      return verdict === true
    },
    onFallbackToWorkspaceRoot
  })
  // Why replay: the shared resolver asks synchronously, so probe each folder it asks about off
  // the main thread, in its order, until a dry run asks about none it lacks.
  for (;;) {
    unprobedDirectory = undefined
    resolveStartupCwd(worktreeId, args.cwd, missingDirFallback())
    if (unprobedDirectory === undefined) {
      break
    }
    probedDirectories.set(unprobedDirectory, await probeLocalStartupCwdDirectory(unprobedDirectory))
  }
  const cwd = resolveStartupCwd(
    worktreeId,
    args.cwd,
    missingDirFallback(() => {
      didFallbackToWorkspaceRootCwd = true
    })
  )
  return {
    cwd,
    correctStartupCwd: didFallbackToWorkspaceRootCwd && missingCwdProvenAbsent ? cwd : undefined,
    startupCwdFallback: didFallbackToWorkspaceRootCwd && cwd ? { kind: 'worktree', cwd } : undefined
  }
}
