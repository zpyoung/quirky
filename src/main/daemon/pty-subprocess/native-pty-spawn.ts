import type * as pty from 'node-pty'
import {
  hostReportsChildExitStatus,
  wrapShellSpawnForMacosTccAttribution
} from '../../providers/macos-tcc-login-shell'
import { wrapPtySpawnInTerminalScope } from '../terminal-scopes-runtime'
import { spawnDaemonPtyOwner } from './pty-owner-backend'
import { preflightNodePtySpawnEnvironment } from './spawn-preflight'
export type SpawnedDaemonPty = {
  process: pty.IPty
  shellPath: string
  spawnCwd: string
  /** False when a wrapper owns the reported status, so no exit code may be read from it. */
  reportsChildExitStatus: boolean
}

export async function spawnNativeDaemonPty(args: {
  shellPath: string
  shellArgs: string[]
  spawnCwd: string
  env: Record<string, string>
  cols: number
  rows: number
  signal?: AbortSignal
  onMacosTccSpawnStrategy?: (strategy: 'wrapped' | 'direct') => void
}): Promise<SpawnedDaemonPty> {
  let reportsChildExitStatus = true
  const spawnAt = async (
    shellPath: string,
    shellArgs: string[],
    cwd: string
  ): Promise<pty.IPty> => {
    args.signal?.throwIfAborted()
    const tcc = wrapShellSpawnForMacosTccAttribution(shellPath, shellArgs, args.env)
    // Linux: exec through systemd-run into this terminal's own scope.
    const wrapped = wrapPtySpawnInTerminalScope(tcc.file, tcc.args, args.env)
    const options = {
      name: args.env.TERM ?? 'xterm-256color',
      cols: args.cols,
      rows: args.rows,
      cwd,
      env: wrapped.env
    }
    const proc = await spawnDaemonPtyOwner(
      wrapped.file,
      wrapped.args,
      { ...options, ...(args.signal ? { signal: args.signal } : {}) },
      preflightNodePtySpawnEnvironment
    )
    reportsChildExitStatus = hostReportsChildExitStatus(tcc.file)
    args.onMacosTccSpawnStrategy?.(tcc.file === shellPath ? 'direct' : 'wrapped')
    return proc.pty
  }

  const process_ = await spawnAt(args.shellPath, args.shellArgs, args.spawnCwd)
  return {
    process: process_,
    shellPath: args.shellPath,
    spawnCwd: args.spawnCwd,
    reportsChildExitStatus
  }
}
