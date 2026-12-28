// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { PluginProjectGrantDialog } from './PluginProjectGrantDialog'

const plugin: PluginHostListEntry = {
  pluginKey: 'lab.notebook',
  consentFingerprint: null,
  name: 'Notebook',
  version: '1.0.0',
  publisher: 'lab',
  status: 'pending',
  needsProjectGrants: true,
  needsReconsent: false,
  isDev: false,
  official: false,
  bundled: false,
  capabilities: [],
  panels: [],
  commands: [],
  hasWorker: false,
  restarts: 0
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('starts unchecked and saves everything after Select all', async () => {
  vi.stubGlobal('api', {
    plugins: {
      listProjectChoices: async () => [
        { key: 'project:a', kind: 'project', name: 'App' },
        { key: 'folder:f', kind: 'folder', name: 'Notes' }
      ]
    }
  })
  const onSave = vi.fn(async () => {})
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  await act(async () => {
    root.render(<PluginProjectGrantDialog plugin={plugin} onCancel={vi.fn()} onSave={onSave} />)
  })
  const boxes = () => [...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')]
  const button = (text: string) =>
    [...document.querySelectorAll('button')].find((entry) => entry.textContent === text)!

  expect(boxes().map((box) => box.getAttribute('aria-checked'))).toEqual([
    'false',
    'false',
    'false'
  ])
  expect(button('Save').disabled).toBe(true)
  await act(async () => boxes()[0]!.click())
  await act(async () => button('Save').click())

  expect(onSave).toHaveBeenCalledWith('lab.notebook', ['project:a', 'folder:f'], undefined)
  act(() => root.unmount())
})

it('grants future projects only when its checkbox is set, independent of Select all', async () => {
  vi.stubGlobal('api', {
    plugins: {
      listProjectChoices: async () => [
        { key: 'project:a', kind: 'project', name: 'App' },
        { key: 'folder:f', kind: 'folder', name: 'Notes' }
      ]
    }
  })
  const onSave = vi.fn(async () => {})
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const futurePlugin = { ...plugin, projectAccess: { fixed: false, autoGrantFuture: false } }
  await act(async () => {
    root.render(
      <PluginProjectGrantDialog plugin={futurePlugin} onCancel={vi.fn()} onSave={onSave} />
    )
  })
  const boxes = () => [...document.querySelectorAll<HTMLButtonElement>('[role="checkbox"]')]
  const checked = () => boxes().map((box) => box.getAttribute('aria-checked'))

  expect(checked()).toEqual(['false', 'false', 'false', 'false'])
  await act(async () => boxes()[0]!.click())
  expect(checked()).toEqual(['true', 'true', 'true', 'false'])
  await act(async () => boxes()[3]!.click())
  await act(async () =>
    [...document.querySelectorAll('button')].find((entry) => entry.textContent === 'Save')!.click()
  )

  expect(onSave).toHaveBeenCalledWith('lab.notebook', ['project:a', 'folder:f'], true)
  act(() => root.unmount())
})
