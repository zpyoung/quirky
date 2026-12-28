import type { AgentLaunchSettings } from '../../shared/agent-launch-settings'
import type { TuiAgent } from '../../shared/tui-agent'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import {
  AGENT_SESSION_AGENTS_METHOD,
  decodeAgentSessionAgentsResult,
  type AgentSessionAgentsResult
} from '../../shared/agent-session-registered-agents'
import { PI_BOLT_AGENT_ID } from '../../shared/plugins/pi-bolt-agent-id'
import {
  AGENT_SESSION_AVAILABILITY_METHOD,
  decodeAgentSessionAvailabilityFrame
} from '../../shared/agent-session-agent-availability'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY } from '../../shared/structured-agent-session-surface-capabilities'
import { isLocalExecutionHost } from '../../shared/execution-host'
import type { RuntimeStatus, RuntimeWorktreeRecord } from '../../shared/runtime-types'
import type { CommandHandler } from '../dispatch'
import { printResult } from '../format'
import type { RuntimeClient } from '../runtime/client'
import { getOptionalWorktreeSelector } from '../selectors'
import { PI_BOLT_CLI_AGENT } from '../agent-launch-request'

type InstalledAgent = { id: string; name: string; default: boolean }
type InstalledAgentsResult = { agents: InstalledAgent[] }

/** A host's launch settings as this handler reads them. The Pi-Bolt projections are present
 *  only when pertinent — `piBoltEnabled` when Pi-Bolt is turned off, `piBoltDefault` when it
 *  is the selected default — and absent entirely on hosts that predate them.
 *  `disabledTuiAgents` never names Pi-Bolt and is not read for it. */
type InstalledSettings = AgentLaunchSettings & {
  piBoltEnabled?: unknown
  piBoltDefault?: unknown
}

const PI_BOLT_AVAILABILITY_WAIT_MS = 5_000

async function readAgentLaunchSettings(client: RuntimeClient): Promise<InstalledSettings | null> {
  try {
    return (await client.call<{ settings: InstalledSettings }>('settings.getAgentLaunch')).result
      .settings
  } catch {
    // hosts without this method still list detected agents, unfiltered
    return null
  }
}

/** Whether this host provides Quirky's canonical Pi-Bolt agent, by its registered id alone.
 *  A host that cannot list its registered agents, or lists none under that id, provides no
 *  Pi-Bolt row: unavailable is never reported as installed. */
async function readPiBoltProvided(client: RuntimeClient): Promise<boolean> {
  try {
    const response = await client.call<AgentSessionAgentsResult>(AGENT_SESSION_AGENTS_METHOD, {})
    const agents = decodeAgentSessionAgentsResult(response.result)
    return agents?.some((agent) => agent.agent === PI_BOLT_AGENT_ID) ?? false
  } catch {
    return false
  }
}

/** Whether the host's authoritative availability snapshot refuses Pi-Bolt. Only a host
 *  advertising the availability capability is asked, and only its first complete frame
 *  counts: `refused` (or a snapshot omitting Pi-Bolt) refuses, `available` and `unknown`
 *  do not. A host advertising the capability but giving no readable verdict fails closed;
 *  an older host without it has no verdict to respect, and the roster plus settings above
 *  remain its gates. */
async function readPiBoltRefused(client: RuntimeClient): Promise<boolean> {
  let capabilities: readonly string[]
  try {
    capabilities = (await client.call<RuntimeStatus>('status.get')).result.capabilities ?? []
  } catch {
    return false
  }
  if (!capabilities.includes(STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY)) {
    return false
  }
  const stop = new AbortController()
  let refused: boolean | undefined
  try {
    await client.stream(
      AGENT_SESSION_AVAILABILITY_METHOD,
      {},
      (frame) => {
        if (refused !== undefined) {
          return
        }
        const agents = decodeAgentSessionAvailabilityFrame(frame)
        if (!agents) {
          return
        }
        const row = agents.get(PI_BOLT_AGENT_ID)
        refused = row ? row.state === 'refused' : true
        stop.abort()
      },
      { signal: stop.signal, timeoutMs: PI_BOLT_AVAILABILITY_WAIT_MS }
    )
  } catch {
    // Aborted after the verdict frame, or the stream failed; the verdict (if any) stands.
  }
  return refused ?? true
}

function formatInstalled({ agents }: InstalledAgentsResult): string {
  if (agents.length === 0) {
    return 'No enabled agent CLIs found on this host.'
  }
  return agents
    .map((agent) => `${agent.id.padEnd(20)} ${agent.name}${agent.default ? ' (default)' : ''}`)
    .join('\n')
}

export const AGENT_INSTALLED_HANDLERS: Record<string, CommandHandler> = {
  'agent installed': async ({ flags, client, cwd, json }) => {
    const selector = await getOptionalWorktreeSelector(flags, 'worktree', cwd, client)
    const shownWorktree = selector
      ? (
          await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
            worktree: selector,
            matchFolderWorkspaces: true
          })
        ).result.worktree
      : undefined
    const worktreeId = shownWorktree?.id
    const [response, settings, piBoltProvided] = await Promise.all([
      client.call<TuiAgent[]>('preflight.detectAgents', worktreeId ? { worktreeId } : {}),
      readAgentLaunchSettings(client),
      readPiBoltProvided(client)
    ])
    const disabled = new Set(settings?.disabledTuiAgents ?? [])
    const agents: InstalledAgent[] = response.result
      .filter((id) => !disabled.has(id))
      .map((id) => ({
        id,
        name: TUI_AGENT_DISPLAY_NAMES[id] ?? id,
        default: settings?.defaultTuiAgent === id
      }))
    // The roster and settings above describe this runtime's own host. With a worktree
    // selector the detected agents come from that workspace's execution host, so Pi-Bolt
    // is listed only when that host is provably this one: an SSH/runtime worktree, or one
    // whose host an older host does not name, fails closed rather than borrowing the
    // local verdict. Without a selector the runtime itself is the execution host.
    const piBoltCandidate =
      piBoltProvided &&
      settings?.piBoltEnabled !== false &&
      (!shownWorktree || isLocalExecutionHost(shownWorktree.hostId))
    if (piBoltCandidate && !(await readPiBoltRefused(client))) {
      agents.push({
        id: PI_BOLT_CLI_AGENT,
        name: 'Pi-Bolt',
        default: settings?.piBoltDefault === true
      })
    }
    printResult<InstalledAgentsResult>({ ...response, result: { agents } }, json, formatInstalled)
  }
}
