import { describe, expect, it, vi } from 'vitest'
import type { SharedSkillLaunch } from '../../../shared/native-chat-shared-skills'
import {
  SharedSkillSessionRegistry,
  defaultSharedSkillSessionRegistry
} from './shared-skill-session-registry'

function launch(builtAt: number): SharedSkillLaunch {
  return {
    view: { engine: 'codex', channel: 'codex-roots', entries: [] },
    bundle: null,
    snapshot: { builtAt, entries: [] },
    deliveryRefused: false
  }
}

describe('SharedSkillSessionRegistry', () => {
  it('returns what was set, synchronously, and undefined for an unknown chat', () => {
    const registry = new SharedSkillSessionRegistry()
    const first = launch(1)
    registry.set('chat-1', first)
    expect(registry.get('chat-1')).toBe(first)
    expect(registry.get('chat-2')).toBeUndefined()
  })

  it('replaces a chat launch on a second set and tells listeners each time', () => {
    const registry = new SharedSkillSessionRegistry()
    const listener = vi.fn()
    registry.onChange(listener)
    registry.set('chat-1', launch(1))
    const second = launch(2)
    registry.set('chat-1', second)
    expect(registry.get('chat-1')).toBe(second)
    expect(listener.mock.calls).toEqual([['chat-1'], ['chat-1']])
  })

  it('marks delivery refused on a copy, keeps the rest, and tells listeners once', () => {
    const registry = new SharedSkillSessionRegistry()
    const original = launch(1)
    registry.set('chat-1', original)
    const listener = vi.fn()
    registry.onChange(listener)

    registry.markDeliveryRefused('chat-1')
    registry.markDeliveryRefused('chat-1')

    expect(registry.get('chat-1')).toEqual({ ...original, deliveryRefused: true })
    expect(original.deliveryRefused).toBe(false)
    expect(listener.mock.calls).toEqual([['chat-1']])
  })

  it('ignores a refusal for a chat it holds no launch for', () => {
    const registry = new SharedSkillSessionRegistry()
    const listener = vi.fn()
    registry.onChange(listener)
    registry.markDeliveryRefused('ghost')
    expect(registry.get('ghost')).toBeUndefined()
    expect(listener).not.toHaveBeenCalled()
  })

  it('forgets a deleted chat and tells listeners only when something was removed', () => {
    const registry = new SharedSkillSessionRegistry()
    registry.set('chat-1', launch(1))
    const listener = vi.fn()
    registry.onChange(listener)

    registry.delete('chat-1')
    registry.delete('chat-1')

    expect(registry.get('chat-1')).toBeUndefined()
    expect(listener.mock.calls).toEqual([['chat-1']])
  })

  it('stops calling a listener once it unsubscribes', () => {
    const registry = new SharedSkillSessionRegistry()
    const listener = vi.fn()
    const unsubscribe = registry.onChange(listener)
    unsubscribe()
    registry.set('chat-1', launch(1))
    expect(listener).not.toHaveBeenCalled()
  })

  it('keeps notifying other listeners when one throws', () => {
    const registry = new SharedSkillSessionRegistry()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const after = vi.fn()
    registry.onChange(() => {
      throw new Error('listener failed')
    })
    registry.onChange(after)
    registry.set('chat-1', launch(1))
    expect(after).toHaveBeenCalledWith('chat-1')
  })

  it('exposes one process-wide default instance', () => {
    expect(defaultSharedSkillSessionRegistry).toBeInstanceOf(SharedSkillSessionRegistry)
  })
})
