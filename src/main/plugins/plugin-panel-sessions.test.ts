import { describe, expect, it } from 'vitest'
import { PluginPanelSessions } from './plugin-panel-sessions'

const binding = {
  pluginKey: 'quirky-samples.demo',
  panelId: 'dashboard',
  projectId: 'demo-project',
  generation: 'first',
  rootDir: '/plugins/quirky-samples.demo/hash-one',
  manifestRevision: 'manifest-v1'
}

describe('PluginPanelSessions', () => {
  it('binds an opaque token to its transport owner and panel revision', () => {
    const sessions = new PluginPanelSessions()
    const token = sessions.issue('renderer:1', binding)

    expect(token).toHaveLength(43)
    expect(sessions.resolve('renderer:1', token)).toEqual(binding)
    expect(sessions.resolve('renderer:2', token)).toBeNull()
    expect(sessions.issue('renderer:1', binding)).toBe(token)
    expect(sessions.issue('renderer:1', { ...binding, rootDir: '/plugins/new' })).not.toBe(token)
    expect(sessions.issue('renderer:1', { ...binding, manifestRevision: 'manifest-v2' })).not.toBe(
      token
    )
  })

  it('retires superseded generations without evicting an idle peer', () => {
    const sessions = new PluginPanelSessions()
    const peer = sessions.issue('renderer:2', { ...binding, pluginKey: 'lab.peer' })
    let active = sessions.issue('renderer:1', binding)
    for (let i = 0; i < 1030; i++) {
      const generation = String(i)
      sessions.retain(
        (item) => item.pluginKey !== binding.pluginKey || item.generation === generation
      )
      expect(sessions.resolve('renderer:1', active)).toBeNull()
      active = sessions.issue('renderer:1', { ...binding, generation })
    }
    expect(sessions.resolve('renderer:2', peer)?.pluginKey).toBe('lab.peer')
    expect(sessions.issue('renderer:1', { ...binding, generation: '1029' })).toBe(active)
  })

  it('revokes every session owned by a disconnected transport', () => {
    const sessions = new PluginPanelSessions()
    const first = sessions.issue('connection:one', binding)
    const second = sessions.issue('connection:one', { ...binding, panelId: 'secondary' })
    const other = sessions.issue('connection:two', binding)

    sessions.revokeOwner('connection:one')

    expect(sessions.resolve('connection:one', first)).toBeNull()
    expect(sessions.resolve('connection:one', second)).toBeNull()
    expect(sessions.resolve('connection:two', other)).toEqual(binding)
  })
})
