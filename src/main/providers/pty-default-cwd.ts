import { homedir } from 'node:os'

import { isRootLikePath } from './pty-path-safety'

export function isSafeImplicitPtyCwd(path: string | null | undefined): path is string {
  return !isRootLikePath(path)
}

export function resolveSafePtyDefaultCwd(env: NodeJS.ProcessEnv = process.env): string {
  const candidates = [env.HOME, homedir()]
  const selected = candidates.find(isSafeImplicitPtyCwd)
  // Why: silently falling back to "/" is the exact runaway-CPU
  // bug this module prevents (see runaway-cpu-hidden-usage-pty-design.md) — fail loud.
  if (!selected) {
    // Log the rejected candidates so the rare "no safe home at all" environment
    // (e.g. HOME=/ or unset in a minimal container) is diagnosable, not opaque.
    console.error(
      '[pty-default-cwd] No safe default working directory for terminal launch; every home candidate resolved to a root-like path.',
      { platform: process.platform, candidates }
    )
    throw new Error('No safe default working directory is available for terminal launch.')
  }
  return selected
}

export function assertSafeAgentStartupCwd(cwd: string | undefined, command: string): void {
  if (isSafeImplicitPtyCwd(cwd)) {
    return
  }
  throw new Error(
    `Automatic agent startup command "${command}" requires a non-root workspace working directory.`
  )
}
