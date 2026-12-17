// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LocalModuleActivationPlan as ActivationPlan } from '../../../../shared/local-modules/activation-plan'
import type { LocalModuleResult, LocalModulesApi } from '../../../../shared/local-modules/control'
import { LocalModuleActivationPlan } from './LocalModuleActivationPlan'

const MODULE = 'src/renderer/src/components/sidebar/FilterToggleRow.tsx'
const ENTRY = 'src/renderer/src/App.tsx'
const OTHER_CHAIN = ['src/renderer/src/components/sidebar/Other.tsx', MODULE]
const PLAN: ActivationPlan = {
  version: 1,
  id: 'a'.repeat(64),
  installedBuild: 'b'.repeat(64),
  graphRevision: 7,
  sources: [],
  groups: [
    {
      moduleIds: [MODULE],
      action: 'reload-windows',
      reason: 'The module is imported by the window entry.',
      chain: [ENTRY, MODULE],
      chains: [[ENTRY, MODULE], OTHER_CHAIN],
      owners: [],
      windows: ['index', 'popout'],
      services: [],
      stateAtRisk: ['unsaved-draft'],
      missingCapabilities: [],
      alternatives: ['remount']
    }
  ],
  action: 'reload-windows',
  consent: ['reset-state', 'reload-windows'],
  automatic: false
}
const STATUS: LocalModuleResult['status'] = {
  enabled: true,
  available: true,
  instance: 'test-instance',
  revision: 8,
  bindings: [],
  windows: []
}
const command = vi.fn<LocalModulesApi['command']>()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  command.mockReset().mockResolvedValue({ status: STATUS })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function renderPlan(plan: ActivationPlan = PLAN): Promise<void> {
  await act(async () => root.render(<LocalModuleActivationPlan plan={plan} command={command} />))
}

function buttons(): string[] {
  return Array.from(container.querySelectorAll('button')).map((button) => button.textContent ?? '')
}

async function click(name: string): Promise<void> {
  const button = Array.from(container.querySelectorAll('button')).find(
    (item) => item.textContent === name
  )
  if (!button) {
    throw new Error(`Missing button: ${name}`)
  }
  await act(async () => button.click())
}

it('explains the reason, chain, windows and state at risk in a labelled region', async () => {
  await renderPlan()

  const region = container.querySelector('section[aria-labelledby]')
  const label = region && document.getElementById(region.getAttribute('aria-labelledby') ?? '')
  expect(label?.textContent).toBe('Reload affected windows')
  const text = region?.textContent ?? ''
  expect(text).toContain('The module is imported by the window entry.')
  expect(text).toContain(`${ENTRY} → ${MODULE}`)
  expect(text).toContain('Main window, Pop-out windows')
  expect(text).toContain('Unsaved drafts')
  expect(text).toContain('Allow windows to reload')
  expect(buttons()).toContain('Other chains (1)')
})

it('offers Keep current plus exactly the routes the plan allows', async () => {
  await renderPlan()
  expect(buttons().filter((name) => name !== 'Other chains (1)')).toEqual([
    'Keep current',
    'Reload affected windows',
    'Apply with reset'
  ])
})

it('requests the chosen route and sends nothing for Keep current', async () => {
  await renderPlan()
  await click('Apply with reset')
  expect(command.mock.calls).toEqual([[{ action: 'apply', planId: PLAN.id, route: 'remount' }]])

  command.mockClear()
  await click('Keep current')
  expect(command).not.toHaveBeenCalled()
  expect(container.querySelector('section')).toBeNull()
})

it('shows the host error and blockers inline', async () => {
  command.mockResolvedValueOnce({
    status: { ...STATUS, error: 'The plan is stale.' },
    blockers: ['source-b']
  })
  await renderPlan()
  await click('Reload affected windows')

  const alert = container.querySelector('[role="alert"]')
  expect(alert?.textContent).toContain('The plan is stale.')
  expect(alert?.textContent).toContain('source-b')

  command.mockRejectedValueOnce(new Error('bridge closed'))
  await click('Reload affected windows')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    'The apply request failed'
  )
})

it('disables the route buttons while a request is pending', async () => {
  let finish: (result: LocalModuleResult) => void = () => {}
  command.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
  await renderPlan()
  await click('Apply with reset')

  const routeButtons = Array.from(container.querySelectorAll('button')).filter((button) =>
    ['Apply with reset', 'Reload affected windows'].includes(button.textContent ?? '')
  )
  expect(routeButtons.every((button) => button.disabled)).toBe(true)
  await act(async () => finish({ status: STATUS }))
  expect(routeButtons.every((button) => !button.disabled)).toBe(true)
})

it('does not offer apply buttons for an unreferenced staged change', async () => {
  await renderPlan({ ...PLAN, groups: [], action: 'remount', consent: [] })
  expect(buttons()).toEqual(['Keep current'])
})
