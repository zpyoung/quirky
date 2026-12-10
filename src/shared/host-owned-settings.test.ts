import { describe, expect, it } from 'vitest'
import { hostReportsAllOwnedSettings, projectHostOwnedSettings } from './host-owned-settings'

describe('host-owned settings', () => {
  it('falls back per key when a saved value is absent', () => {
    expect(
      projectHostOwnedSettings({
        nestWorkspaces: false,
        nativeChatShellEnvironmentVariables: undefined
      })
    ).toMatchObject({
      branchPrefix: 'git-username',
      nestWorkspaces: false,
      nativeChatShellEnvironmentVariables: []
    })
  })

  it('treats a reply without these keys as an older host', () => {
    expect(hostReportsAllOwnedSettings({ machineName: 'box' })).toBe(false)
    expect(hostReportsAllOwnedSettings(projectHostOwnedSettings({}))).toBe(true)
  })
})
