// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  LocalArtifact,
  LocalArtifactListing,
  LocalArtifactsApi,
  LocalArtifactTrashResult
} from '../../../../shared/local-artifacts'
import ArtifactsPage from './ArtifactsPage'

const now = Date.now()
const artifacts: LocalArtifact[] = [
  {
    entry: 'alpha.html',
    revision: '1',
    name: 'alpha.html',
    type: 'HTML',
    size: 23,
    updatedAt: now,
    expiresAt: null
  },
  {
    entry: 'beta.html',
    revision: '2',
    name: 'beta.html',
    type: 'HTML',
    size: 10,
    updatedAt: now - 1000,
    expiresAt: null
  },
  {
    entry: 'gamma.md',
    revision: '3',
    name: 'gamma.md',
    type: 'Markdown',
    size: 4,
    updatedAt: now - 2000,
    expiresAt: null
  }
]

function mount(
  list: LocalArtifactsApi['list'],
  trash: LocalArtifactsApi['trash'] = async () => ({ deleted: 0, failure: 'trash-failed' })
) {
  const localArtifacts: LocalArtifactsApi = {
    list,
    trash,
    reveal: async () => {},
    openFolder: async () => {}
  }
  vi.stubGlobal('api', { localArtifacts })
  return render(<ArtifactsPage />)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ArtifactsPage', () => {
  it('keeps its heading while loading and regains focus after retry resolves to an empty folder', async () => {
    const loading = Promise.withResolvers<LocalArtifactListing>()
    const list = vi
      .fn<LocalArtifactsApi['list']>()
      .mockReturnValueOnce(loading.promise)
      .mockResolvedValueOnce({ status: 'ok', artifacts: [] })
    mount(list)
    expect(screen.getByRole('heading', { name: 'Artifacts' })).toBeDefined()
    expect(screen.getByText('Loading artifacts')).toBeDefined()
    await act(async () => loading.resolve({ status: 'permission-denied' }))
    expect(screen.getByRole('alert').textContent).toContain('permission denied')
    const retry = screen.getByRole('button', { name: 'Retry' })
    retry.focus()
    fireEvent.click(retry)
    expect(await screen.findByRole('heading', { name: 'No artifacts' })).toBeDefined()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Refresh' }))
  })

  it('range-selects in sorted order, prunes hidden rows, and restores focus on Escape', async () => {
    const { container } = mount(async () => ({ status: 'ok', artifacts }))
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: 'Size' }))
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Select gamma.md' }))
    const alpha = within(table).getByRole('checkbox', { name: 'Select alpha.html' })
    fireEvent.keyDown(alpha, { key: ' ', shiftKey: true })
    expect(
      within(table).getByRole('checkbox', { name: 'Select beta.html' }).getAttribute('aria-checked')
    ).toBe('true')

    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'alpha' } })
    expect(within(table).queryByText('beta.html')).toBeNull()
    fireEvent.change(search, { target: { value: '' } })
    expect(
      within(table).getByRole('checkbox', { name: 'Select beta.html' }).getAttribute('aria-checked')
    ).toBe('false')
    expect(alpha.getAttribute('aria-checked')).toBe('true')
    const clear = within(container).getByRole('button', { name: 'Clear' })
    clear.focus()
    fireEvent.keyDown(clear, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filter' }))
    expect(alpha.getAttribute('aria-checked')).toBe('false')
  })

  it('requires confirmation, blocks a duplicate request, and retains the failed portion of a batch', async () => {
    const result = Promise.withResolvers<LocalArtifactTrashResult>()
    const trash = vi.fn<LocalArtifactsApi['trash']>().mockReturnValue(result.promise)
    mount(async () => ({ status: 'ok', artifacts }), trash)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Select all matching artifacts' }))
    const trigger = screen.getByRole('button', { name: 'Delete' })
    trigger.focus()
    fireEvent.click(trigger)
    let dialog = await screen.findByRole('dialog', { name: 'Delete selected artifacts?' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(document.activeElement).toBe(trigger))
    expect(trash).not.toHaveBeenCalled()

    fireEvent.click(trigger)
    dialog = await screen.findByRole('dialog')
    const confirm = within(dialog).getByRole('button', { name: 'Delete' })
    act(() => {
      fireEvent.click(confirm)
      fireEvent.click(confirm)
    })
    expect(trash).toHaveBeenCalledTimes(1)
    expect(trash).toHaveBeenCalledWith(
      artifacts.map(({ entry, revision }) => ({ entry, revision }))
    )
    expect(trigger.getAttribute('aria-disabled')).toBe('true')
    await act(async () => result.resolve({ deleted: 1, failure: 'trash-failed' }))
    expect(screen.getByRole('alert').textContent).toContain('beta.html')
    expect(screen.queryByRole('checkbox', { name: 'Select alpha.html' })).toBeNull()
    expect(
      screen.getByRole('checkbox', { name: 'Select beta.html' }).getAttribute('aria-checked')
    ).toBe('true')
    expect(
      screen.getByRole('checkbox', { name: 'Select gamma.md' }).getAttribute('aria-checked')
    ).toBe('true')
    expect(screen.getByText('Moved 1 artifact to Trash.')).toBeDefined()
  })
})
