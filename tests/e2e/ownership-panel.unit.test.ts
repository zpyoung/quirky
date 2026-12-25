// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ownershipHost, type OwnershipHost, type Tree } from './helpers/ownership-plugin-host'

const RETRY_LOOP = 'plugins/issues/src/workflows/launch-retry.ts'
const html = readFileSync('plugins/ownership/src/ui/ownership.html', 'utf8')
let script = ''
let host: OwnershipHost
let tree: Tree

const status = () => document.getElementById('status-line')?.textContent
const text = (label: string) =>
  document.querySelector(`section[aria-label="${label}"]`)?.textContent ?? ''
const findButton = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent) === name
  )
const press = (name: string) => {
  const found = findButton(name)
  if (!found) {
    throw new Error(`Missing button: ${name}`)
  }
  found.focus()
  found.click()
}
const fill = (label: string, value: string, within: ParentNode = document) => {
  const id = [...within.querySelectorAll('label')].find((node) => node.textContent === label)
  const control = document.getElementById(id?.htmlFor ?? '')
  if (
    !(control instanceof HTMLTextAreaElement) &&
    !(control instanceof HTMLInputElement) &&
    !(control instanceof HTMLSelectElement)
  ) {
    throw new Error(`Missing field: ${label}`)
  }
  control.value = value
  control.dispatchEvent(new Event('input'))
}

async function open(kind: 'desktop' | 'paired-device' = 'desktop') {
  vi.stubGlobal('quirky', {
    commands: { invoke: (id: string, input: unknown) => host.panelCommand(id, input, kind) },
    on: () => () => {},
    view: () => {}
  })
  document.body.innerHTML = html
  new Function(script)()
  await vi.waitFor(() => expect(status()).toMatch(/Up to date|Read only/))
}

beforeEach(async () => {
  script ||=
    (
      await build({
        entryPoints: [resolve('plugins/ownership/src/ui/ownership.js')],
        alias: { '@quirky/plugin-sdk/panel': resolve('src/packages/plugin-sdk/panel.js') },
        bundle: true,
        format: 'iife',
        write: false
      })
    ).outputFiles[0]?.text ?? ''
  host = await ownershipHost()
  tree = await host.worktree('panel')
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  host.close()
})

it('lets a person accept a map, but turns nothing on before the pilot is reviewed', async () => {
  await host.value('ownership_map_propose', {
    path: 'ownership-map.json',
    workspaceId: `worktree:${tree.id}`
  })
  await open()
  expect(text('Domains')).toContain('No map yet')
  expect(text('Proposed map')).toContain('pipelines.launch-receipt')
  press('Accept map')
  await vi.waitFor(() => expect(text('Domains')).toContain('Accepted by'))
  expect(findButton('Accept map')).toBeUndefined()
  expect(text('Automatic consultation')).toContain('Off. No owner agent starts.')
  expect(text('Automatic consultation')).toContain('Reviewed: 0/5')

  for (const control of ['Turn on consultation', 'Enforce for Issues']) {
    press(control)
    await vi.waitFor(() => expect(status()).toBe('Review more checked changes first.'))
    expect(document.getElementById('status-line')?.getAttribute('role')).toBe('alert')
    press('Refresh')
    await vi.waitFor(() => expect(status()).toBe('Up to date.'))
  }
  expect(text('Domains')).not.toContain('Enforced')
})

it('shows who already does what a change adds, and records an exception and a review', async () => {
  await host.adoptMap(tree)
  host.put(tree.path, RETRY_LOOP, 'while (!reply) launch(newOperationId())\n')
  const source = host.agent('lead', `worktree:${tree.id}`)
  await host.value(
    'ownership_plan',
    {
      title: 'Retry a lost launch',
      changes: [
        {
          id: 'retry',
          behavior: 'lost-launch-recovery',
          paths: [RETRY_LOOP],
          contracts: [],
          newMechanism: null
        }
      ]
    },
    source
  )
  await host.value('ownership_check', {}, source)
  await open()
  expect(text('Changes')).toContain('Needs an answer (advisory)')
  press('Retry a lost launch')
  await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('H1'))
  expect(text('Pipelines')).toContain('Already done bypipelines.launch-receipt')
  expect(text('Pipelines')).toContain('Adds a second version of an owned behavior')

  press('Allow this version for Pipelines')
  await vi.waitFor(() => expect(status()).toContain('An exception needs a reason'))
  const section = document.querySelector('section[aria-label="Pipelines"]')
  fill('Reason for an exception', 'Trial for one release.', section ?? document)
  // Typing survives the periodic refresh.
  await host.value('ownership_check', {}, source)
  press('Refresh')
  await vi.waitFor(() => expect(status()).toBe('Up to date.'))
  press('Allow this version for Pipelines')
  await vi.waitFor(() => expect(text('Exceptions')).toContain('Trial for one release.'))
  expect(text('Pipelines')).toContain('Covered byException')

  fill('Result', 'useful')
  fill('Minutes you spent', '4')
  press('Save review')
  await vi.waitFor(() => expect(text('Your review')).toContain('Useful catch'))
  press('Back to Ownership')
  await vi.waitFor(() => expect(text('Pilot results')).toContain('Useful catch10'))
  expect(text('Pilot results')).toContain('Owner agent costNo owner agent has started')
})

it('lets a phone read everything and change nothing', async () => {
  await host.adoptMap(tree)
  await open('paired-device')
  expect(status()).toContain('Read only.')
  expect(text('Domains')).toContain('Issues')
  expect([...document.querySelectorAll('button')].map((node) => node.textContent)).toEqual([
    'Refresh'
  ])
  expect(document.querySelectorAll('#view-root select')).toHaveLength(0)
  await expect(
    host.panelCommand(
      'panel.action',
      { projectKey: 'project:quirky', change: { action: 'consultation.set', automatic: false } },
      'paired-device'
    )
  ).rejects.toThrow('scope_denied')
})

it('deletes a project only after a second press', async () => {
  await host.adoptMap(tree)
  await open()
  press('Delete ownership data…')
  await vi.waitFor(() => expect(document.activeElement).toBe(findButton('Cancel')))
  press('Delete ownership data')
  await vi.waitFor(() => expect(text('Domains')).toContain('No map yet'))
})
