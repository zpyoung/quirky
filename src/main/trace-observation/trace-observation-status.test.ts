import { describe, expect, it } from 'vitest'
import type { TraceControlStore } from './trace-control-store'
import { traceScopeHandle } from './trace-observation-status'

// SAFETY: only scope() is exercised; the rest of the store is inert.
const controlWith = (scope: unknown): TraceControlStore =>
  ({ scope: () => scope }) as unknown as TraceControlStore

describe('traceScopeHandle', () => {
  it('returns the hashed handle for a live grant', () => {
    const control = controlWith({ collection: 'c1', project: 'project:alpha' })
    expect(traceScopeHandle(control, (c, g) => `fp:${c}:${g}`, 'project:alpha', 'pi')).toBe(
      'fp:c1:project:alpha'
    )
  })

  it('returns null when no such grant exists', () => {
    const control = controlWith(undefined)
    expect(traceScopeHandle(control, () => 'fp:x', 'project:alpha', 'pi')).toBeNull()
  })

  it('fails closed to empty when the collection key cannot be read', () => {
    const control = controlWith({ collection: 'c1', project: 'project:alpha' })
    const sealed = (): string => {
      throw new Error('sealed')
    }
    expect(traceScopeHandle(control, sealed, 'project:alpha', 'pi')).toBe('')
  })

  it('fails closed to empty when scope lookup itself throws', () => {
    // SAFETY: only scope() is exercised; the rest of the store is inert.
    const control = {
      scope: (): never => {
        throw new Error('db gone')
      }
    } as unknown as TraceControlStore
    expect(traceScopeHandle(control, () => 'fp:x', 'project:alpha', 'pi')).toBe('')
  })
})
