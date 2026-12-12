// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeContext, type MarkdownRuntime } from '../runtime'
import { TargetChip } from './TargetChip'

afterEach(cleanup)

function chipRuntime(openFile: NonNullable<MarkdownRuntime['assets']>['openFile']): {
  current: MarkdownRuntime
} {
  return {
    current: {
      onOpenLink: () => {},
      assets: {
        resolveFiles: async () => ({}),
        resolveImages: async () => ({}),
        openFile
      }
    }
  }
}
function renderChip(chip: React.ComponentProps<typeof TargetChip>) {
  const openFile = vi.fn()
  const runtime = chipRuntime(openFile)
  render(
    <RuntimeContext.Provider value={runtime}>
      <TargetChip {...chip} />
    </RuntimeContext.Provider>
  )
  fireEvent.click(screen.getByRole('button'))
  return openFile
}

describe('TargetChip', () => {
  it('opens a written path:line:col at its column', () => {
    const openFile = renderChip({
      text: 'src/a.ts:12:4',
      target: { kind: 'path', path: 'src/a.ts', line: 12, column: 4 },
      line: 12
    })
    expect(openFile).toHaveBeenCalledWith('src/a.ts', 12, 4)
  })

  it('drops the written column when the resolver moved the line', () => {
    const openFile = renderChip({
      text: 'src/a.ts:12:4',
      target: { kind: 'path', path: 'src/a.ts', line: 12, column: 4 },
      line: 30
    })
    expect(openFile).toHaveBeenCalledWith('src/a.ts', 30, undefined)
  })
})
