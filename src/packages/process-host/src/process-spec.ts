import type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
  SpawnOptions,
  StdioOptions
} from 'node:child_process'

export type ChildProcessHandle = ChildProcess
export type SpawnedProcess = ChildProcess
export type PipedChildProcess = ChildProcessWithoutNullStreams

export type ProcessSpec = {
  program: string
  args?: readonly string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number | null
  input?: string
  maxOutputBytes?: number
  captureStdoutAsBytes?: boolean
  killOnOutputLimit?: boolean
  signal?: AbortSignal
  detached?: boolean
  windowsVerbatimArguments?: boolean
  stdio?: SpawnOptions['stdio']
  serialization?: SpawnOptions['serialization']
  terminationBarrier?: boolean | ProcessTerminationBarrier
  macosCaptureCustody?: true
  macosExecHandoff?: true
  onChildTerminated?: () => void
  onStderr?: (chunk: Buffer | string) => void
}

export type PipedProcessSpec = Omit<ProcessSpec, 'stdio'> & {
  stdio?: 'pipe' | ['pipe', 'pipe', 'pipe', ...Exclude<StdioOptions, string>]
}
export type PipedProcessSpawner = (spec: PipedProcessSpec) => PipedChildProcess

export type ProcessTerminationBarrier = {
  observeStderr?: (chunk: Buffer | string) => void
  signal: (child: ChildProcess, signal?: NodeJS.Signals) => Promise<boolean>
  force: (child: ChildProcess) => Promise<boolean>
}

export type ProcessResult = {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stdoutBytes?: Buffer
  stderr: string
  timedOut: boolean
  outputTruncated?: boolean
}

export const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024
export const DEFAULT_PROCESS_TIMEOUT_MS = 30_000
