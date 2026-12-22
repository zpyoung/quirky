import { createElement, type ReactNode } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { deferredPromise } from '../test-support/deferred-promise'
import { mountTreeAsync } from '../test-support/mounted-react'
import { FileReader } from './MobileSessionFileReader'
import type { DiffCommentActions, FileDocState } from './mobile-session-route-types'

vi.mock('react-native', async () => {
  const React = await import('react')
  return (await import('../test-support/native-module-stubs')).reactNativeStub({
    FlatList: (props: { data: unknown[]; renderItem: (item: unknown) => ReactNode }) =>
      React.createElement(
        'FlatList',
        props,
        props.data.map((item, index) =>
          React.createElement('Line', { key: index }, props.renderItem({ item, index }))
        )
      ),
    Platform: { OS: 'web' }
  })
})
vi.mock('./mobile-session-styles', () => ({ styles: {} }))
vi.mock('../files/MobileFileMediaPreview', () => ({ MobileFileMediaPreview: () => null }))
vi.mock('../components/MobileHtmlPreview', () => ({ MobileHtmlPreview: () => null }))

let renderer: ReactTestRenderer

const doc: FileDocState = {
  status: 'ready',
  kind: 'diff',
  lines: [{ kind: 'add', text: 'const value = 1', newLineNumber: 1 }],
  truncated: false
}

function actions(onAdd: DiffCommentActions['onAdd']): DiffCommentActions {
  return {
    comments: [],
    sendingCommentIds: new Set(),
    busy: false,
    onAdd,
    onDelete: async () => {},
    onCopyAll: async () => {},
    onSendAll: () => {}
  }
}

function reader(diffCommentActions: DiffCommentActions, relativePath: string, documentId?: string) {
  return createElement(FileReader, {
    doc,
    title: relativePath,
    relativePath,
    documentId,
    diffCommentActions
  })
}

async function open(...args: Parameters<typeof reader>) {
  renderer = await mountTreeAsync(reader(...args))
}

async function switchTo(...args: Parameters<typeof reader>) {
  await act(async () => renderer.update(reader(...args)))
}

const inputs = () => renderer.root.findAll((node) => String(node.type) === 'TextInput')
const input = () => renderer.root.find((node) => String(node.type) === 'TextInput')
const type = (text: string) => act(() => input().props.onChangeText(text))

function press(label: string) {
  const button = renderer.root
    .findAll((node) => String(node.type) === 'Pressable')
    .find(
      (node) =>
        node.props.accessibilityLabel === label ||
        node
          .findAll((node) => String(node.type) === 'Text')
          .some((text) => text.props.children === label)
    )
  if (!button) {
    throw new Error(`Button not found: ${label}`)
  }
  return act(async () => button.props.onPress())
}

it('does not offer a review draft from another file for saving', async () => {
  const onAdd = vi.fn(async () => true)
  const diffCommentActions = actions(onAdd)
  await open(diffCommentActions, 'a.ts')
  await press('Add note on line 1')
  type('Fix validation in A')
  await switchTo(diffCommentActions, 'b.ts')
  expect(inputs()).toHaveLength(0)
  await press('Add note on line 1')
  expect(input().props.value).toBe('')
  type('Fix validation in B')
  await press('Save note')
  expect(onAdd.mock.calls).toEqual([['b.ts', 1, 'Fix validation in B']])
})

it('does not let an old file submission clear the new file composer', async () => {
  const oldSave = deferredPromise<boolean>()
  const diffCommentActions = actions(() => oldSave.promise)
  await open(diffCommentActions, 'a.ts')
  await press('Add note on line 1')
  type('Note A')
  await press('Save note')
  await switchTo(diffCommentActions, 'b.ts')
  await press('Add note on line 1')
  type('Note B')
  await act(async () => {
    oldSave.resolve(true)
    await oldSave.promise
  })
  expect(input().props.value).toBe('Note B')
})

it('separates diff documents with the same path through the explicit document identity', async () => {
  const diffCommentActions = actions(async () => true)
  await open(diffCommentActions, 'a.ts', 'wt:staged-a')
  await press('Add note on line 1')
  type('Staged note')
  await switchTo(diffCommentActions, 'a.ts', 'wt:unstaged-a')
  expect(inputs()).toHaveLength(0)
  await press('Add note on line 1')
  expect(input().props.value).toBe('')
})
