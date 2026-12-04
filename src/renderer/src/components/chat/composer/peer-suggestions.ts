import { translate } from '@/i18n/i18n'
import type { AgentSessionModelOption } from '../../../../../shared/agent-session-wire'
import { isPeerEligibleAgent } from '../../../../../shared/consult/consult-peer-eligibility'
import type { ConsultRosterPeer } from '../../../../../shared/rpc-contract/consult-params'
import type { Suggestion } from './SuggestionList'

/** A harness an ad hoc peer can run on; `unavailableReason` is the picker's words, null when it can. */
export type PeerHarnessOption = { agent: string; unavailableReason: string | null }

/** The host's row for a harness the owner can consult ad hoc: unsaved and not yet bound to a model. */
export function isAdHocHarnessRow(peer: ConsultRosterPeer): boolean {
  return !peer.saved && peer.model === ''
}

/** The ad hoc harnesses the host's roster offers, with the host's wording for an unavailable one. */
export function adHocHarnessesOfRoster(peers: readonly ConsultRosterPeer[]): PeerHarnessOption[] {
  return peers.filter(isAdHocHarnessRow).map((peer) => ({
    agent: peer.agent,
    unavailableReason: peer.unavailableReason
  }))
}

/** The model ids the `@@<harness>/<model>` grammar can spell. */
const SPELLABLE_MODEL = /^[A-Za-z0-9._:-]*[A-Za-z0-9]$/

/** Saved peers ordered by how well they match `query`: name prefix, then name substring, then the
 *  rest. Never filters, so `@@s` still offers every peer; ties keep their saved order. */
export function rankSavedPeers<T extends { name: string }>(
  peers: readonly T[],
  query: string
): T[] {
  const wanted = query.toLowerCase()
  const tier = (name: string): number => {
    const lower = name.toLowerCase()
    return lower.startsWith(wanted) ? 0 : lower.includes(wanted) ? 1 : 2
  }
  return peers
    .map((peer, index) => ({ peer, index, tier: tier(peer.name) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map(({ peer }) => peer)
}

function savedPeerRows(peers: readonly ConsultRosterPeer[], query: string): Suggestion[] {
  const group = translate('components.chat.composer.peerGroupSaved', 'Saved peers')
  const rows = rankSavedPeers(
    peers.filter((peer) => peer.saved),
    query
  ).map((peer): Suggestion => ({
    id: `peer:saved:${peer.key}`,
    group,
    label: `@@${peer.name}`,
    detail: [peer.agent, peer.model, peer.effort].filter(Boolean).join(' · '),
    source: 'peer',
    token: peer.name,
    insert: 'pill',
    ...(peer.unavailableReason === null ? {} : { disabledReason: peer.unavailableReason })
  }))
  return rows.length > 0
    ? rows
    : [
        {
          id: 'peer:no-saved',
          group,
          label: translate(
            'components.chat.composer.peerNoSaved',
            'No saved peers yet · save one in Settings'
          ),
          source: 'note'
        }
      ]
}

function adHocHarnessRows(harnesses: readonly PeerHarnessOption[]): Suggestion[] {
  return harnesses
    .filter((harness) => isPeerEligibleAgent(harness.agent))
    .map((harness): Suggestion => ({
      id: `peer:harness:${harness.agent}`,
      group: translate('components.chat.composer.peerGroupAdHoc', 'Ad hoc on this host'),
      label: `@@${harness.agent}/`,
      detail: translate('components.chat.composer.peerPickModel', 'pick a model'),
      source: 'peer',
      token: `${harness.agent}/`,
      insert: 'text',
      ...(harness.unavailableReason === null ? {} : { disabledReason: harness.unavailableReason })
    }))
}

function modelRows(
  agent: string,
  typedModel: string,
  models: readonly AgentSessionModelOption[] | null,
  settled: boolean
): Suggestion[] {
  const group = translate('components.chat.composer.peerGroupModels', 'Models of {{agent}}', {
    agent
  })
  if (models === null) {
    return [
      {
        id: `peer:models:${agent}:status`,
        group,
        label: settled
          ? translate('components.chat.composer.peerNoModels', 'No models listed for {{agent}}', {
              agent
            })
          : translate('components.chat.composer.peerModelsLoading', 'Loading models…'),
        source: 'note'
      }
    ]
  }
  const wanted = typedModel.toLowerCase()
  return models
    .filter((model) => SPELLABLE_MODEL.test(model.id))
    .filter((model) => model.id.toLowerCase().includes(wanted))
    .map((model): Suggestion => ({
      id: `peer:model:${agent}/${model.id}`,
      group,
      label: `@@${agent}/${model.id}`,
      ...(model.label && model.label !== model.id ? { detail: model.label } : {}),
      source: 'peer',
      token: `${agent}/${model.id}`,
      insert: 'pill'
    }))
}

/**
 * The `@@` picker rows for `query`. Without a `/` it lists saved peers (ranked) then one ad hoc row
 * per eligible harness; once the query holds `<harness>/` it lists that harness's models instead.
 */
export function buildPeerSuggestions(input: {
  query: string
  peers: readonly ConsultRosterPeer[]
  harnesses: readonly PeerHarnessOption[]
  modelsOf: (agent: string) => readonly AgentSessionModelOption[] | null
  catalogSettled: (agent: string) => boolean
}): Suggestion[] {
  const slash = input.query.indexOf('/')
  if (slash !== -1) {
    const agent = input.query.slice(0, slash)
    const harness = input.harnesses.find((entry) => entry.agent === agent)
    if (!harness || !isPeerEligibleAgent(agent) || harness.unavailableReason !== null) {
      return []
    }
    return modelRows(
      agent,
      input.query.slice(slash + 1),
      input.modelsOf(agent),
      input.catalogSettled(agent)
    )
  }
  return [...savedPeerRows(input.peers, input.query), ...adHocHarnessRows(input.harnesses)]
}
