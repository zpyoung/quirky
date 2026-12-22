// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalProcessExitOverlay } from './TerminalProcessExitOverlay'

describe('TerminalProcessExitOverlay', () => {
  afterEach(cleanup)

  it('preserves the exit code for other shell failures', () => {
    render(
      <TerminalProcessExitOverlay
        processExit={{ paneId: 1, exitCode: 7 }}
        onRestart={vi.fn()}
        onClose={vi.fn()}
      />
    )

    expect(screen.getByRole('alert').textContent).toContain('exit code 7')
  })
})
