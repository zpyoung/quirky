import type { SpawnOptions } from 'node:child_process'
import type { ProcessSpec } from './process-spec'
import { buildWindowsCmdShimCommandLine, isCmdInterpretedProgram } from './windows-command-line'
import { resolveWindowsCmdShim } from './windows-cmd-shim-resolution'

export type ResolvedSpawn = {
  file: string
  args: readonly string[]
  options: SpawnOptions
}

export function resolveSpawn(spec: ProcessSpec, platform: NodeJS.Platform): ResolvedSpawn {
  const { program, cwd, env, serialization, stdio, detached, windowsVerbatimArguments } = spec
  const args = spec.args ?? []
  const options: SpawnOptions = {
    cwd,
    env,
    stdio: stdio ?? ['pipe', 'pipe', 'pipe'],
    serialization,
    windowsHide: true,
    detached: spec.terminationBarrier && platform !== 'win32' ? true : detached,
    windowsVerbatimArguments,
    shell: false
  }
  if (platform === 'darwin' && spec.macosExecHandoff) {
    return {
      file: '/bin/sh',
      args: ['-c', 'exec -- "$@"', 'quirky-exec', spec.program, ...args],
      options
    }
  }

  if (platform === 'win32' && isCmdInterpretedProgram(program)) {
    const shim = resolveWindowsCmdShim(program, env ?? process.env)
    if (shim) {
      options.windowsVerbatimArguments = undefined
      if (shim.env) {
        options.env = shim.env
      }
      return { file: shim.program, args: [...shim.prefixArgs, ...args], options }
    }
    options.windowsVerbatimArguments = true
    return {
      file: env?.ComSpec ?? process.env.ComSpec ?? 'cmd.exe',
      args: [buildWindowsCmdShimCommandLine(program, args)],
      options
    }
  }
  return { file: program, args, options }
}
