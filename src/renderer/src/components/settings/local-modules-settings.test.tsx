// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  LocalModuleBindingStatus,
  LocalModulePreview,
  LocalModuleResult,
  LocalModuleStatus,
  LocalModulesApi
} from '../../../../shared/local-modules/control'
import { DeveloperPermissionsPane } from './DeveloperPermissionsPane'
import { getDeveloperPermissionsPaneSearchEntries } from './developer-permissions-search'
import { matchesSettingsSearch } from './settings-search'

const SOURCE_A = '/Users/dev/checkout-a'
const SOURCE_B = '/Users/dev/checkout-b'
const MODULE = 'src/renderer/src/components/sidebar/FilterToggleRow.tsx'
const IMPORTER = 'src/renderer/src/components/sidebar/SidebarFilter.tsx'
const BINDING: LocalModuleBindingStatus = {
  id: 'source-a',
  root: SOURCE_A,
  selection: MODULE,
  moduleIds: [MODULE],
  state: 'active',
  activeRevision: 7
}
const PREVIEW: LocalModulePreview = {
  root: SOURCE_B,
  selection: MODULE,
  moduleIds: [MODULE],
  impactedModuleIds: [IMPORTER]
}
const command = vi.fn<LocalModulesApi['command']>()
const pickFolder = vi.fn<() => Promise<string | null>>()
let container: HTMLDivElement
let root: Root

function answer(
  status: Partial<LocalModuleStatus> = {},
  result: Omit<LocalModuleResult, 'status'> = {}
): LocalModuleResult {
  return {
    status: {
      enabled: true,
      available: true,
      instance: 'test-instance',
      revision: 7,
      bindings: [],
      windows: [],
      ...status
    },
    ...result
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  command.mockReset().mockResolvedValue(answer())
  pickFolder.mockReset().mockResolvedValue(null)
  Object.assign(window, { api: { localModules: { command }, repos: { pickFolder } } })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'api')
  Reflect.deleteProperty(window, '__quirkyLocalModules')
  vi.useRealTimers()
})

async function renderPane(): Promise<void> {
  await act(async () => root.render(<DeveloperPermissionsPane showMacPermissions={false} />))
}

function findButton(name: string, scope: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === name
  )
}

async function click(name: string, scope: ParentNode = document): Promise<void> {
  const button = findButton(name, scope)
  if (!button) {
    throw new Error(`Missing button: ${name}`)
  }
  await act(async () => button.click())
}

async function writeInput(label: string, value: string): Promise<void> {
  const field = Array.from(container.querySelectorAll('label')).find(
    (item) => item.textContent === label
  )
  const input = field && document.getElementById(field.htmlFor)
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (!(input instanceof HTMLInputElement) || !setValue) {
    throw new Error(`Missing input: ${label}`)
  }
  await act(async () => {
    setValue.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function bindingRow(id: string): HTMLElement {
  const row = container.querySelector<HTMLElement>(`[data-local-module-binding="${id}"]`)
  if (!row) {
    throw new Error(`Missing binding: ${id}`)
  }
  return row
}

function confirmationDialog(): HTMLElement {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!dialog) {
    throw new Error('Missing confirmation dialog')
  }
  return dialog
}

it('does not expose source controls or their search result without a desktop command bridge', async () => {
  Object.assign(window, { api: { localModules: { snapshot: vi.fn() } } })
  await renderPane()

  expect(container.querySelector('[data-settings-section="local-modules"]')).toBeNull()
  expect(
    getDeveloperPermissionsPaneSearchEntries().some((entry) => matchesSettingsSearch('hmr', entry))
  ).toBe(false)
})

it('uses explicit mode requests and keeps the installed renderer state on host refusal', async () => {
  command.mockResolvedValueOnce(answer({ enabled: false }))
  await renderPane()

  expect(container.textContent).toContain('Disabled')
  expect(container.textContent).not.toContain('Source root')
  expect(command.mock.calls).toEqual([[{ action: 'status' }]])
  expect(
    getDeveloperPermissionsPaneSearchEntries(false).some((entry) =>
      matchesSettingsSearch('hmr', entry)
    )
  ).toBe(true)

  command.mockResolvedValueOnce(answer({ enabled: false, error: 'Mode transition cancelled.' }))
  await click('Enable local development')
  expect(command).toHaveBeenLastCalledWith({ action: 'mode', enabled: true })
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Mode transition cancelled.')
  expect(container.textContent).not.toContain('Source root')

  command.mockResolvedValueOnce(answer())
  await click('Enable local development')
  expect(container.textContent).toContain('Source root')
  expect(container.querySelector('[role="alert"]')).toBeNull()

  command.mockResolvedValueOnce(answer({ enabled: false }))
  await click('Disable local development')
  expect(command).toHaveBeenLastCalledWith({ action: 'mode', enabled: false })
  expect(container.textContent).not.toContain('Source root')
})

it('offers a guarded installed-renderer switch in a companion window that survived recovery', async () => {
  Object.assign(window, { __quirkyLocalModules: {} })
  const recovered = { enabled: false, available: false, windows: [{ id: 1, activeRevision: 7 }] }
  command.mockResolvedValueOnce(answer(recovered))
  await renderPane()

  expect(container.textContent).toContain('this window still uses its local development renderer')
  expect(container.textContent).toContain('Applied revision: 7')
  expect(findButton('Enable local development')).toBeUndefined()
  expect(container.textContent).not.toContain('Source root')

  command.mockResolvedValueOnce(
    answer({ ...recovered, error: 'Save your draft before switching.' })
  )
  await click('Switch to installed renderer')
  expect(command).toHaveBeenLastCalledWith({ action: 'mode', enabled: false })
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    'Save your draft before switching.'
  )
  expect(findButton('Switch to installed renderer')?.disabled).toBe(false)
})

it('requires a fresh preview and does not report a binding after native approval is denied', async () => {
  await renderPane()
  const enteredRoot = '/Users/dev/Source alias'
  pickFolder.mockResolvedValueOnce(enteredRoot)
  await click('Browse…')
  await writeInput('Module selection', `./${MODULE}`)
  command.mockResolvedValueOnce(answer({}, { preview: PREVIEW }))
  await click('Preview selection')

  expect(command).toHaveBeenLastCalledWith({
    action: 'preview',
    root: enteredRoot,
    selection: `./${MODULE}`
  })
  const selection = container.querySelector('[aria-label="Selection preview"]')
  expect(selection?.textContent).toContain(SOURCE_B)
  expect(selection?.textContent).toContain(IMPORTER)
  expect(findButton('Request approval')?.disabled).toBe(false)

  await writeInput('Module selection', '../private')
  expect(findButton('Request approval')).toBeUndefined()
  command.mockResolvedValueOnce(answer({ error: 'Selection leaves the source root.' }))
  await click('Preview selection')
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    'Selection leaves the source root.'
  )
  expect(findButton('Request approval')).toBeUndefined()

  await writeInput('Module selection', MODULE)
  command.mockResolvedValueOnce(answer({}, { preview: PREVIEW }))
  await click('Preview selection')
  command.mockResolvedValueOnce(answer({ error: 'Source approval was declined.' }))
  await click('Request approval')

  expect(command).toHaveBeenLastCalledWith({ action: 'attach', root: SOURCE_B, selection: MODULE })
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    'Source approval was declined.'
  )
  expect(container.textContent).toContain('No source bindings.')
  expect(findButton('Request approval')?.disabled).toBe(false)
})

it('requires an explicit replacement and a preview against the latest observed revision', async () => {
  command.mockResolvedValueOnce(answer({ bindings: [BINDING] }))
  await renderPane()
  await writeInput('Source root', SOURCE_B)
  await writeInput('Module selection', MODULE)
  command.mockResolvedValueOnce(
    answer(
      { bindings: [BINDING] },
      {
        preview: { ...PREVIEW, conflicts: [{ moduleId: MODULE, bindingId: BINDING.id }] }
      }
    )
  )
  await click('Preview selection')

  const conflictPreview = container.querySelector('[aria-label="Selection preview"]')
  expect(conflictPreview?.textContent).toContain(`${MODULE} is owned by ${BINDING.id}`)
  expect(findButton('Request approval')?.disabled).toBe(true)
  await click('Use as replacement')
  expect(findButton('Request approval')).toBeUndefined()

  command.mockResolvedValueOnce(answer({ bindings: [BINDING] }, { preview: PREVIEW }))
  await click('Preview selection')
  expect(command).toHaveBeenLastCalledWith({
    action: 'preview',
    root: SOURCE_B,
    selection: MODULE,
    replaceId: BINDING.id
  })
  expect(findButton('Request approval')?.disabled).toBe(false)

  command.mockResolvedValueOnce(answer({ revision: 8, bindings: [BINDING] }))
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })
  expect(container.textContent).toContain('The graph changed. Preview the selection again.')
  expect(findButton('Request approval')?.disabled).toBe(true)

  command.mockResolvedValueOnce(answer({ revision: 8, bindings: [BINDING] }, { preview: PREVIEW }))
  await click('Preview selection')
  command.mockResolvedValueOnce(
    answer(
      { revision: 9, bindings: [{ ...BINDING, root: SOURCE_B, activeRevision: 9 }] },
      { bindingId: BINDING.id }
    )
  )
  await click('Request approval')
  expect(command).toHaveBeenLastCalledWith({
    action: 'attach',
    root: SOURCE_B,
    selection: MODULE,
    replaceId: BINDING.id,
    expectedRevision: 8
  })
  expect(bindingRow(BINDING.id).textContent).toContain(SOURCE_B)
  expect(findButton('Request approval')).toBeUndefined()
})

it('asks before detaching dependent bindings and leaves the graph in place if the retry fails', async () => {
  const dependent: LocalModuleBindingStatus = {
    ...BINDING,
    id: 'source-b',
    root: SOURCE_B,
    selection: IMPORTER,
    moduleIds: [IMPORTER]
  }
  const status = { bindings: [BINDING, dependent] }
  command.mockResolvedValueOnce(answer(status))
  await renderPane()
  const refused = answer(
    { ...status, error: 'The importer needs an export from this source.' },
    {
      blockers: [dependent.id]
    }
  )
  command.mockResolvedValueOnce(refused)
  await click('Detach', bindingRow(BINDING.id))
  expect(confirmationDialog().textContent).toContain(dependent.id)
  await click('Cancel', confirmationDialog())
  expect(command).toHaveBeenLastCalledWith({ action: 'detach', id: BINDING.id })
  expect(bindingRow(dependent.id).textContent).toContain(IMPORTER)

  command.mockResolvedValueOnce(refused)
  await click('Detach', bindingRow(BINDING.id))
  command.mockRejectedValueOnce(
    new Error("Error invoking remote method 'localModules:command': Error: Host connection closed.")
  )
  await click('Detach all affected bindings', confirmationDialog())
  expect(confirmationDialog().querySelector('[role="alert"]')?.textContent).toBe(
    'The local modules request failed: Host connection closed.'
  )
  expect(bindingRow(BINDING.id).textContent).toContain(MODULE)

  command.mockResolvedValueOnce(answer({ revision: 8 }))
  await click('Detach all affected bindings', confirmationDialog())
  expect(command).toHaveBeenLastCalledWith({ action: 'detach', id: BINDING.id, cascade: true })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(container.textContent).toContain('No source bindings.')
})

it('shows actual lag and last-good diagnostics while rolling back, resuming and resetting', async () => {
  const broken: LocalModuleBindingStatus = {
    ...BINDING,
    state: 'error',
    activeRevision: 6,
    pendingRevision: 7,
    diagnostics: [{ message: 'Missing export', moduleId: MODULE, importChain: [IMPORTER, MODULE] }],
    timing: { compileMs: 0 }
  }
  command.mockResolvedValueOnce(
    answer({
      bindings: [broken],
      windows: [
        {
          id: 1,
          entry: 'index',
          activeRevision: 6,
          pendingRevision: 7,
          timing: { deliveryMs: 2, commitMs: 0 }
        },
        { id: 2, entry: 'popout', activeRevision: 7 }
      ]
    })
  )
  await renderPane()
  const row = bindingRow(BINDING.id)
  expect(row.textContent).toContain('Active revision: 6')
  expect(row.textContent).toContain('Pending revision: 7')
  expect(row.textContent).toContain(`${IMPORTER} → ${MODULE}`)
  expect(row.textContent).toContain('Compile: 0 ms')
  expect(container.textContent).toContain('Behind current revision')
  expect(container.textContent).toContain('Delivery: 2 ms')
  expect(container.textContent).toContain('Commit: 0 ms')

  const rolledBack = Promise.withResolvers<LocalModuleResult>()
  command.mockReturnValueOnce(rolledBack.promise)
  await click('Roll back', row)
  expect(command).toHaveBeenLastCalledWith({ action: 'rollback', id: BINDING.id })
  expect(row.textContent).toContain('Missing export')
  expect(findButton('Resume', row)).toBeUndefined()
  await act(async () =>
    rolledBack.resolve(
      answer({ revision: 8, bindings: [{ ...BINDING, state: 'paused', activeRevision: 8 }] })
    )
  )
  expect(row.textContent).toContain('Paused')

  command.mockResolvedValueOnce(
    answer({
      revision: 8,
      bindings: [{ ...BINDING, state: 'building', activeRevision: 8, pendingRevision: 9 }]
    })
  )
  await click('Resume', row)
  expect(command).toHaveBeenLastCalledWith({ action: 'resume', id: BINDING.id })
  expect(row.textContent).toContain('Building')

  await click('Reset local modules')
  expect(command).toHaveBeenLastCalledWith({ action: 'resume', id: BINDING.id })
  command.mockResolvedValueOnce(answer({ revision: 9 }))
  await click('Reset to installed modules', confirmationDialog())
  expect(command).toHaveBeenLastCalledWith({ action: 'reset' })
  expect(findButton('Disable local development')).toBeDefined()
  expect(container.textContent).toContain('No source bindings.')
})

it('ignores a stale status read after a user command and picks up later CLI changes', async () => {
  const initial = answer({ bindings: [BINDING] })
  command.mockResolvedValueOnce(initial)
  await renderPane()
  const stale = Promise.withResolvers<LocalModuleResult>()
  command.mockReturnValueOnce(stale.promise)
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })

  command.mockResolvedValueOnce(answer({ revision: 8 }))
  await click('Detach', bindingRow(BINDING.id))
  await act(async () => stale.resolve(initial))
  expect(container.textContent).toContain('No source bindings.')
  expect(container.querySelector('[data-local-module-binding]')).toBeNull()

  command.mockResolvedValueOnce(
    answer({ revision: 9, bindings: [{ ...BINDING, id: 'cli-source', activeRevision: 9 }] })
  )
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(bindingRow('cli-source').textContent).toContain('Active revision: 9')
})
