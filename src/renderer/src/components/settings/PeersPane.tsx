import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY } from '../../../../shared/consult/consult-capability'
import {
  CONSULT_BUDGET_PER_MESSAGE_MAX,
  CONSULT_BUDGET_PER_MESSAGE_MIN,
  DEBATE_ROUNDS_MAX,
  DEBATE_ROUNDS_MIN,
  resolveConsultBudgetPerMessage,
  resolveDebateDefaultRounds
} from '../../../../shared/consult/consult-limits'
import { normalizeSavedPeers, type SavedPeer } from '../../../../shared/consult/consult-saved-peer'
import { normalizeDelegationRoutingPreferences } from '../../../../shared/delegation/delegation-model-routing'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import { useHostHarnessCatalog } from '../chat/composer/use-host-harness-catalog'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import { DelegationRoutingSettings } from './DelegationRoutingSettings'
import { PeerEditorDialog } from './PeerEditorDialog'
import { PeersList } from './PeersList'
import { SearchableSetting } from './SearchableSetting'
import { NumberField } from './SettingsFormControls'
import { getPeersPaneSearchEntries } from './peers-search'
import { matchesSettingsSearch } from './settings-search'
import { useAppStore } from '../../store'

const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }

type PeersPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

type EditorState = { peer: SavedPeer | null } | null

/**
 * Settings > Peers: the named harness and model pairs a chat's agent or owner can consult or
 * debate with, plus the per-message consult budget and default debate rounds.
 */
export function PeersPane({ settings, updateSettings }: PeersPaneProps): React.JSX.Element {
  const searchQuery = useAppStore((s) => s.settingsSearchQuery)
  const searchEntries = getPeersPaneSearchEntries()
  const catalog = useHostHarnessCatalog(LOCAL_TARGET, { hold: true })
  const hostSupportsRounds = useStructuredAgentSessionHostCapability(
    LOCAL_TARGET,
    AGENT_SESSION_CONSULT_RUNTIME_CAPABILITY
  )
  const confirm = useConfirmationDialog()
  const [editor, setEditor] = useState<EditorState>(null)
  const peers = useMemo(() => normalizeSavedPeers(settings.consultPeers), [settings.consultPeers])
  const routing = useMemo(
    () => normalizeDelegationRoutingPreferences(settings.delegationRouting),
    [settings.delegationRouting]
  )

  if (!matchesSettingsSearch(searchQuery, searchEntries)) {
    return <div />
  }

  const isInstalled = (agent: string): boolean => {
    const entry = catalog.roster.find((row) => row.agent === agent)
    return entry === undefined || entry.state === 'available'
  }

  const savePeer = (peer: SavedPeer): void => {
    const exists = peers.some((existing) => existing.id === peer.id)
    void updateSettings({
      consultPeers: exists
        ? peers.map((existing) => (existing.id === peer.id ? peer : existing))
        : [...peers, peer]
    })
    setEditor(null)
  }

  const removePeer = async (peer: SavedPeer): Promise<void> => {
    const confirmed = await confirm({
      title: translate('components.settings.peers.deleteTitle', 'Delete "{{name}}"?', {
        name: peer.name
      }),
      description: translate(
        'components.settings.peers.deleteDescription',
        'This peer will be removed from your saved list. Chats that already consulted it keep their history.'
      ),
      confirmLabel: translate('components.settings.peers.delete', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (confirmed) {
      void updateSettings({ consultPeers: peers.filter((existing) => existing.id !== peer.id) })
    }
  }

  return (
    <SearchableSetting
      title={searchEntries[0].title}
      description={searchEntries[0].description}
      keywords={searchEntries[0].keywords}
      forceVisible
      className="space-y-5 py-2"
    >
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium">
            {translate('components.settings.peers.savedPeers', 'Saved peers')}
          </h3>
          {peers.length > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditor({ peer: null })}
            >
              <Plus />
              {translate('components.settings.peers.add', 'Add peer')}
            </Button>
          ) : null}
        </div>
        <PeersList
          peers={peers}
          isInstalled={isInstalled}
          onAdd={() => setEditor({ peer: null })}
          onEdit={(peer) => setEditor({ peer })}
          onRemove={(peer) => void removePeer(peer)}
        />
      </div>

      <NumberField
        label={translate('components.settings.peers.budgetLabel', 'Consults per message')}
        description={translate(
          'components.settings.peers.budgetDescription',
          'How many consults the lead agent may start for each message you send.'
        )}
        value={resolveConsultBudgetPerMessage(settings.consultBudgetPerMessage)}
        min={CONSULT_BUDGET_PER_MESSAGE_MIN}
        max={CONSULT_BUDGET_PER_MESSAGE_MAX}
        integer
        onChange={(consultBudgetPerMessage) => {
          void updateSettings({ consultBudgetPerMessage })
        }}
      />

      <NumberField
        settingKey="debateDefaultRounds"
        label={translate('components.settings.peers.roundsLabel', 'Default debate rounds')}
        description={
          hostSupportsRounds
            ? translate(
                'components.settings.peers.roundsDescription',
                'Rounds a /debate runs when you name none.'
              )
            : translate(
                'components.settings.peers.roundsUnsupported',
                'This host needs an update before it can save a default.'
              )
        }
        value={resolveDebateDefaultRounds(settings.debateDefaultRounds)}
        min={DEBATE_ROUNDS_MIN}
        max={DEBATE_ROUNDS_MAX}
        integer
        disabled={!hostSupportsRounds}
        onChange={(debateDefaultRounds) => {
          void updateSettings({ debateDefaultRounds })
        }}
      />

      <DelegationRoutingSettings
        preferences={routing}
        catalog={catalog}
        onChange={(delegationRouting) => {
          void updateSettings({ delegationRouting })
        }}
      />

      {editor ? (
        <PeerEditorDialog
          key={editor.peer?.id ?? 'new'}
          open
          peer={editor.peer}
          peers={peers}
          catalog={catalog}
          onOpenChange={(open) => {
            if (!open) {
              setEditor(null)
            }
          }}
          onSave={savePeer}
        />
      ) : null}
    </SearchableSetting>
  )
}
