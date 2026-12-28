import { describe, expect, it } from 'vitest'
import { dockGeometry } from './dock-geometry'
import { decodeDockLayout } from './dock-layout-codec'
import { getBuiltinRailTools } from './rail-items'
import {
  DEFAULT_DOCK_LAYOUT,
  DOCK_SLOTS,
  dockGroups,
  isPageHidden,
  migrateDockLayout,
  resolveDockOpen,
  toolApplies,
  updateDockLayout,
  type DockLayout,
  type DockWorkspace,
  type LegacyDockLayout
} from './dock-layout'
import { createDockLayoutStore } from './dock-layout-store'
import { railOverflow } from './rail-overflow'

const LEGACY: LegacyDockLayout = {
  sidebarWidth: 280,
  rightSidebarWidth: 340,
  rightSidebarOpen: true,
  rightSidebarTab: 'source-control',
  hiddenPages: ['tasks']
}

function windowLayouts() {
  let stored: string | null = null
  const subscribers = new Set<() => void>()
  const connect = () => {
    let ownListener: (() => void) | null = null
    return createDockLayoutStore({
      read: () => stored,
      write: (raw) => {
        stored = raw
        for (const listener of subscribers) {
          if (listener !== ownListener) {
            listener()
          }
        }
      },
      subscribe: (listener) => {
        ownListener = listener
        subscribers.add(listener)
        return () => subscribers.delete(listener)
      }
    })
  }
  return { connect }
}

function openInWorkspace(layout: DockLayout, workspace: DockWorkspace) {
  const groups = dockGroups(layout, [])
  const available = new Set(
    DOCK_SLOTS.flatMap((slot) => groups[slot]).filter(
      (id) => !layout.hiddenTools.includes(id) && toolApplies(id, workspace)
    )
  )
  return resolveDockOpen(layout, groups, available)
}

const GIT: DockWorkspace = { kind: 'git', ssh: false }
const FOLDER: DockWorkspace = { kind: 'folder', ssh: false }

describe('desktop dock', () => {
  it('opens the legacy right tool, takes both widths and hides old navigation once', () => {
    const { connect } = windowLayouts()
    const first = connect()
    first.initialize(LEGACY)
    first.dispatch({ type: 'resize', dimension: 'leftWidth', value: 310 })
    const restarted = connect()
    restarted.initialize({ ...LEGACY, rightSidebarTab: 'explorer', hiddenPages: [] })
    const layout = restarted.getSnapshot()
    expect(layout.sizes).toMatchObject({ leftWidth: 310, rightWidth: 340 })
    expect(openInWorkspace(layout, GIT)).toMatchObject({
      'left-top': 'worktrees',
      'right-top': null,
      'right-bottom': 'source-control'
    })
    expect(isPageHidden(layout, 'tasks')).toBe(true)
  })

  it('replaces the open tool in a slot and collapses the right column when its last tool closes', () => {
    const needsYou = updateDockLayout(DEFAULT_DOCK_LAYOUT, { type: 'open', id: 'needs-you' })
    const selected = updateDockLayout(needsYou, { type: 'open', id: 'heimdall' })
    const heimdall = updateDockLayout(selected, { type: 'move', id: 'heimdall', slot: 'right-top' })
    expect(openInWorkspace(heimdall, GIT)['right-top']).toBe('heimdall')
    const before = dockGeometry(heimdall.open, heimdall.sizes, 1200, 800)
    const closed = updateDockLayout(heimdall, { type: 'close', slot: 'right-top' })
    const after = dockGeometry(closed.open, closed.sizes, 1200, 800)
    expect(after.slots['right-top']).toBeUndefined()
    expect(after.center.width - before.center.width).toBe(284)
  })

  it('fills the bottom row under both side columns, then adds the other bottom tool beside it', () => {
    const loops = updateDockLayout(DEFAULT_DOCK_LAYOUT, { type: 'open', id: 'loops' })
    const sizes = { ...loops.sizes, bottomHeight: 200 }
    const single = dockGeometry(loops.open, sizes, 1200, 800)
    expect(single.slots['bottom-left']).toEqual({ left: 0, top: 600, width: 1200, height: 200 })
    const both = updateDockLayout(loops, { type: 'open', id: 'session-info' })
    const split = dockGeometry(both.open, sizes, 1200, 800)
    expect(split.slots['bottom-left']).toMatchObject({ left: 0, width: 598 })
    expect(split.slots['bottom-right']).toMatchObject({ left: 602, width: 598 })
    expect(split.center.height).toBe(single.center.height)
  })

  it('keeps the bottom row usable at compact widths without losing the side panels', () => {
    const tools = updateDockLayout(DEFAULT_DOCK_LAYOUT, { type: 'open', id: 'agent-sessions' })
    const layout = updateDockLayout(tools, { type: 'open', id: 'files' })
    const compact = dockGeometry(layout.open, layout.sizes, 440, 640)
    expect(compact.slots['left-top']).toBeUndefined()
    expect(compact.slots['right-top']).toBeUndefined()
    expect(compact.slots['bottom-left']).toMatchObject({ left: 0, width: 440 })
    const expanded = dockGeometry(layout.open, layout.sizes, 1200, 640)
    expect(expanded.slots['left-top']).toBeDefined()
    expect(expanded.slots['right-bottom']).toBeDefined()
  })

  it('restores Source control after a folder fallback and makes Ports available only on SSH', () => {
    const source = updateDockLayout(DEFAULT_DOCK_LAYOUT, { type: 'open', id: 'source-control' })
    const layout = updateDockLayout(source, { type: 'open', id: 'ports' })
    expect(openInWorkspace(layout, FOLDER)).toMatchObject({
      'right-bottom': 'files',
      'bottom-right': 'session-info'
    })
    expect(openInWorkspace(layout, GIT)).toMatchObject({
      'right-bottom': 'source-control',
      'bottom-right': 'session-info'
    })
    expect(openInWorkspace(layout, { ...GIT, ssh: true })['bottom-right']).toBe('ports')
  })

  it('keeps Source control within reach of a folder project that has review notes', () => {
    const layout = updateDockLayout(DEFAULT_DOCK_LAYOUT, { type: 'open', id: 'source-control' })
    expect(openInWorkspace(layout, { ...FOLDER, notes: true })['right-bottom']).toBe(
      'source-control'
    )
    // A folder workspace lists them in a tool of its own.
    const aggregate = { ...FOLDER, aggregate: true, notes: true }
    expect(toolApplies('source-control', aggregate)).toBe(false)
    expect(toolApplies('folder-source-control', aggregate)).toBe(true)
  })

  it('shares a moved tool and reset between windows without replaying either window’s stale layout', () => {
    const { connect } = windowLayouts()
    const a = connect()
    const b = connect()
    a.initialize(LEGACY)
    let otherWindow = b.getSnapshot()
    const unsubscribe = b.subscribe(() => {
      otherWindow = b.getSnapshot()
    })
    a.dispatch({ type: 'open', id: 'heimdall' })
    a.dispatch({ type: 'move', id: 'heimdall', slot: 'right-top' })
    expect(dockGroups(otherWindow, [])['right-top']).toEqual(['heimdall'])
    expect(otherWindow.open).toMatchObject({ 'right-top': 'heimdall', 'left-bottom': null })
    b.dispatch({ type: 'tool-visibility', id: 'files', hidden: true })
    a.dispatch({ type: 'page-visibility', id: 'mobile', hidden: true })
    expect(otherWindow.hiddenTools).toContain('files')
    expect(isPageHidden(otherWindow, 'mobile')).toBe(true)
    a.dispatch({ type: 'reset' })
    expect(otherWindow.open).toEqual(DEFAULT_DOCK_LAYOUT.open)
    expect(isPageHidden(otherWindow, 'tasks')).toBe(false)
    expect(dockGroups(otherWindow, [])['right-top']).toEqual([])
    unsubscribe()
  })

  it('retires Avatar dock state while preserving unrelated placements, sizes and shortcuts', () => {
    const stored = {
      ...DEFAULT_DOCK_LAYOUT,
      moved: [
        { id: 'avatar', slot: 'left-bottom' },
        { id: 'files', slot: 'right-top' }
      ],
      open: { ...DEFAULT_DOCK_LAYOUT.open, 'left-bottom': 'avatar', 'right-top': 'files' },
      hiddenTools: ['avatar', 'bots'],
      shortcuts: [
        { id: 'avatar', binding: 'Meta+A' },
        { id: 'files', binding: 'Meta+E' }
      ],
      sizes: { ...DEFAULT_DOCK_LAYOUT.sizes, rightWidth: 480 }
    }
    const restored = decodeDockLayout(JSON.stringify(stored))
    expect(restored?.open).toMatchObject({
      'left-top': 'worktrees',
      'left-bottom': null,
      'right-top': 'files'
    })
    expect(restored?.moved).toEqual([{ id: 'files', slot: 'right-top' }])
    expect(restored?.hiddenTools).toEqual(['bots'])
    expect(restored?.shortcuts).toEqual([{ id: 'files', binding: 'Meta+E' }])
    expect(restored?.sizes.rightWidth).toBe(480)
    expect(getBuiltinRailTools().map(({ id }) => id)).not.toContain('avatar')
    expect(migrateDockLayout({ ...LEGACY, rightSidebarTab: 'avatar' }).open).toEqual(
      DEFAULT_DOCK_LAYOUT.open
    )
  })

  it('folds pages from the end before it folds left tool icons', () => {
    expect(railOverflow(422, 7, 5, 6)).toEqual({ leftTools: 7, rightTools: 5, pages: 2 })
    expect(railOverflow(350, 7, 5, 6)).toEqual({ leftTools: 7, rightTools: 5, pages: 0 })
    expect(railOverflow(314, 7, 5, 6)).toEqual({ leftTools: 6, rightTools: 5, pages: 0 })
  })
})
