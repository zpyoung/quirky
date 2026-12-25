// What a plugin agent is checked for before any start: its program, its approval, then the release
// that program prints. The first failure is the answer.

import { accessSync, constants, statSync } from 'node:fs'
import { runProcess } from '@quirky/process-host'
import type { AgentSessionAvailabilityDetail } from '../../shared/agent-session-agent-availability'
import { compareSemverVersions, parseCliVersion } from '../../shared/app-version'
import type { ApprovedPluginAgent } from '../../shared/plugins/plugin-approval'
import { AgentSessionPreSpawnError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'

const VERSION_OUTPUT_LIMIT = 4_096
const VERSION_TIMEOUT_MS = 5_000

/** Runs `start` only once a fresh approval read matches `program`, with no await between them. */
export type DeclaredProgramStart = <Started>(
  program: string,
  start: () => Started | Promise<Started>
) => Promise<Started>

type DeclaredLaunchRefusal = AgentSessionAvailabilityDetail | 'inconclusive'

export class DeclaredLaunchRefusedError extends AgentSessionPreSpawnError {
  constructor(
    readonly refusal: DeclaredLaunchRefusal,
    cause: Error,
    options?: ConstructorParameters<typeof AgentSessionPreSpawnError>[1]
  ) {
    super(cause, options)
  }
}

/** The first version after `label` in the start of a program's output; null when there is none. */
export function readDeclaredAgentVersion(output: string, label: string): string | null {
  const head = output.slice(0, VERSION_OUTPUT_LIMIT)
  const at = head.indexOf(label)
  return at === -1 ? null : parseCliVersion(head.slice(at + label.length))
}

/** Whether `version` meets every space-separated comparator of a manifest's supported range. A
 *  pre-release counts only where a comparator names a pre-release of the same release. */
export function satisfiesDeclaredVersionRange(version: string, range: string): boolean {
  const comparators = range.split(/ +/).map((comparator) => {
    const operator = /^(?:>=|<=|>|<|=)?/.exec(comparator)?.[0] ?? ''
    return { operator, target: comparator.slice(operator.length) }
  })
  const [, release, prerelease] = /^([^-+]+)(-)?/.exec(version) ?? []
  if (prerelease && !comparators.some(({ target }) => target.startsWith(`${release}-`))) {
    return false
  }
  return comparators.every(({ operator, target }) => {
    const order = compareSemverVersions(version, target)
    switch (operator) {
      case '>=':
        return order >= 0
      case '<=':
        return order <= 0
      case '>':
        return order > 0
      case '<':
        return order < 0
      default:
        return order === 0
    }
  })
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

type DeclaredProgram =
  | { approved: ApprovedPluginAgent; program: string }
  | { refusal: AgentSessionAvailabilityDetail }

/** The approved program to run, or why none may; `approved` is the approval that holds now. */
export function checkDeclaredProgram(approved: ApprovedPluginAgent | undefined): DeclaredProgram {
  if (!approved) {
    return { refusal: { kind: 'approval-needed' } }
  }
  const { resolvedPath, problem, harness } = approved
  const install = harness.install ? { install: harness.install } : {}
  if (!resolvedPath || problem === 'program-missing' || !isExecutableFile(resolvedPath)) {
    return { refusal: { kind: 'program-missing', ...install } }
  }
  return problem === 'changed'
    ? { refusal: { kind: 'approval-needed' } }
    : { approved, program: resolvedPath }
}

/** Why a start must not happen, `inconclusive` when the program gave no answer to judge, or null. */
export async function checkDeclaredAgentLaunch(input: {
  approved: ApprovedPluginAgent | undefined
  env: Record<string, string>
  cwd: string
  startUnder: (approved: ApprovedPluginAgent) => DeclaredProgramStart
  /** How a program that runs on a runtime of the host's is started; absent, it starts itself. */
  command?: (path: string, args: readonly string[]) => { program: string; args: string[] }
  onSupported?: (version: string) => void
}): Promise<DeclaredLaunchRefusal | null> {
  const declared = checkDeclaredProgram(input.approved)
  if ('refusal' in declared) {
    return declared.refusal
  }
  const { version, install } = declared.approved.harness
  let result
  try {
    result = await input.startUnder(declared.approved)(declared.program, () =>
      runProcess({
        ...(input.command?.(declared.program, version.args) ?? {
          program: declared.program,
          args: version.args
        }),
        cwd: input.cwd,
        env: input.env,
        timeoutMs: VERSION_TIMEOUT_MS,
        maxOutputBytes: VERSION_OUTPUT_LIMIT,
        killOnOutputLimit: true
      })
    )
  } catch (error) {
    return error instanceof DeclaredLaunchRefusedError ? error.refusal : 'inconclusive'
  }
  if (result.timedOut) {
    return 'inconclusive'
  }
  const found = readDeclaredAgentVersion(`${result.stdout}\n${result.stderr}`, version.label)
  if (found !== null && satisfiesDeclaredVersionRange(found, version.supported)) {
    input.onSupported?.(found)
    return null
  }
  if (found === null && result.code !== 0 && !result.outputTruncated) {
    return 'inconclusive'
  }
  return {
    kind: 'version-unsupported',
    ...(found === null ? {} : { found }),
    supported: version.supported,
    ...(install ? { install } : {})
  }
}

/** The refusal a start states for `refusal`; nothing was spawned. */
export function declaredLaunchRefusalError(
  name: string,
  refusal: DeclaredLaunchRefusal
): DeclaredLaunchRefusedError {
  if (refusal === 'inconclusive') {
    return new DeclaredLaunchRefusedError(refusal, new Error(`${name} did not report its version.`))
  }
  const install = refusal.install ? ` Install it with: ${refusal.install}` : ''
  if (refusal.kind === 'program-missing') {
    return new DeclaredLaunchRefusedError(refusal, new Error(`${name} was not found.${install}`), {
      reason: 'agentCommandNotRunnable'
    })
  }
  const why =
    refusal.kind === 'version-unsupported'
      ? `${name} ${refusal.found ?? '(unknown version)'} is not supported; it needs ${refusal.supported}.${install}`
      : `${name} needs your approval. Approve it in Settings, Plugins.`
  return new DeclaredLaunchRefusedError(refusal, new Error(why))
}
