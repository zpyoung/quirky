import { describe, expect, it } from 'vitest'
import { splitViewSpec } from './stored-view-spec'
import type { ViewSpec } from './view-spec-types'
import { validateViewSpec } from './view-spec-validation'
import { visualItemTitle } from './visual-item-title'

/** The payload of a checked spec, written the way the host stores one; `cut` keeps only its start. */
function storedSpec(spec: ViewSpec, cut?: number) {
  // a producer may write the keys in any order
  const checked = validateViewSpec({ root: spec.root, title: spec.title })
  if (!checked.ok) {
    throw new Error(checked.errors.join('; '))
  }
  const whole = JSON.stringify(splitViewSpec(checked.spec).content)
  return {
    head: whole.slice(0, cut),
    byteLength: whole.length,
    digest: 'd',
    truncated: cut !== undefined
  }
}

const BOARD: ViewSpec = {
  title: 'Plan "B" \\ é',
  root: { type: 'section', props: { title: 'Not this one' } }
}

describe('visualItemTitle', () => {
  it('prefers the title the view was opened with', () => {
    expect(visualItemTitle({ title: 'Flow', spec: storedSpec(BOARD) })).toBe('Flow')
  })

  it("reads the spec's own title, also from a spec that arrived cut", () => {
    expect(visualItemTitle({ spec: storedSpec(BOARD) })).toBe(BOARD.title)
    expect(visualItemTitle({ spec: storedSpec(BOARD, 40) })).toBe(BOARD.title)
  })

  it('names nothing when the title itself was cut, or never led the spec', () => {
    expect(visualItemTitle({ spec: storedSpec(BOARD, 14) })).toBeUndefined()
    const { head: _head, ...rest } = storedSpec(BOARD)
    expect(visualItemTitle({ spec: { ...rest, head: '{"root":{"title":"Nested"}}' } })).toBe(
      undefined
    )
    expect(visualItemTitle({ spec: { ...rest, head: '{"title":"bad \\x"}' } })).toBeUndefined()
  })
})
