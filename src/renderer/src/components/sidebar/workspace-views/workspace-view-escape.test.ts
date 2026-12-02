import { describe, expect, it, vi } from 'vitest'
import { handleWorkspaceViewEscape } from './workspace-view-escape'

function setup(args: {
  selected?: string[]
  view: { kind: 'all' | 'needs-you' | 'saved'; viewId: string; isChanged: boolean }
}) {
  const clearSelection = vi.fn()
  const revertView = vi.fn()
  const switchToAll = vi.fn()
  const consumed = handleWorkspaceViewEscape({
    selection: { selectedWorktreeIds: new Set(args.selected ?? []), clearSelection },
    view: args.view,
    revertView,
    switchToAll
  })
  return { consumed, clearSelection, revertView, switchToAll }
}

describe('Esc on the workspace list', () => {
  const changedView = { kind: 'saved', viewId: 'release', isChanged: true } as const

  it('clears the selection first and touches nothing else', () => {
    const result = setup({ selected: ['a', 'b'], view: changedView })
    expect(result).toMatchObject({ consumed: true })
    expect(result.clearSelection).toHaveBeenCalledOnce()
    expect(result.revertView).not.toHaveBeenCalled()
    expect(result.switchToAll).not.toHaveBeenCalled()
  })

  it('then reverts the view’s unsaved changes', () => {
    const result = setup({ view: changedView })
    expect(result.revertView).toHaveBeenCalledOnce()
    expect(result.switchToAll).not.toHaveBeenCalled()
  })

  it('then returns to All, and leaves the key alone once there is nothing left', () => {
    const saved = setup({ view: { kind: 'saved', viewId: 'release', isChanged: false } })
    expect(saved.switchToAll).toHaveBeenCalledOnce()
    const needsYou = setup({ view: { kind: 'needs-you', viewId: 'needs-you', isChanged: false } })
    expect(needsYou.switchToAll).toHaveBeenCalledOnce()
    expect(setup({ view: { kind: 'all', viewId: 'all', isChanged: false } }).consumed).toBe(false)
  })

  it('clears All’s filters before anything else once the selection is empty', () => {
    const result = setup({ view: { kind: 'all', viewId: 'all', isChanged: true } })
    expect(result.revertView).toHaveBeenCalledOnce()
  })
})
