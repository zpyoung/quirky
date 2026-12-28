import { Bot } from 'lucide-react'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import { getAgentCatalog } from '@/lib/agent-catalog'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import type { DashboardCard, DashboardSpawnAgentArgs } from '../../../../shared/dashboard-snapshot'
import { parseExecutionHostId } from '../../../../shared/execution-host'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { translate } from '@/i18n/i18n'

export function DashboardAgentLaunchPicker({
  card,
  available,
  piBoltLaunchable,
  onLaunch
}: {
  card: DashboardCard
  available: readonly TuiAgent[]
  /** The card workspace's host can run Quirky's Pi-Bolt plugin as a chat. */
  piBoltLaunchable?: boolean
  onLaunch: (args: DashboardSpawnAgentArgs) => void
}) {
  const owner = parseExecutionHostId(card.executionHostId)
  const target: AgentDetectionTarget =
    owner?.kind === 'runtime'
      ? { kind: 'runtime', environmentId: owner.environmentId, worktreeId: card.worktreeId }
      : owner?.kind === 'ssh'
        ? { kind: 'ssh', connectionId: owner.targetId }
        : { kind: 'local', worktreeId: card.worktreeId }
  return (
    <AgentLaunchPicker
      target={target}
      detectedAgents={available}
      agents={getAgentCatalog().filter(({ id }) => available.includes(id))}
      allowPiBolt={piBoltLaunchable === true}
      value={{ agent: available[0] ?? null }}
      triggerIcon={<Bot className="size-3.5" />}
      ariaLabel={translate(
        'auto.components.dashboard.popout.DashboardAgentLaunchPicker.915849ae76',
        'New agent in this workspace'
      )}
      onValueChange={({ agent, engine, overrides }) => {
        if (agent === 'chat') {
          // Pi-Bolt only, as a chat: any other engine opens nothing.
          if (engine === PI_BOLT_AGENT_ID) {
            onLaunch({
              worktreeId: card.worktreeId,
              executionHostId: card.executionHostId,
              agent: 'chat',
              engine: PI_BOLT_AGENT_ID,
              launchOverrides: overrides
            })
          }
        } else if (isTuiAgent(agent)) {
          onLaunch({
            worktreeId: card.worktreeId,
            executionHostId: card.executionHostId,
            agent,
            launchOverrides: overrides
          })
        }
      }}
    />
  )
}
