// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/runtime-compatibility-test-fixture'
import { useTagCatalogStore } from '@/components/sidebar/worktree-tags/tag-catalog-store'
import { useAppStore } from '@/store'

const callRuntimeRpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc
}))

import { ComposerTagsPicker } from './ComposerTagsPicker'

const catalog = [
  { name: 'Urgent', color: 'red' as const, createdAt: 1 },
  { name: 'api', color: null, createdAt: 2 }
]

function openPicker(value: string[], onChange: (tags: string[]) => void): HTMLElement {
  render(<ComposerTagsPicker value={value} onChange={onChange} executionHostId="local" />)
  fireEvent.click(screen.getByRole('combobox', { name: /^Tags/ }))
  return screen.getByPlaceholderText('Search or create a tag')
}

beforeEach(() => {
  callRuntimeRpc.mockResolvedValue({ tags: catalog })
  useTagCatalogStore.setState({ tagsByHost: { local: catalog } })
  useAppStore.setState({ runtimeEnvironments: [], runtimeStatusByEnvironmentId: new Map() })
})

afterEach(cleanup)

describe('ComposerTagsPicker', () => {
  it('adds a listed tag and removes a chosen one, matching names in any casing', () => {
    const onChange = vi.fn()
    openPicker(['urgent'], onChange)
    fireEvent.click(screen.getByRole('option', { name: 'api' }))
    expect(onChange).toHaveBeenLastCalledWith(['urgent', 'api'])
    fireEvent.click(screen.getByRole('option', { name: /^Urgent/ }))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('offers to create only a valid name no tag already has', () => {
    const onChange = vi.fn()
    const search = openPicker([], onChange)
    fireEvent.change(search, { target: { value: ' URGENT ' } })
    expect(screen.queryByRole('option', { name: /^Create/ })).toBeNull()

    fireEvent.change(search, { target: { value: 'x'.repeat(41) } })
    expect(screen.queryByRole('option')).toBeNull()
    expect(screen.getByText('Tag names need 1 to 40 characters.')).toBeTruthy()

    fireEvent.change(search, { target: { value: ' Backend ' } })
    fireEvent.click(screen.getByRole('option', { name: 'Create “Backend”' }))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(['Backend'])
  })

  it('on a server without tag support, only lets the chosen tags be cleared', () => {
    const status = { ...createCompatibleRuntimeStatusResponse().result, capabilities: [] }
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([['env-1', { status, checkedAt: 1 }]])
    })
    const onChange = vi.fn()
    render(
      <ComposerTagsPicker value={['api']} onChange={onChange} executionHostId="runtime:env-1" />
    )
    expect(screen.getByRole('combobox', { name: /^Tags/ }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Clear tags' }))
    expect(onChange).toHaveBeenCalledWith([])
  })
})
