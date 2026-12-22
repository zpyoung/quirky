import { describe, expect, it } from 'vitest'
import type { PluginChatViewListEntry } from '../../../../shared/plugins/plugin-chat-view'
import {
  selectPluginChatView,
  type PluginChatViewSelection,
  type ReadyPluginChatView
} from './plugin-chat-view-selection'

function ready(viewKey: string, defaultFor: string[] = []): ReadyPluginChatView {
  return {
    viewKey,
    pluginKey: viewKey.split('/')[0]!,
    pluginName: viewKey,
    viewId: 'board',
    title: viewKey,
    defaultFor,
    state: 'ready',
    kitMajor: 1,
    view: {
      viewKey,
      pluginKey: viewKey,
      title: viewKey,
      fingerprint: 'sha256-1',
      contentHash: 'abc',
      entryUrl: `quirky-plugin-view://abc/${viewKey}.mjs`,
      requires: [],
      defaultFor
    }
  }
}

const off = (
  reason: Extract<PluginChatViewListEntry, { state: 'unavailable' }>['reason']
): PluginChatViewListEntry => {
  const { view: _view, kitMajor: _kitMajor, ...entry } = ready('lab.own/board', ['mine'])
  return { ...entry, state: 'unavailable', reason }
}

const VIEWS = [ready('lab.own/board', ['mine']), ready('lab.other/board')]

function select(
  input: Partial<Parameters<typeof selectPluginChatView>[0]> = {}
): PluginChatViewSelection {
  return selectPluginChatView({
    views: VIEWS,
    agent: 'mine',
    choice: undefined,
    agentSetting: undefined,
    problemFor: () => null,
    ...input
  })
}

const drawn = (selection: PluginChatViewSelection): string => selection.view?.viewKey ?? 'builtin'

describe('which view draws a chat', () => {
  it('takes the menu choice, then the agent setting, then the default, then the built-in one', () => {
    expect(drawn(select({ choice: 'lab.other/board', agentSetting: 'builtin' }))).toBe(
      'lab.other/board'
    )
    expect(drawn(select({ choice: 'builtin', agentSetting: 'lab.other/board' }))).toBe('builtin')
    expect(drawn(select({ agentSetting: 'lab.other/board' }))).toBe('lab.other/board')
    expect(drawn(select({ agentSetting: 'builtin' }))).toBe('builtin')
    expect(drawn(select())).toBe('lab.own/board')
    expect(drawn(select({ agent: 'claude' }))).toBe('builtin')
  })

  it('falls through to the built-in view, not to the next rule, when the wanted one fails', () => {
    const selection = select({
      choice: 'lab.other/board',
      problemFor: () => ({ reason: 'crashed', detail: 'boom' })
    })

    expect(selection).toMatchObject({ view: null, notice: { reason: 'crashed' } })
  })

  it.each(['pending', 'changed', 'froze', 'contract-unsupported'] as const)(
    'says why a default view that is %s is not drawn',
    (reason) => {
      expect(select({ views: [off(reason)] })).toMatchObject({ view: null, notice: { reason } })
    }
  )

  it.each(['declined', 'plugin-off'] as const)(
    'stays quiet about a %s default, and speaks up once it was chosen',
    (reason) => {
      expect(select({ views: [off(reason)] }).notice).toBeNull()
      expect(select({ views: [off(reason)], agentSetting: 'lab.own/board' }).notice).toMatchObject({
        reason
      })
    }
  )
})
