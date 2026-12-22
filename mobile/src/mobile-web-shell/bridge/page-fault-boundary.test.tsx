import { createElement, type ReactElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { mountTreeAsync } from '../../test-support/mounted-react'
import { createFakeBridgePortPair } from './bridge-port-pair-test-harness'
import { PageFaultBoundary } from './page-fault-boundary'

const FAILURE = new Error('the route threw')

function Throws(): ReactElement {
  throw FAILURE
}

function Renders(): ReactElement {
  return createElement('div', null, 'a worktree list')
}

function boundary(child: () => ReactElement, onFault: (error: unknown) => void): ReactElement {
  return createElement(PageFaultBoundary, { onFault }, createElement(child))
}

let logged: MockInstance<typeof console.error>

beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  logged.mockRestore()
})

describe('the page fault boundary', () => {
  it.each([
    ['reports a throw from the tree it wraps and leaves nothing on the page', Throws, [FAILURE]],
    ['stays out of the way of a tree that renders', Renders, []]
  ])('%s', async (_name, child, expected) => {
    const faults: unknown[] = []
    const tree = await mountTreeAsync(boundary(child, (error) => faults.push(error)))
    expect(faults).toEqual(expected)
    expect(tree.toJSON() === null).toBe(child === Throws)
  })

  it('reports once, because a faulted page never renders the tree that threw again', async () => {
    const faults: unknown[] = []
    const render = (): ReactElement => boundary(Throws, (error) => faults.push(error))
    const tree = await mountTreeAsync(render())
    await act(async () => {
      tree.update(render())
    })
    expect(faults).toEqual([FAILURE])
  })

  it('carries the throw across a real bridge to the shell that mounted the page', async () => {
    const pair = createFakeBridgePortPair()
    await pair.flush()
    await mountTreeAsync(
      boundary(Throws, (error) => {
        pair.client.notifyPageFault(error)
      })
    )
    await pair.flush()
    expect(pair.pageFaults).toEqual([
      { category: 'Error', message: 'the route threw', isRpcDeliveryUnknown: false }
    ])
  })
})
