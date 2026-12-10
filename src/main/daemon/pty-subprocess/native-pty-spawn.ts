import type * as pty from 'node-pty'
import {
  hostReportsChildExitStatus,
  wrapShellSpawnForMacosTccAttribution
} from '../../providers/macos-tcc-login-shell'
import { wrapPtySpawnInTerminalScope } from '../terminal-scopes-runtime'
import { withDaemonPtyOwner } from './pty-owner-backend'
import { preflightNodePtySpawnEnvironment } from './spawn-preflight'

export function withNativeDaemonPty<T>(
  args: {
    shellPath: string
    shellArgs: string[]
    spawnCwd: string
    env: Record<string, string>
    cols: number
    rows: number
    signal?: AbortSignal
    onMacosTccSpawnStrategy?: (strategy: 'wrapped' | 'direct') => void
  },
  bind: (process: pty.IPty, reportsChildExitStatus: boolean) => T
): Promise<T> {
  args.signal?.throwIfAborted()
  const tcc = wrapShellSpawnForMacosTccAttribution(args.shellPath, args.shellArgs, args.env)
  const wrapped = wrapPtySpawnInTerminalScope(tcc.file, tcc.args, args.env)
  return withDaemonPtyOwner(
    wrapped.file,
    wrapped.args,
    {
      name: args.env.TERM ?? 'xterm-256color',
      cols: args.cols,
      rows: args.rows,
      cwd: args.spawnCwd,
      env: wrapped.env,
      ...(args.signal ? { signal: args.signal } : {})
    },
    ({ pty }) => {
      args.onMacosTccSpawnStrategy?.(tcc.file === args.shellPath ? 'direct' : 'wrapped')
      return bind(pty, hostReportsChildExitStatus(tcc.file))
    },
    preflightNodePtySpawnEnvironment
  )
}
