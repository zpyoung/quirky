import { createElement } from 'react'
import type { ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import type { ConnectionLogEntry } from '../transport/types'
import { ConnectionLog } from './ConnectionLog'

const entries: ConnectionLogEntry[] = [
  { id: 'event-1', ts: 1, level: 'info', message: 'Opening WebSocket' }
]

const duplicateEntries: ConnectionLogEntry[] = [
  { id: 'retry-1', ts: 1, level: 'info', message: 'Connection attempt started' },
  { id: 'retry-1', ts: 2, level: 'warn', message: 'Retry scheduled' }
]

const ofType = (renderer: ReactTestRenderer, type: string) =>
  renderer.root.findAll((node) => String(node.type) === type)

describe('ConnectionLog', () => {
  const renderLog = (fillAvailableHeight = false) =>
    mountTree(createElement(ConnectionLog, { entries, fillAvailableHeight }))

  it('keeps the compact height in pairing flows', () => {
    const containerStyles = ofType(renderLog(), 'View')[0]!.props.style

    expect(containerStyles).toContainEqual({ maxHeight: 240 })
  })

  it('fills the available diagnostics viewport', () => {
    const renderer = renderLog(true)

    expect(ofType(renderer, 'View')[0]!.props.style).toContainEqual({ flex: 1 })
    expect(ofType(renderer, 'ScrollView')).toHaveLength(1)
    expect(ofType(renderer, 'ScrollView')[0]!.props.style).toEqual({ flex: 1 })
  })

  it('does not emit duplicate-key warnings for repeated persisted event IDs', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mountTree(createElement(ConnectionLog, { entries: duplicateEntries }))

    expect(
      consoleError.mock.calls.some(([message]) =>
        String(message).includes('Encountered two children with the same key')
      )
    ).toBe(false)

    consoleError.mockRestore()
  })
})
