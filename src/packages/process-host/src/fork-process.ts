import { fork, type ForkOptions, type SpawnOptions } from 'node:child_process'
import type { SpawnedProcess } from './process-spec'

export type ForkSpec = {
  modulePath: string
  args?: readonly string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  detached?: boolean
  stdio?: SpawnOptions['stdio']
  execPath?: string
  execArgv?: readonly string[]
  serialization?: ForkOptions['serialization']
}

export function forkProcess(spec: ForkSpec): SpawnedProcess {
  const { modulePath, args, cwd, env, detached, stdio, execPath, execArgv, serialization } = spec
  const options: ForkOptions & { windowsHide: boolean } = {
    cwd,
    env,
    detached,
    stdio,
    windowsHide: true
  }
  if (execPath) {
    options.execPath = execPath
  }
  if (execArgv) {
    options.execArgv = [...execArgv]
  }
  if (serialization) {
    options.serialization = serialization
  }
  return fork(modulePath, [...(args ?? [])], options)
}
