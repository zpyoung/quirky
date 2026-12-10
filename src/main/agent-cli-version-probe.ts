import {
  hasReachedAppVersion,
  isPrereleaseAppVersion,
  parseCliVersion
} from '../shared/app-version'
import { runProcess } from '@quirky/process-host'
import type { ProcessSpec } from '@quirky/process-host/process-spec'

/** One line naming why a probe said no; the binary's own words, bounded. */
function warnRefused(program: string, why: string, output = ''): void {
  const said = output.trim().replace(/\s+/g, ' ').slice(0, 200)
  console.warn(`[agent-cli-version] ${program} --version: ${why}${said ? `: ${said}` : ''}`)
}

/** What one `--version` run showed; `inconclusive` is no verdict on the installed release. */
export type AgentCliVersionObservation = 'supported' | 'unsupported' | 'inconclusive'

type VersionInvocation = Pick<ProcessSpec, 'program' | 'cwd' | 'env'> & {
  versionArgs?: readonly string[]
}

/** Runs `<program> --version` on this host and asks `supports` about the version it prints.
 *  Inconclusive when it cannot tell: a failed spawn, a non-zero exit, a timeout, or no version. */
export async function observeAgentCliVersion(
  input: VersionInvocation,
  supports: (version: string) => boolean,
  onVersion?: (version: string) => void
): Promise<AgentCliVersionObservation> {
  const result = await readAgentCliVersion(input)
  if (result.version === null) {
    return 'inconclusive'
  }
  onVersion?.(result.version)
  if (!supports(result.version)) {
    warnRefused(input.program, `${result.version} is not a supported release`)
    return 'unsupported'
  }
  console.info(`[agent-cli-version] ${input.program} --version: ${result.version} is supported`)
  return 'supported'
}

/** A launch's projection: only an observed supported release runs; an inconclusive run refuses. */
export async function probeAgentCliVersion(
  input: VersionInvocation,
  supports: (version: string) => boolean
): Promise<boolean> {
  return (await observeAgentCliVersion(input, supports)) === 'supported'
}

export async function readAgentCliVersion(
  input: VersionInvocation,
  parseVersion: typeof parseCliVersion = parseCliVersion
): Promise<{ version: string | null }> {
  let result
  const { versionArgs, ...launch } = input
  try {
    result = await runProcess({
      ...launch,
      args: [...(versionArgs ?? []), '--version'],
      timeoutMs: 5_000,
      maxOutputBytes: 4_096,
      killOnOutputLimit: true
    })
  } catch (error) {
    warnRefused(input.program, `did not start (${String(error)})`)
    return { version: null }
  }
  const output = `${result.stdout}\n${result.stderr}`
  if (result.timedOut || result.outputTruncated || result.code !== 0) {
    const why = result.timedOut
      ? 'timed out'
      : result.outputTruncated
        ? 'printed too much'
        : `exited ${result.code ?? result.signal}`
    warnRefused(input.program, why, output)
    return { version: null }
  }
  const version = parseVersion(parseVersion === parseCliVersion ? result.stdout : output)
  if (version === null) {
    warnRefused(input.program, 'printed no version', output)
    return { version: null }
  }
  return { version }
}

/** A stable release at or after `floor`, on any later major line too. */
export function isStableCliVersionFrom(version: string, floor: string): boolean {
  return !isPrereleaseAppVersion(version) && hasReachedAppVersion(version, floor)
}

/** A stable release on `major`'s line, at or after `floor`. */
export function isStableCliVersionOnLine(
  version: string,
  line: { major: number; floor: string }
): boolean {
  return version.startsWith(`${line.major}.`) && isStableCliVersionFrom(version, line.floor)
}
