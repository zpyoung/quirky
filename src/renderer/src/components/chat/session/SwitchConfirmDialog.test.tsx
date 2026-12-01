// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SwitchConfirmDialog, type SwitchConfirmDialogProps } from './SwitchConfirmDialog'

afterEach(cleanup)

function renderDialog(overrides: Partial<SwitchConfirmDialogProps> = {}) {
  const onConfirm = vi.fn()
  const onCancel = vi.fn()
  render(
    <SwitchConfirmDialog
      open
      fromLabel="Claude"
      toLabel="Codex"
      submitting={false}
      turnRunning={false}
      background={[]}
      pendingPrompts={[]}
      onConfirm={onConfirm}
      onCancel={onCancel}
      {...overrides}
    />
  )
  return { onConfirm, onCancel }
}

describe('SwitchConfirmDialog', () => {
  it('asks to stop a running turn and keeps what was written', () => {
    const { onConfirm } = renderDialog({ turnRunning: true })
    expect(screen.getByRole('dialog', { name: 'Claude is still working' })).toBeTruthy()
    expect(
      screen.getByText(/Stop this turn and switch to Codex\? What Claude has written so far stays/)
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop and switch' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('lists what background work will stop', () => {
    renderDialog({
      background: [
        { kind: 'subagent', label: 'audit retry call sites' },
        { kind: 'subagent', label: 'write backoff tests' },
        { kind: 'shell', label: 'pnpm vitest --watch' }
      ]
    })
    expect(screen.getByRole('dialog', { name: 'Background work will stop' })).toBeTruthy()
    const items = within(screen.getByRole('list', { name: 'Will stop' })).getAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Subagent: audit retry call sites',
      'Subagent: write backoff tests',
      'Shell: pnpm vitest --watch'
    ])
    expect(screen.getByText('Their results so far go to Codex.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Stop and switch' })).toBeTruthy()
  })

  it('shows the request that is waiting and offers to carry it over', () => {
    const { onConfirm } = renderDialog({
      pendingPrompts: [{ kind: 'approval', text: 'rm -rf build && pnpm build' }]
    })
    expect(screen.getByRole('dialog', { name: 'Claude is waiting on you' })).toBeTruthy()
    expect(screen.getByText('rm -rf build && pnpm build')).toBeTruthy()
    expect(screen.getByText(/Codex gets it as an open item/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stop and switch' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Switch and carry it over' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('backs out through a quiet Cancel that is not destructive', () => {
    const { onCancel, onConfirm } = renderDialog({ turnRunning: true })
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    expect(cancel).toHaveAttribute('data-variant', 'ghost')
    fireEvent.click(cancel)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('holds both buttons while the switch is in flight', () => {
    renderDialog({ turnRunning: true, submitting: true })
    expect(screen.getByRole('button', { name: 'Switching…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  })

  it('draws nothing while closed', () => {
    renderDialog({ open: false, turnRunning: true })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
