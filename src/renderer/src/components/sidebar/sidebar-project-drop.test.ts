import { describe, expect, it } from 'vitest'
import {
  getFocusedDropRuntimeId,
  getSidebarProjectDropAffordance,
  resolveSidebarProjectDropPath,
  routeSidebarProjectDrop
} from './sidebar-project-drop'

describe('resolveSidebarProjectDropPath', () => {
  it('accepts exactly one dropped path', () => {
    expect(resolveSidebarProjectDropPath(['/Users/alice/repo'])).toEqual({
      status: 'ready',
      path: '/Users/alice/repo'
    })
  })

  it('rejects empty and multi-path drops before routing', () => {
    expect(resolveSidebarProjectDropPath([])).toEqual({ status: 'empty' })
    expect(resolveSidebarProjectDropPath(['/repo/a', '/repo/b'])).toEqual({
      status: 'multiple',
      count: 2
    })
  })
})

describe('getFocusedDropRuntimeId', () => {
  it('distinguishes local runtime from active server runtime', () => {
    expect(getFocusedDropRuntimeId(null)).toBeNull()
    expect(getFocusedDropRuntimeId({ activeRuntimeEnvironmentId: '   ' })).toBeNull()
    expect(getFocusedDropRuntimeId({ activeRuntimeEnvironmentId: 'server-1' })).toBe('server-1')
  })
})

describe('routeSidebarProjectDrop', () => {
  it('adds a dropped folder on this computer when no server is focused', () => {
    expect(routeSidebarProjectDrop({ path: '/Users/me/app', focusedRuntimeId: null })).toEqual({
      kind: 'local',
      path: '/Users/me/app'
    })
  })

  it('keeps refusing drops while a server is focused', () => {
    expect(routeSidebarProjectDrop({ path: '/Users/me/app', focusedRuntimeId: 'server' })).toEqual({
      kind: 'runtime-focused'
    })
  })
})

describe('getSidebarProjectDropAffordance', () => {
  it('hides when the sidebar is not in a drop interaction', () => {
    expect(
      getSidebarProjectDropAffordance({
        isDragOver: false,
        isHandlingDrop: false,
        remoteRuntimeActive: false
      })
    ).toEqual({ visible: false })
  })

  it('shows ready, busy, and blocked states', () => {
    expect(
      getSidebarProjectDropAffordance({
        isDragOver: true,
        isHandlingDrop: false,
        remoteRuntimeActive: false
      })
    ).toMatchObject({ visible: true, tone: 'ready' })

    expect(
      getSidebarProjectDropAffordance({
        isDragOver: false,
        isHandlingDrop: true,
        remoteRuntimeActive: false
      })
    ).toMatchObject({ visible: true, tone: 'busy' })

    expect(
      getSidebarProjectDropAffordance({
        isDragOver: true,
        isHandlingDrop: false,
        remoteRuntimeActive: true
      })
    ).toMatchObject({ visible: true, tone: 'blocked' })
  })
})
