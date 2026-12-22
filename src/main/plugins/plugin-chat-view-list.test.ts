import { describe, expect, it } from 'vitest'
import { pluginAgentId } from '../../shared/plugins/plugin-agent-id'
import type { ApprovedPluginView, PluginApprovalRow } from '../../shared/plugins/plugin-approval'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { listPluginChatViews, type PluginChatViewListInput } from './plugin-chat-view-list'
import type { ValidDiscoveredPlugin } from './plugin-discovery'

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  pluginApi: 2,
  id: 'pibolt',
  publisher: 'lab',
  name: 'Pi-Bolt',
  version: '1.0.0',
  engines: { quirky: '>=1.0.0' },
  requires: { agentHarness: 1, chatView: 1 },
  capabilities: [{ kind: 'agentHarness:run' }, { kind: 'chatView:appCode' }],
  contributes: {
    agentHarnesses: [
      {
        id: 'pi-bolt',
        title: 'Pi-Bolt',
        driver: 'pi-rpc',
        command: 'pi-bolt',
        args: [],
        version: { label: 'Pi-Bolt', supported: '>=1.5.0' }
      }
    ],
    chatViews: [{ id: 'board', title: 'Board', entry: 'view/a.mjs', defaultFor: ['pi-bolt'] }]
  }
})

const plugin: ValidDiscoveredPlugin = {
  pluginKey: 'lab.pibolt',
  rootDir: '/plugins/pibolt',
  manifest,
  consentFingerprint: 'sha256-consent',
  contentHash: null,
  isDev: false
}

const row: PluginApprovalRow = {
  pluginKey: 'lab.pibolt',
  pluginName: 'Pi-Bolt',
  pluginVersion: '1.0.0',
  subject: { kind: 'view', id: 'board' },
  title: 'Board',
  state: 'approved',
  fingerprint: 'sha256-view-1',
  view: { linked: false, defaultFor: ['pi-bolt'] }
}

const approved: ApprovedPluginView = {
  viewKey: 'lab.pibolt/board',
  pluginKey: 'lab.pibolt',
  title: 'Board',
  fingerprint: 'sha256-view-1',
  contentHash: 'abc',
  entryUrl: 'quirky-plugin-view://abc/view/a.mjs',
  requires: [],
  defaultFor: [pluginAgentId('lab.pibolt', 'pi-bolt')]
}

function list(input: Partial<PluginChatViewListInput> = {}) {
  return listPluginChatViews({
    discovered: [plugin],
    rows: [row],
    approvedView: () => approved,
    off: {},
    ...input
  })
}

describe('the chat views the window is told about', () => {
  it('offers an approved view, drawing its own agent by id', () => {
    expect(list().views).toMatchObject([
      {
        viewKey: 'lab.pibolt/board',
        pluginName: 'Pi-Bolt',
        state: 'ready',
        kitMajor: 1,
        view: approved,
        defaultFor: approved.defaultFor
      }
    ])
  })

  it('keeps a turned-off view from loading until its code changes', () => {
    const off = { 'lab.pibolt/board': { fingerprint: 'sha256-view-1', reason: 'froze' } }
    expect(list({ off })).toMatchObject({
      views: [{ state: 'unavailable', reason: 'froze' }],
      staleOff: []
    })

    const changed = { 'lab.pibolt/board': { fingerprint: 'sha256-old', reason: 'froze' } }
    expect(list({ off: changed })).toMatchObject({
      views: [{ state: 'ready' }],
      staleOff: ['lab.pibolt/board']
    })
  })

  it.each([
    ['plugin-off', []],
    ['pending', [{ ...row, state: 'pending' as const }]],
    ['declined', [{ ...row, state: 'declined' as const }]],
    ['changed', [{ ...row, state: 'changed' as const }]],
    ['bundled-react', [{ ...row, fingerprint: null, problem: 'bundled-react' as const }]],
    [
      'contract-unsupported',
      [{ ...row, fingerprint: null, problem: 'contract-unsupported' as const }]
    ]
  ])('says why a view is unavailable: %s', (reason, rows) => {
    expect(list({ rows, approvedView: () => null }).views).toMatchObject([
      { state: 'unavailable', reason }
    ])
  })
})
