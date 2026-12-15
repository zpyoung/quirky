import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installChatHostModuleRegistry } from './chat-host-module-registry'
import { ChatHostModuleMissing } from './chat-view-contract'

const { store, react, mermaid } = vi.hoisted(() => ({
  store: { useAppStore: () => 'store', createSlice: () => 'slice' },
  react: { useState: () => 'state', useMemo: () => 'memo' },
  mermaid: { default: { render: () => 'svg' } }
}))

vi.mock('virtual:quirky-chat-host-modules', () => ({
  chatHostModules: {
    'src/renderer/src/store': store,
    react,
    '@codemirror/state': { EditorState: class EditorState {} }
  },
  chatHostLazyModules: {
    mermaid: () => Promise.resolve(mermaid)
  }
}))

beforeEach(() => {
  globalThis.__quirkyChatHost = undefined
})

afterEach(() => {
  globalThis.__quirkyChatHost = undefined
})

describe('installChatHostModuleRegistry', () => {
  it('publishes one registry on globalThis and returns the same one again', () => {
    const registry = installChatHostModuleRegistry()

    expect(globalThis.__quirkyChatHost).toBe(registry)
    expect(registry.contract).toBe(1)
    expect(installChatHostModuleRegistry()).toBe(registry)
  })
})

describe('require', () => {
  it('returns the exposed namespace', () => {
    expect(installChatHostModuleRegistry().require('src/renderer/src/store')).toBe(store)
    expect(installChatHostModuleRegistry().require('react')).toBe(react)
  })

  it('throws ChatHostModuleMissing for a module the host does not expose', () => {
    const registry = installChatHostModuleRegistry()

    expect(() => registry.require('src/renderer/src/nothing')).toThrow(ChatHostModuleMissing)
    expect(() => registry.require('toString')).toThrow(ChatHostModuleMissing)
  })
})

describe('load', () => {
  it('runs the lazy import for a dynamic target', async () => {
    await expect(installChatHostModuleRegistry().load('mermaid')).resolves.toBe(mermaid)
  })

  it('falls back to an eagerly exposed module and rejects an unknown one', async () => {
    const registry = installChatHostModuleRegistry()

    await expect(registry.load('react')).resolves.toBe(react)
    await expect(registry.load('src/renderer/src/nothing')).rejects.toBeInstanceOf(
      ChatHostModuleMissing
    )
  })
})

describe('missing', () => {
  it('is empty when every required name is exposed', () => {
    expect(
      installChatHostModuleRegistry().missing({
        react: ['useMemo', 'useState'],
        'src/renderer/src/store': ['useAppStore'],
        '@codemirror/state': ['EditorState']
      })
    ).toEqual([])
  })

  it('lists each absent name and each absent module as id#name', () => {
    expect(
      installChatHostModuleRegistry().missing({
        react: ['useState', 'useSyncExternalStore'],
        'src/renderer/src/store': ['useAppStore', 'useOtherStore'],
        'src/renderer/src/gone': ['thing']
      })
    ).toEqual([
      'react#useSyncExternalStore',
      'src/renderer/src/store#useOtherStore',
      'src/renderer/src/gone#thing'
    ])
  })

  it('treats a namespace requirement as met by any exposed module, eager or lazy', () => {
    const registry = installChatHostModuleRegistry()

    expect(registry.missing({ react: ['*'], mermaid: ['*'] })).toEqual([])
    expect(registry.missing({ 'src/renderer/src/gone': ['*'] })).toEqual([
      'src/renderer/src/gone#*'
    ])
  })
})
