import { describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { buildCodexSessionSourceHomeControl } from './codex-session-source-home-control'

function settingsWith(
  overrides: Partial<Pick<GlobalSettings, 'codexSessionSourceHome'>>
): Pick<GlobalSettings, 'codexSessionSourceHome'> {
  return {
    codexSessionSourceHome: overrides.codexSessionSourceHome
  }
}

describe('buildCodexSessionSourceHomeControl', () => {
  it('reads and writes the host override on the host runtime', () => {
    const updateSettings = vi.fn()
    const control = buildCodexSessionSourceHomeControl(
      settingsWith({ codexSessionSourceHome: { host: '/custom/codex' } }),
      updateSettings
    )

    expect(control.runtimeLabel).toBe('~/.codex')
    expect(control.value).toBe('/custom/codex')

    control.onSave('/new/codex')
    expect(updateSettings).toHaveBeenCalledWith({
      codexSessionSourceHome: { host: '/new/codex' }
    })
  })
})
