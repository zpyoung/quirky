// Resume-command construction for Agent Session History rows: turns a scanned
// session into the shell line that re-enters it.

import {
  isAntigravityReferenceSession,
  antigravityTranscriptReferencePrompt
} from './antigravity-session-origin'
import { normalizeAiVaultResumeFilePath } from './ai-vault-resume-path'
import { TUI_AGENT_CONFIG } from './tui-agent-config'
import { quoteStartupArg, withoutEnvCommand } from './tui-agent-startup-shell'
import type { AiVaultAgent, AiVaultSession } from './ai-vault-types'
import { hermesStateDbProfileArgs } from './hermes-state-db-path'

export function buildAiVaultResumeCommand(args: {
  agent: AiVaultAgent
  sessionId: string
  cwd: string | null
  platform: NodeJS.Platform
  commandOverride?: string | null
  codexHome?: string | null
  resumeFilePath?: string | null
  clearEnvNames?: readonly string[]
}): string {
  const { agent, sessionId, cwd, platform, commandOverride, codexHome, resumeFilePath } = args
  const baseCommand = commandOverride?.trim() || defaultAiVaultResumeCommandBase(agent)
  const profileArgs = agent === 'hermes' ? hermesStateDbProfileArgs(resumeFilePath) : []
  const profileCommand = profileArgs.length
    ? `${baseCommand} ${profileArgs.join(' ')}`
    : baseCommand
  // Why: OMP's and Prime Agent's `--resume` accept an absolute transcript path,
  // which resolves regardless of which session-dir root (custom
  // OMP_CODING_AGENT_DIR / PRIME_AGENT_CODING_AGENT_DIR) the file was
  // discovered under, where an id-prefix lookup scoped to the default store
  // would miss it. Falls back to the id if no path is known.
  const resumeTarget =
    (agent === 'omp' || agent === 'prime-agent') && resumeFilePath?.trim()
      ? resumeFilePath.trim()
      : sessionId
  const sessionArg = quoteStartupArg(resumeTarget)
  const referencePath = normalizeAiVaultResumeFilePath(resumeFilePath ?? undefined, platform)
  const resumeCommand =
    isAntigravityReferenceSession({ agent, filePath: referencePath }) && referencePath
      ? `${baseCommand} --prompt-interactive ${quoteStartupArg(antigravityTranscriptReferencePrompt(referencePath))}`
      : buildAgentResumeInvocation(agent, profileCommand, sessionArg)

  return buildAiVaultResumeShellCommand({
    resumeCommand,
    cwd,
    platform,
    codexHome,
    clearEnvNames: args.clearEnvNames
  })
}

export function buildAiVaultResumeShellCommand(args: {
  resumeCommand: string
  cwd: string | null
  platform: NodeJS.Platform
  codexHome?: string | null
  /** Env names the agent must not inherit. Applied as a prefix on the agent
   *  itself, never on the whole `cd …; agent` chain — `cd` is a shell builtin
   *  that `env` cannot run, and a child `cd` would not move the agent anyway. */
  clearEnvNames?: readonly string[]
}): string {
  const { cwd, codexHome, clearEnvNames } = args

  const resolvedCodexHome = codexHome?.trim() || null
  // Why filter: the prefix and the removal name the same variable, and `env -u`
  // strips what the assignment just set, so an unfiltered list would silently
  // resume against the real home. Keeping the assignment authoritative matches
  // the old `clear…; CODEX_HOME=x agent` ordering.
  const clearNames = resolvedCodexHome
    ? clearEnvNames?.filter((name) => name !== 'CODEX_HOME')
    : clearEnvNames
  // Why `env -u` on the agent itself: a clear statement ahead of it has to test the
  // unbound `$fish_pid`, which `set -u` aborts on.
  const resumeCommand = `${codexHomeEnvPrefix(resolvedCodexHome)}${
    clearNames?.length ? withoutEnvCommand(clearNames, args.resumeCommand) : args.resumeCommand
  }`
  if (!cwd) {
    return resumeCommand
  }

  return `${changeDirectoryIfPresent(quoteStartupArg(cwd))}${resumeCommand}`
}

// a moved or deleted session folder falls back to the pane's own folder instead of blocking the resume
function changeDirectoryIfPresent(quotedCwd: string): string {
  return `cd ${quotedCwd} 2>/dev/null; `
}

// Why: a bare real-home resume carries no CODEX_HOME prefix, so every surface
// that spawns the pane must drop account-routed or daemon-inherited Codex
// homes from its env, not only patch a sparse env on top.
export function realHomeCodexResumeEnvDeletion(
  session: Pick<AiVaultSession, 'agent' | 'codexHome'>
): { envToDelete: string[] } | Record<string, never> {
  if (session.agent !== 'codex' || session.codexHome !== null) {
    return {}
  }
  return { envToDelete: ['CODEX_HOME', 'QUIRKY_CODEX_HOME'] }
}

function defaultAiVaultResumeCommandBase(agent: AiVaultAgent): string {
  if (agent === 'cursor') {
    return 'cursor-agent'
  }
  if (agent === 'hermes') {
    return 'hermes'
  }
  // Preserve launch subcommands and mode flags when resuming.
  if (agent === 'rovo' || agent === 'opencode2' || agent === 'kiro') {
    return TUI_AGENT_CONFIG[agent].launchCmd
  }
  return TUI_AGENT_CONFIG[agent].detectCmd
}

function buildAgentResumeInvocation(
  agent: AiVaultAgent,
  baseCommand: string,
  sessionArg: string
): string {
  switch (agent) {
    case 'codex':
      return `${baseCommand} resume ${sessionArg}`
    case 'rovo':
      // Why: the base is the full launch command, as a settings override is.
      return `${baseCommand} --restore ${sessionArg}`
    case 'opencode2':
    case 'opencode':
    case 'pi':
    // Why: Kimi Code resumes with `kimi --session <id>` (alias `-S`). Sessions
    // are work-dir-scoped, so the cwd prefix from buildAiVaultResumeCommand is
    // required — resuming from another directory is rejected by the CLI.
    // falls through
    case 'kimi':
      return `${baseCommand} --session ${sessionArg}`
    case 'copilot':
      return `${baseCommand} --resume=${sessionArg}`
    // Why: `muse resume <uuid>` reopens the session (resume is workspace-scoped,
    // so the cwd prefix from buildAiVaultResumeCommand is required).
    case 'muse':
      return `${baseCommand} resume ${sessionArg}`
    case 'cline':
      return `${baseCommand} --id ${sessionArg}`
    case 'qoder':
    case 'codebuddy':
    case 'claude':
    case 'zcode':
    case 'cursor':
    case 'gemini':
    case 'grok':
    case 'hermes':
    case 'devin':
    case 'openclaw':
    case 'droid':
    case 'jcode':
    // Why: OMP and Prime Agent resume by absolute transcript path (see
    // buildAiVaultResumeCommand), but the `--resume <arg>` invocation form is
    // identical to the others here.
    // falls through
    case 'omp':
    case 'prime-agent':
      return `${baseCommand} --resume ${sessionArg}`
    case 'antigravity':
      return `${baseCommand} --conversation ${sessionArg}`
    case 'kiro':
      return `${baseCommand} --resume-id ${sessionArg}`
  }
}

function codexHomeEnvPrefix(codexHome: string | null): string {
  if (!codexHome) {
    return ''
  }
  // fish accepts the `NAME=value cmd` prefix (3.1+), but not sh's quoting.
  return `CODEX_HOME=${quoteStartupArg(codexHome)} `
}
