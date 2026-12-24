import type { RuntimeTerminalSummary } from '../../shared/runtime-types'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { LaunchRow } from './plugin-session-launches'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { quotePosixShellUnlessPlain } from '../../shared/shell-argument-quoting'

const launchReaders = new WeakMap<QuirkyRuntimeService, () => Promise<LaunchRow[]>>()

/** Keeps cleanup on the same durable ownership receipts as plugin session operations. */
export function installPluginSessionCloseGuard(
  runtime: QuirkyRuntimeService,
  launches: () => Promise<LaunchRow[]>
): void {
  launchReaders.set(runtime, launches)
}

/** Adds best-effort ownership hints without making terminal listing depend on plugin receipts. */
export async function withPluginSessionOwners(
  runtime: QuirkyRuntimeService,
  terminals: RuntimeTerminalSummary[]
): Promise<RuntimeTerminalSummary[]> {
  const launches = await launchReaders
    .get(runtime)?.()
    .catch(() => [])
  if (!launches?.length) {
    return terminals
  }
  return terminals.map((terminal) => {
    const launch = launches.find((row) => ownsTerminal(row, terminal))
    return launch?.session
      ? {
          ...terminal,
          pluginSession: { pluginKey: launch.pluginKey, sessionId: launch.session.sessionId }
        }
      : terminal
  })
}

type CloseTarget = { terminal: string; wholeTab: boolean } | { worktree: string }

/** Requires a knowing close before agent cleanup can disconnect a plugin-launched agent. */
export async function refusePluginSessionClose(
  runtime: QuirkyRuntimeService,
  target: CloseTarget
): Promise<void> {
  const launches = await launchReaders.get(runtime)?.()
  if (!launches?.some((row) => row.session?.surface === 'terminal')) {
    return
  }
  const listing = await runtime.listTerminals(
    'worktree' in target ? target.worktree : undefined,
    Number.MAX_SAFE_INTEGER,
    { includeVisualLayouts: false, alternateScreenGridPreviews: false }
  )
  const selected =
    'terminal' in target
      ? listing.terminals.find((terminal) => terminal.handle === target.terminal)
      : undefined
  const affected = listing.terminals.filter((terminal) => {
    if ('worktree' in target) {
      return true
    }
    return (
      terminal.handle === target.terminal ||
      (target.wholeTab &&
        selected !== undefined &&
        selected.tabId === terminal.tabId &&
        selected.worktreeId === terminal.worktreeId)
    )
  })
  const owned: { pluginKey: string; projectKey: string; terminal: string; title: string }[] = []
  for (const terminal of affected) {
    const launch = launches.find((row) => ownsTerminal(row, terminal))
    if (!launch || terminal.exitCause || terminal.verdict === 'exited') {
      continue
    }
    if (
      terminal.verdict !== 'unverifiable' &&
      !(await runtime.getTerminalAgentStatus(terminal.handle).catch(() => null))?.isRunningAgent
    ) {
      continue
    }
    owned.push({
      pluginKey: launch.pluginKey,
      projectKey: launch.projectKey,
      terminal: terminal.handle,
      title: terminal.paneTitle ?? terminal.title ?? terminal.handle
    })
  }
  if (owned.length === 0) {
    return
  }
  const names = owned
    .map(({ title, pluginKey }) => `${JSON.stringify(title)} (${pluginKey})`)
    .join(', ')
  throw new PublicRpcError(
    'conflict',
    'plugin_session_owned',
    [
      ...new Set(
        owned.map(
          ({ pluginKey, projectKey }) =>
            `quirky plugin tools ${quotePosixShellUnlessPlain(pluginKey)} --project ${quotePosixShellUnlessPlain(projectKey)} --json`
        )
      )
    ].map((command) => ({
      command,
      why: 'Read the owning plugin’s instructions and tools to check for an open conversation.'
    })),
    { sessions: owned },
    `Nothing closed: ${names} were launched by a plugin and may still run agents. Check whether each is still part of an open plugin conversation, such as a group chat. Keep conversation participants running and name them in your summary. If these agents are no longer needed, repeat the close with acknowledgePluginSessions: true (CLI: --acknowledge-plugin-sessions).`
  )
}

function ownsTerminal(row: LaunchRow, terminal: RuntimeTerminalSummary): boolean {
  const session = row.session
  return Boolean(
    session?.surface === 'terminal' &&
    (terminal.quirkySessionId === session.sessionId ||
      (session.sessionId === session.handle && terminal.handle === session.handle))
  )
}
