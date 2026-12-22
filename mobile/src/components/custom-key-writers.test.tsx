import { createElement, useEffect, type ReactNode } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree, mountTreeAsync } from '../test-support/mounted-react'
import type { CustomKey } from '../terminal/terminal-custom-keys'

const CUSTOM_KEYS = 'quirky:custom-accessory-keys'

const store = vi.hoisted(() => {
  // Annotated rather than asserted: the literal alone narrows `raw` to `null`.
  const held: {
    raw: string | null
    refuse: boolean
    failRead: boolean
    writes: number
    holdWrites: Promise<void> | null
  } = { raw: null, refuse: false, failRead: false, writes: 0, holdWrites: null }
  return held
})

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => {
      if (store.failRead) {
        throw new Error('the store could not be read')
      }
      return key === 'quirky:custom-accessory-keys' ? store.raw : null
    },
    setItem: async (key: string, value: string) => {
      await store.holdWrites
      store.writes += 1
      if (store.refuse) {
        throw new Error(
          'Quirky could not save quirky:custom-accessory-keys: a stored value may be too large.'
        )
      }
      if (key === 'quirky:custom-accessory-keys') {
        store.raw = value
      }
    }
  }
}))
vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void) => useEffect(effect, [effect])
}))
vi.mock('./BottomDrawer', () => ({ BottomDrawer: 'BottomDrawer' }))
const lists = vi.hoisted(() => {
  const held: { custom: { items: CustomKey[]; onReorder: (ids: string[]) => void } | null } = {
    custom: null
  }
  return held
})
vi.mock('./DragReorderList', () => ({
  DragReorderList: (props: {
    items: { id: string }[]
    renderRow: (item: { id: string }) => ReactNode
    onReorder: (ids: string[]) => void
  }): ReactNode => {
    if (props.items.some((item) => item.id.startsWith('custom-'))) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the custom-key list is the only one whose ids start with `custom-`.
      lists.custom = props as unknown as { items: CustomKey[]; onReorder: (ids: string[]) => void }
    }
    return props.items.map((item) => props.renderRow(item))
  }
}))

import { CustomKeyModal } from './CustomKeyModal'
import { TerminalShortcutSettings } from './TerminalShortcutSettings'
import { loadCustomKeys, removeCustomKey, saveCustomKeys } from '../terminal/terminal-custom-keys'
import { readMirroredStorage, retainMirroredStorage } from '../storage/mirrored-storage-keys'

/** What a later `init` would carry for this key, which is the map and not the store. */
function mirrored(): string | undefined {
  return readMirroredStorage([CUSTOM_KEYS])[CUSTOM_KEYS]
}

/** The one label a node renders, flattened, without walking a fiber into a cycle. */
function labelOf(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }
  return Array.isArray(value) ? value.map(labelOf).filter(Boolean).join(' ') : ''
}

const ofType = (node: ReactTestRenderer['root'], type: string) =>
  node.findAll((child) => String(child.type) === type)

/** Through the drawer as a user reaches it: pick the shortcut type, then press Add. */
function addAShortcut(renderer: ReactTestRenderer): void {
  const press = (match: (label: string) => boolean, what: string): void => {
    const target = ofType(renderer.root, 'Pressable').find((node) =>
      match(
        ofType(node, 'Text')
          .map((child) => labelOf(child.props.children))
          .join(' ')
      )
    )
    if (target === undefined) {
      throw new Error(`the modal rendered no ${what} control`)
    }
    const onPress = target.props.onPress
    if (typeof onPress !== 'function') {
      throw new Error(`the ${what} control has no press handler`)
    }
    act(() => {
      onPress()
    })
  }
  press((label) => label.includes('Shortcut Combo'), 'shortcut-type')
  press((label) => label.trim() === 'Add', 'save')
}

/** Adds a shortcut from a freshly opened modal and lets the load and the save settle. */
async function addFromModal() {
  const onKeysChanged = vi.fn()
  const onClose = vi.fn()
  addAShortcut(mountTree(createElement(CustomKeyModal, { visible: true, onClose, onKeysChanged })))
  // Two turns: the load settles, then the save lands or rejects into whatever catches it.
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  return { onKeysChanged, onClose }
}

beforeEach(() => {
  const release = retainMirroredStorage([CUSTOM_KEYS])
  store.raw = null
  store.refuse = false
  store.failRead = false
  store.writes = 0
  store.holdWrites = null
  lists.custom = null
  return release
})

/** A rejection nobody catches is a page fault on the web build, which drops the page. */
describe('adding a custom key when the store refuses the write', () => {
  it('does not let the refusal escape as an unhandled rejection', async () => {
    store.refuse = true
    const before = mirrored()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const { onKeysChanged, onClose } = await addFromModal()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    // A row that looks added and is not is the failure to avoid.
    expect(onKeysChanged).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    // `saveCustomKeys` notes the write before it persists, so a refused one must be undone.
    expect(mirrored()).toBe(before)
  })

  it('reports the key and closes when the store takes it, so the case above is the refusal', async () => {
    const { onKeysChanged, onClose } = await addFromModal()
    expect(onKeysChanged).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(mirrored()).toBe(store.raw)
  })
})

describe('removing a custom key', () => {
  const kept = { id: 'custom-1', label: 'Ctrl+C', bytes: '\u0003', enter: false }
  const removed = { id: 'custom-2', label: 'Ctrl+D', bytes: '\u0004', enter: false }

  it('rejects when the store refuses, so a caller never drops the row', async () => {
    store.raw = JSON.stringify([kept, removed])
    store.refuse = true
    await expect(removeCustomKey(removed.id)).rejects.toThrow()
  })

  it('answers the stored list without the key once the store takes it', async () => {
    store.raw = JSON.stringify([kept, removed])
    await expect(removeCustomKey(removed.id)).resolves.toEqual([kept])
  })

  it('lets two removals in flight together both land', async () => {
    const third = { id: 'custom-3', label: 'Ctrl+Z', bytes: '\u001a', enter: false }
    store.raw = JSON.stringify([kept, removed, third])
    await Promise.all([removeCustomKey(kept.id), removeCustomKey(removed.id)])
    expect(JSON.parse(store.raw ?? '[]')).toEqual([third])
  })

  it('removes from the list a settings save in flight stored, not the list before it', async () => {
    const third = { id: 'custom-3', label: 'Ctrl+Z', bytes: '\u001a', enter: false }
    store.raw = JSON.stringify([kept, removed, third])
    const held = Promise.withResolvers<void>()
    store.holdWrites = held.promise
    const reorder = saveCustomKeys([third, removed, kept])
    const removal = removeCustomKey(removed.id)
    held.resolve()
    await Promise.all([reorder, removal])
    expect(JSON.parse(store.raw ?? '[]')).toEqual([third, kept])
  })

  it('writes nothing when the stored list cannot be read, so a read failure erases nothing', async () => {
    store.raw = JSON.stringify([kept, removed])
    store.failRead = true
    await expect(removeCustomKey(removed.id)).rejects.toThrow()
    expect(store.writes).toBe(0)
  })
})

describe('adding a custom key when the stored list cannot be read', () => {
  it('writes nothing and keeps the drawer open', async () => {
    store.failRead = true
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { onKeysChanged, onClose } = await addFromModal()
    expect(store.writes).toBe(0)
    expect(onKeysChanged).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('when the stored value holds no keys', () => {
  const HOLDS_NO_KEYS = ['{not json', 'null', '{}', '[null]']

  it.each(HOLDS_NO_KEYS)('an add replaces %s with the new key', async (raw) => {
    store.raw = raw
    const { onKeysChanged, onClose } = await addFromModal()
    expect(JSON.parse(store.raw ?? '[]')).toHaveLength(1)
    expect(onKeysChanged).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
  it.each(HOLDS_NO_KEYS)('a removal replaces %s with an empty list', async (raw) => {
    store.raw = raw
    await expect(removeCustomKey('custom-1')).resolves.toEqual([])
    expect(store.raw).toBe('[]')
  })

  it.each(HOLDS_NO_KEYS)('loading %s shows no keys', async (raw) => {
    store.raw = raw
    await expect(loadCustomKeys()).resolves.toEqual([])
  })
})

const keys: CustomKey[] = ['a', 'b', 'c'].map((name) => ({
  id: `custom-${name}`,
  label: name,
  bytes: name,
  enter: false
}))

function stored(): string[] {
  const parsed: CustomKey[] = store.raw ? JSON.parse(store.raw) : []
  return parsed.map((key) => key.id)
}

function shown(): string[] {
  return lists.custom?.items.map((key) => key.id) ?? []
}

let renderer: ReactTestRenderer

async function mount(): Promise<void> {
  store.raw = JSON.stringify(keys)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked reorder list never reads the scroll bindings.
  const unread = {} as never
  renderer = await mountTreeAsync(
    createElement(TerminalShortcutSettings, {
      scrollRef: unread,
      scrollOffsetY: unread,
      scrollContentHeight: unread,
      onDragActiveChange: () => {}
    })
  )
}

function pressRemove(label: string): void {
  const button = renderer.root.find(
    (node) =>
      String(node.type) === 'Pressable' && node.props.accessibilityLabel === `Remove ${label}`
  )
  act(() => button.props.onPress())
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) {
      await Promise.resolve()
    }
  })
}

describe('custom shortcuts in terminal settings', () => {
  it('keeps a key removed when the list is reordered before the removal is saved', async () => {
    await mount()
    const held = Promise.withResolvers<void>()
    store.holdWrites = held.promise
    pressRemove('b')
    act(() => lists.custom?.onReorder(['custom-c', 'custom-a']))
    held.resolve()
    await settle()
    expect(shown()).toEqual(['custom-c', 'custom-a'])
    expect(stored()).toEqual(['custom-c', 'custom-a'])
  })

  it('shows the key again when the store refuses its removal', async () => {
    await mount()
    store.refuse = true
    pressRemove('b')
    expect(shown()).toEqual(['custom-a', 'custom-c'])
    await settle()
    expect(shown()).toEqual(['custom-a', 'custom-b', 'custom-c'])
    expect(stored()).toEqual(['custom-a', 'custom-b', 'custom-c'])
  })
})
