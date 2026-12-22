import type { SpawnOptions } from 'node:child_process'
import type { ProcessSpec } from './process-spec'

export type ResolvedSpawn = {
  file: string
  args: readonly string[]
  options: SpawnOptions
}

export function resolveSpawn(spec: ProcessSpec, platform: NodeJS.Platform): ResolvedSpawn {
  const { program, cwd, env, serialization, stdio, detached } = spec
  const args = spec.args ?? []
  const options: SpawnOptions = {
    cwd,
    env,
    stdio: stdio ?? ['pipe', 'pipe', 'pipe'],
    serialization,
    detached: spec.terminationBarrier ? true : detached,
    shell: false
  }
  if (platform === 'darwin' && spec.macosExecHandoff) {
    return {
      file: '/bin/sh',
      args: ['-c', 'exec -- "$@"', 'quirky-exec', spec.program, ...args],
      options
    }
  }

  return { file: program, args, options }
}
