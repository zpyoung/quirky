// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop
} from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type { LoopConfig, LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { LoopEditForm } from '../LoopEditForm'

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: { repos: [] }) => unknown) => selector({ repos: [] })
}))

vi.mock('@/runtime/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: () => mocks.capabilities,
  subscribeLocalRuntimeCapabilityObservation: () => () => undefined
}))

const mocks = vi.hoisted(() => ({
  capabilities: ['loops.v1', 'loops.adaptive.v1', 'loops.budget.v1', 'loops.rubric.v1']
}))

const goalWithMore: Partial<LoopConfig> = {
  adaptive: {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      ...improveObjective,
      metric: { ...improveObjective.metric, label: 'Parse time', timeoutSeconds: 45 }
    },
    constraints: [
      {
        id: 'memory',
        probe: {
          kind: 'metric',
          command: 'node memory.mjs',
          timeoutSeconds: 30,
          unit: 'MB',
          bounds: { max: 512 }
        }
      }
    ]
  },
  budget: { maxResets: 2 }
}

function renderForm(loop: LoopSnapshot): ReturnType<typeof vi.fn> {
  const onSave = vi.fn()
  render(
    <TooltipProvider>
      <LoopEditForm loop={loop} busy={false} onSave={onSave} onCancel={vi.fn()} />
    </TooltipProvider>
  )
  return onSave
}

const save = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
}

afterEach(cleanup)

describe('editing the goal of a loop', () => {
  it('changes one field and keeps what the form can not show', () => {
    const onSave = renderForm(
      makeAdaptiveLoop(improveObjective, null, {}, { config: goalWithMore })
    )
    fireEvent.change(screen.getByLabelText('Target (optional)'), { target: { value: '80' } })
    save()
    expect(onSave.mock.calls[0][0]).toEqual({
      adaptive: {
        ...goalWithMore.adaptive,
        objective: { ...goalWithMore.adaptive?.objective, target: 80 }
      }
    })
  })

  it('keeps a script and a repeated command the one-per-line fields can not hold', () => {
    const [check] = completeObjective.signals
    const probe = { kind: 'command' as const, command: 'cd app\npnpm test', timeoutSeconds: 90 }
    const signals = [
      check,
      { ...check, id: 'check-2', label: 'Again', required: false },
      { ...check, id: 'check-3', probe }
    ]
    const onSave = renderForm(makeAdaptiveLoop({ ...completeObjective, signals }, null))
    fireEvent.change(screen.getByLabelText('Constraints'), { target: { value: 'pnpm lint' } })
    save()
    expect(onSave.mock.calls[0][0]).toMatchObject({
      adaptive: { objective: { signals }, constraints: [{ probe: { command: 'pnpm lint' } }] }
    })
  })

  it('removes the goal and its budget but not the limits when the loop returns to Standard', () => {
    const onSave = renderForm(
      makeAdaptiveLoop(improveObjective, null, {}, { config: goalWithMore })
    )
    fireEvent.click(screen.getByRole('radio', { name: 'Standard' }))
    expect(screen.getByText(/This removes the goal and its constraints/)).toBeInTheDocument()
    save()
    expect(onSave.mock.calls[0][0]).toEqual({ adaptive: null, budget: null })
  })

  it('turns the done check of a Standard loop into a required signal', () => {
    const loop = makeAdaptiveLoop(completeObjective, null)
    delete loop.config.adaptive
    loop.config.done = {
      check: { command: 'pnpm test', timeoutSeconds: 300, runWhen: 'every-iteration' }
    }
    const onSave = renderForm(loop)
    fireEvent.click(screen.getByRole('radio', { name: 'Adaptive' }))
    save()
    expect(onSave.mock.calls[0][0]).toMatchObject({
      done: {},
      adaptive: { objective: { signals: [{ required: true, probe: { command: 'pnpm test' } }] } }
    })
  })

  it('leaves a goal it can not read out of the change', () => {
    const loop = makeAdaptiveLoop(improveObjective, null)
    loop.config.adaptive = JSON.parse(
      '{"version":2,"evidenceScope":"loop","objective":{"kind":"explore"}}'
    )
    const onSave = renderForm(loop)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } })
    save()
    expect(onSave.mock.calls[0][0]).toEqual({ name: 'Renamed' })
  })
})
