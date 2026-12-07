import { describe, expect, it } from 'vitest'
import type { AgentSessionModelOption } from '../../../../../shared/agent-session-wire'
import type { ConsultRosterPeer } from '../../../../../shared/rpc-contract/consult-params'
import { adHocHarnessesOfRoster, buildPeerSuggestions } from './peer-suggestions'
import { isPickable } from './SuggestionList'

const peer = (name: string, extra: Partial<ConsultRosterPeer> = {}): ConsultRosterPeer => ({
  key: `saved:${name}`,
  name,
  agent: 'omp',
  model: `${name}-1`,
  effort: 'xhigh',
  color: 'peer-1',
  saved: true,
  unavailableReason: null,
  ...extra
})

const adHocRow = (agent: 'claude' | 'codex' | 'omp', unavailableReason: string | null = null) =>
  peer(`${agent}/`, {
    key: `ad-hoc:${agent}/`,
    agent,
    model: '',
    effort: null,
    color: 'peer-4',
    saved: false,
    unavailableReason
  })

const model = (id: string): AgentSessionModelOption => ({
  id,
  label: id,
  isDefault: false,
  efforts: []
})

const base = {
  harnesses: [{ agent: 'claude', unavailableReason: null }],
  modelsOf: () => null,
  catalogSettled: () => true
}

describe('rankSavedPeers', () => {
  it('lists sol before neon for @@s (SC-1)', () => {
    const rows = buildPeerSuggestions({ ...base, query: 's', peers: [peer('neon'), peer('sol')] })
    expect(
      rows.filter((r) => r.source === 'peer' && r.insert === 'pill').map((r) => r.label)
    ).toEqual(['@@sol', '@@neon'])
  })
})

describe('buildPeerSuggestions', () => {
  it('describes a saved peer as harness · model · effort and disables an unavailable one', () => {
    const rows = buildPeerSuggestions({
      ...base,
      query: '',
      peers: [peer('sol'), peer('neon', { unavailableReason: "omp isn't installed on this host" })]
    })
    expect(rows[0]).toMatchObject({ detail: 'omp · sol-1 · xhigh' })
    const neon = rows[1]
    expect(neon && isPickable(neon)).toBe(false)
  })

  it("marks a saved peer's row with its color and leaves the ad hoc rows without one", () => {
    const rows = buildPeerSuggestions({
      ...base,
      query: '',
      peers: [peer('sol', { color: 'peer-6' })]
    })
    expect(rows.map((row) => (row.source === 'peer' ? (row.color ?? null) : null))).toEqual([
      'peer-6',
      null
    ])
  })

  it('shows the save-one hint above the ad hoc group when nothing is saved (SC-4)', () => {
    const roster = [adHocRow('claude')]
    const rows = buildPeerSuggestions({
      ...base,
      query: '',
      peers: roster,
      harnesses: adHocHarnessesOfRoster(roster)
    })
    expect(rows.map((r) => [r.source, r.label])).toEqual([
      ['note', 'No saved peers yet · save one in Settings'],
      ['peer', '@@claude/']
    ])
  })

  it('takes the ad hoc rows from the host roster, keeping its unavailable reason', () => {
    const roster = [
      peer('sol'),
      adHocRow('omp'),
      adHocRow('codex', "Codex isn't installed on this host"),
      peer('codex/gpt-6', { key: 'ad-hoc:codex/gpt-6', agent: 'codex', saved: false })
    ]
    const rows = buildPeerSuggestions({
      ...base,
      query: '',
      peers: roster,
      harnesses: adHocHarnessesOfRoster(roster)
    })
    expect(rows.map((r) => [r.label, isPickable(r)])).toEqual([
      ['@@sol', true],
      ['@@omp/', true],
      ['@@codex/', false]
    ])
  })

  it('offers only eligible harnesses ad hoc, disabling an unavailable one with its reason', () => {
    const rows = buildPeerSuggestions({
      ...base,
      query: '',
      peers: [],
      harnesses: [
        { agent: 'claude', unavailableReason: "Claude Code isn't installed on this host" },
        { agent: 'codex', unavailableReason: null },
        { agent: 'pi', unavailableReason: null }
      ]
    })
    const adHoc = rows.filter((r) => r.source === 'peer')
    expect(adHoc.map((r) => r.label)).toEqual(['@@claude/', '@@codex/'])
    expect(adHoc.map(isPickable)).toEqual([false, true])
    expect(adHoc[1]).toMatchObject({ insert: 'text', token: 'codex/' })
  })

  it('lists a harness models once the query holds a slash, dropping ids the grammar cannot spell', () => {
    const rows = buildPeerSuggestions({
      ...base,
      query: 'claude/op',
      peers: [peer('sol')],
      modelsOf: () => [model('opus-4.1'), model('opus 5'), model('sonnet'), model('opus-')]
    })
    expect(rows.map((r) => [r.label, r.source === 'peer' ? r.insert : null])).toEqual([
      ['@@claude/opus-4.1', 'pill']
    ])
  })

  it('shows a loading row until the catalog settles, then an empty note', () => {
    const query = 'claude/'
    const loading = buildPeerSuggestions({ ...base, query, peers: [], catalogSettled: () => false })
    expect(loading.map((r) => r.source)).toEqual(['note'])
    expect(loading.every((r) => !isPickable(r))).toBe(true)
    expect(buildPeerSuggestions({ ...base, query, peers: [] })[0]?.label).toContain('No models')
  })
})
