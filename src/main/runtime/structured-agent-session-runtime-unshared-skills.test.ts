import { describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { onNativeChatUnsharedSkillPathsChange } from './structured-agent-session-runtime'

function settingsStore() {
  const listeners = new Set<(updates: Partial<GlobalSettings>) => void>()
  return {
    onSettingsChanged: (listener: (updates: Partial<GlobalSettings>) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    publish: (updates: Partial<GlobalSettings>) => {
      for (const listener of listeners) {
        listener(updates)
      }
    },
    listenerCount: () => listeners.size
  }
}

describe('onNativeChatUnsharedSkillPathsChange', () => {
  it('fires only for updates that carry the skill-sharing switches', () => {
    const store = settingsStore()
    const listener = vi.fn()
    onNativeChatUnsharedSkillPathsChange(store, listener)

    store.publish({ nativeChatInlineVisuals: false })
    expect(listener).not.toHaveBeenCalled()

    store.publish({ nativeChatUnsharedSkills: ['/home/u/.claude/skills/a/SKILL.md'] })
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('stops firing once unsubscribed', () => {
    const store = settingsStore()
    const listener = vi.fn()
    const stop = onNativeChatUnsharedSkillPathsChange(store, listener)

    stop()
    store.publish({ nativeChatUnsharedSkills: [] })

    expect(listener).not.toHaveBeenCalled()
    expect(store.listenerCount()).toBe(0)
  })

  it('is inert on a store without change events', () => {
    const stop = onNativeChatUnsharedSkillPathsChange({}, vi.fn())
    expect(() => stop()).not.toThrow()
  })
})
