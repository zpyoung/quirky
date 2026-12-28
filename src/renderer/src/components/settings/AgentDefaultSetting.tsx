import { Check } from 'lucide-react'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { AgentCatalogEntry } from '@/lib/agent-catalog'
import { AgentIcon, ChatProviderIcon } from '@/lib/agent-catalog'
import { PluginAgentIcon } from '@/lib/plugin-agent-icon'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { SettingsSubsectionHeader } from './SettingsFormControls'

function DefaultAgentPill({
  active,
  onClick,
  children,
  title
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
  title?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={title}
      className={cn(
        'inline-flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50',
        active
          ? 'border-muted-foreground/40 bg-accent font-medium text-accent-foreground'
          : 'border-border bg-background/50 text-muted-foreground hover:border-muted-foreground/35 hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}

export function AgentDefaultSetting({
  defaultAgent,
  detectedIds,
  enabledDetectedAgents,
  catalog,
  description,
  chat,
  piBolt,
  onSetDefault
}: {
  defaultAgent: TuiAgent | 'blank' | null
  detectedIds: Set<string> | null
  enabledDetectedAgents: AgentCatalogEntry[]
  catalog: AgentCatalogEntry[]
  description: string
  /** Offered where Chat can be the default agent; selecting it leaves the stored agent alone. */
  chat?: { selected: boolean; onSelect: () => void }
  piBolt?: { selected: boolean; onSelect: () => void }
  onSetDefault: (agent: TuiAgent | 'blank' | null) => void
}): React.JSX.Element {
  const storedDefaultAgent =
    defaultAgent !== null && defaultAgent !== 'blank'
      ? catalog.find((agent) => agent.id === defaultAgent)
      : undefined
  const chatSelected = chat?.selected === true || piBolt?.selected === true
  const autoActive = !chatSelected && defaultAgent === null
  const defaultAgentPills =
    storedDefaultAgent && !enabledDetectedAgents.some((agent) => agent.id === storedDefaultAgent.id)
      ? [...enabledDetectedAgents, storedDefaultAgent]
      : enabledDetectedAgents

  return (
    <section data-settings-row="" className="space-y-4">
      <SettingsSubsectionHeader
        settingKeys={chat ? ['defaultTuiAgent', 'defaultAgentOpensChat'] : undefined}
        title={translate('auto.components.settings.AgentsPane.385212c7a1', 'Default Agent')}
        description={description}
      />
      <div className="flex flex-wrap gap-2">
        <DefaultAgentPill
          active={autoActive}
          onClick={() => onSetDefault(autoActive ? 'blank' : null)}
        >
          {autoActive && <Check className="size-3.5" />}
          {translate('auto.components.settings.AgentsPane.92033495ff', 'Auto')}
        </DefaultAgentPill>
        {chat ? (
          <DefaultAgentPill active={chat.selected} onClick={chat.onSelect}>
            <ChatProviderIcon engine={null} size={14} />
            {translate('settings.agents.defaultChat', 'Chat')}
            {chat.selected && <Check className="size-3.5" />}
          </DefaultAgentPill>
        ) : null}
        {piBolt && (
          <DefaultAgentPill active={piBolt.selected} onClick={piBolt.onSelect}>
            <PluginAgentIcon agent={PI_BOLT_AGENT_ID} executionHostId="local" />
            Pi-Bolt
            {piBolt.selected && <Check className="size-3.5" />}
          </DefaultAgentPill>
        )}
        {defaultAgentPills.map((agent) => {
          const isActive = !chatSelected && defaultAgent === agent.id
          const isUndetected = detectedIds !== null && !detectedIds.has(agent.id)
          return (
            <DefaultAgentPill
              key={agent.id}
              active={isActive}
              onClick={() => onSetDefault(isActive ? 'blank' : agent.id)}
              title={
                isUndetected
                  ? translate(
                      'auto.components.settings.AgentsPane.storedDefaultUndetected',
                      'Saved as your default, but not detected right now'
                    )
                  : undefined
              }
            >
              <AgentIcon agent={agent.id} size={14} />
              {agent.label}
              {isActive && <Check className="size-3.5" />}
            </DefaultAgentPill>
          )
        })}
      </div>
    </section>
  )
}
