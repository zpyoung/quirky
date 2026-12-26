import { useState } from 'react'
import { X } from 'lucide-react'
import {
  DELEGATION_ROUTING_ROLES,
  type DelegationModelRef,
  type DelegationRoutingPreferences,
  type DelegationRoutingRole
} from '../../../../shared/delegation/delegation-model-routing'
import { isPeerEligibleAgent } from '../../../../shared/consult/consult-peer-eligibility'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { translate } from '@/i18n/i18n'
import type { HostHarnessCatalog } from '../chat/composer/use-host-harness-catalog'
import { Button } from '../ui/button'
import { Label } from '../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { Switch } from '../ui/switch'
import { NumberField } from './SettingsFormControls'

const ROLE_WORDS: Record<DelegationRoutingRole, string> = {
  planning: 'Planning',
  implementation: 'Implementation',
  exploration: 'Exploration',
  tests: 'Tests',
  independent_review: 'Independent review',
  difficult_debugging: 'Difficult debugging',
  summarization: 'Summarization'
}

type RoutingRowProps = {
  label: string
  value: DelegationModelRef | undefined
  catalog: HostHarnessCatalog
  onPick: (ref: DelegationModelRef | null) => void
}

/** One preferred model for a role: pick a harness, then one of its models. Clears to no preference. */
function RoutingRow({ label, value, catalog, onPick }: RoutingRowProps): React.JSX.Element {
  const [agent, setAgent] = useState(value?.agent ?? '')
  const models = agent ? (catalog.modelsOf(agent) ?? []) : []
  const eligible = catalog.harnesses.filter((entry) => isPeerEligibleAgent(entry.agent))
  const pickAgent = (next: string): void => {
    setAgent(next)
    catalog.prepare(next)
    onPick(null)
  }
  return (
    <div className="flex items-center gap-2">
      <Label className="w-44 shrink-0">{label}</Label>
      <Select value={agent || undefined} onValueChange={pickAgent}>
        <SelectTrigger className="w-40">
          <SelectValue
            placeholder={translate('components.settings.peers.routingHarness', 'Any harness')}
          />
        </SelectTrigger>
        <SelectContent>
          {eligible.map((entry) => (
            <SelectItem key={entry.agent} value={entry.agent}>
              {structuredAgentLabel(entry.agent)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={value?.model || undefined}
        onValueChange={(model) => agent && onPick({ agent, model })}
        disabled={!agent}
      >
        <SelectTrigger className="w-52">
          <SelectValue
            placeholder={translate('components.settings.peers.routingModel', 'Lead’s model')}
          />
        </SelectTrigger>
        <SelectContent>
          {models.map((entry) => (
            <SelectItem key={entry.id} value={entry.id}>
              {entry.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {value ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={translate('components.settings.peers.routingClear', 'Clear preference')}
          onClick={() => {
            setAgent('')
            onPick(null)
          }}
        >
          <X />
        </Button>
      ) : null}
    </div>
  )
}

type DelegationRoutingSettingsProps = {
  preferences: DelegationRoutingPreferences
  catalog: HostHarnessCatalog
  onChange: (preferences: DelegationRoutingPreferences) => void
}

/**
 * Settings > Peers: which approved model a delegated task runs by role, and whether routing and
 * shadow retention suggestions are on. A task keeps its named model or defers; routing never
 * silently swaps in a model outside these preferences and the lead's own.
 */
export function DelegationRoutingSettings({
  preferences,
  catalog,
  onChange
}: DelegationRoutingSettingsProps): React.JSX.Element {
  const setRole = (role: DelegationRoutingRole, ref: DelegationModelRef | null): void => {
    const roles = { ...preferences.roles }
    if (ref) {
      roles[role] = [ref]
    } else {
      delete roles[role]
    }
    onChange({ ...preferences, roles })
  }
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">
          {translate('components.settings.peers.routingTitle', 'Delegated model routing')}
        </h3>
        <p className="text-xs text-muted-foreground">
          {translate(
            'components.settings.peers.routingDescription',
            'The model a delegated task runs, by role. Each task card shows the model chosen, why, its fallback and expected cost. A task whose named or preferred model cannot run here is deferred to the lead, never silently moved to another provider.'
          )}
        </p>
      </div>

      <label className="flex items-center justify-between gap-3">
        <span className="text-sm">
          {translate('components.settings.peers.routingEnabled', 'Route by role')}
        </span>
        <Switch
          checked={preferences.enabled}
          onCheckedChange={(enabled) => onChange({ ...preferences, enabled })}
          aria-label={translate('components.settings.peers.routingEnabled', 'Route by role')}
        />
      </label>
      <label className="flex items-center justify-between gap-3">
        <span className="text-sm">
          {translate('components.settings.peers.shadowRetention', 'Shadow retention suggestions')}
        </span>
        <Switch
          checked={preferences.shadowRetention}
          onCheckedChange={(shadowRetention) => onChange({ ...preferences, shadowRetention })}
          aria-label={translate(
            'components.settings.peers.shadowRetention',
            'Shadow retention suggestions'
          )}
        />
      </label>
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.settings.peers.shadowRetentionDescription',
          'In shadow mode, trajectory evidence can suggest what to retain after compaction. Suggestions are shown and compared with what actually happened; live model inputs never change.'
        )}
      </p>

      {DELEGATION_ROUTING_ROLES.map((role) => (
        <RoutingRow
          key={role}
          label={ROLE_WORDS[role]}
          value={preferences.roles[role]?.[0]}
          catalog={catalog}
          onPick={(ref) => setRole(role, ref)}
        />
      ))}
      <RoutingRow
        label={translate('components.settings.peers.routingFallback', 'Fallback model')}
        value={preferences.fallback[0]}
        catalog={catalog}
        onPick={(ref) => onChange({ ...preferences, fallback: ref ? [ref] : [] })}
      />

      <NumberField
        label={translate(
          'components.settings.peers.routingBudget',
          'Shared delegation budget (USD)'
        )}
        description={translate(
          'components.settings.peers.routingBudgetDescription',
          'One cap across a lead’s delegated tasks. 0 means no cap here; each task keeps its own budget too.'
        )}
        value={preferences.budgetMicros === null ? 0 : preferences.budgetMicros / 1_000_000}
        min={0}
        max={100}
        step={0.5}
        onChange={(usd) =>
          onChange({
            ...preferences,
            budgetMicros: usd > 0 ? Math.round(usd * 1_000_000) : null
          })
        }
      />
    </div>
  )
}
