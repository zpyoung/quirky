// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../shared/native-chat-session-options'
import type { ComposerSettings } from './composer-types'
import { ModeChip } from './ModeChip'

const MODES: [string, string, string?][] = [
  ['full-access', 'Full access'],
  ['auto', 'Auto'],
  ['accept-edits', 'Accept edits'],
  ['plan', 'Plan', 'Plans only, changes nothing'],
  ['ask', 'Ask']
]

const modeSelect = (
  currentValue: string,
  overrides: Partial<SessionOptionDescriptor> = {}
): SessionOptionDescriptor => ({
  id: 'permissionMode',
  label: 'Permissions',
  kind: {
    type: 'select',
    currentValue,
    choices: MODES.map(([value, label, description]) => ({
      value,
      label,
      ...(description ? { description } : {})
    }))
  },
  valueSource: 'applied',
  transport: 'agent-session',
  settable: true,
  ...overrides
})

function renderChip(
  snapshot: SessionOptionDescriptor[],
  props: { planModeAvailable?: boolean; notice?: string | null } = {}
) {
  const settings: ComposerSettings = {
    surface: {
      getSnapshot: () => snapshot,
      setOption: vi.fn(),
      invokeAction: vi.fn(),
      subscribe: () => () => {}
    },
    setOption: vi.fn()
  }
  const onPickMode = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <ModeChip
      settings={settings}
      planModeAvailable={props.planModeAvailable ?? true}
      open
      onOpenChange={onOpenChange}
      focusMode={false}
      notice={props.notice ?? null}
      onPickMode={onPickMode}
    />
  )
  return { onPickMode, onOpenChange }
}

afterEach(cleanup)

describe('ModeChip', () => {
  it('lists the modes from least to most access', () => {
    renderChip([modeSelect('ask')])
    expect(screen.getAllByRole('radio').map((row) => row.textContent)).toEqual([
      'Plan',
      'Ask',
      'Accept edits',
      'Auto',
      'Full access'
    ])
    expect(screen.getByRole('radio', { name: 'Ask' })).toHaveAttribute('aria-checked', 'true')
  })

  it('offers Plan only where the host supports it', () => {
    renderChip([modeSelect('ask')], { planModeAvailable: false })
    expect(screen.queryByRole('radio', { name: 'Plan' })).toBeNull()
  })

  it('applies the picked mode and closes', () => {
    const { onPickMode, onOpenChange } = renderChip([modeSelect('ask')])
    fireEvent.click(screen.getByRole('radio', { name: 'Auto' }))
    expect(onPickMode).toHaveBeenCalledWith('auto')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('tints only Full access with the warning tokens', () => {
    renderChip([modeSelect('full-access')])
    const chip = screen.getByRole('button', { name: 'Permission mode: Full access' })
    expect(chip.className).toContain('text-status-warning')
    cleanup()
    renderChip([modeSelect('plan')])
    expect(screen.getByRole('button', { name: 'Permission mode: Plan' }).className).not.toContain(
      'text-status-warning'
    )
  })

  it('dims every row of a locked mode and says why', () => {
    renderChip([modeSelect('ask', { settable: false, disabledReason: 'set-when-session-starts' })])
    expect(screen.getByRole('radio', { name: 'Auto' })).toBeDisabled()
    expect(screen.getByText('Set when the session starts')).toBeTruthy()
  })

  it('shows a command miss under the list', () => {
    renderChip([modeSelect('ask')], { notice: "No mode called 'yolo'" })
    expect(screen.getByRole('status')).toHaveTextContent("No mode called 'yolo'")
  })

  it('stays out of the toolbar when the agent has no modes', () => {
    // useSyncExternalStore needs a stable snapshot, or every read looks like a change
    const empty: SessionOptionDescriptor[] = []
    const { container } = render(
      <ModeChip
        settings={{
          surface: {
            getSnapshot: () => empty,
            setOption: vi.fn(),
            invokeAction: vi.fn(),
            subscribe: () => () => {}
          },
          setOption: vi.fn()
        }}
        planModeAvailable
        open={false}
        onOpenChange={() => {}}
        focusMode={false}
        notice={null}
        onPickMode={() => {}}
      />
    )
    expect(container).toBeEmptyDOMElement()
  })
})
