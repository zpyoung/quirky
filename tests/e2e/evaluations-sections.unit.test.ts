// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const project = 'project:shop'
const html = readFileSync('plugins/evaluations/src/ui/evaluations.html', 'utf8')
let script: string
let asked: string[]
let restore: (saved: unknown) => Promise<void>

const tabs = () => [...document.querySelectorAll('#sections button')]
const openTab = () => document.querySelector('#sections [aria-current="page"]')?.textContent
const start = () => {
  document.body.innerHTML = html
  new Function(script)()
}
const press = (name: string) => {
  const found = [...document.querySelectorAll('button')].find((node) => node.textContent === name)
  if (!found) {
    throw new Error(`Missing button: ${name}`)
  }
  found.click()
}

beforeEach(async () => {
  script ??=
    (
      await build({
        entryPoints: [resolve('plugins/evaluations/src/ui/evaluations.js')],
        alias: { '@quirky/plugin-sdk/panel': resolve('src/packages/plugin-sdk/panel.js') },
        bundle: true,
        format: 'iife',
        write: false
      })
    ).outputFiles[0]?.text ?? ''
  asked = []
  vi.stubGlobal('quirky', {
    commands: {
      invoke: (id: string) => {
        asked.push(id)
        return id === 'panel.projects'
          ? Promise.resolve({ projects: [{ key: project, label: 'Shop' }], canManage: true })
          : new Promise(() => {})
      }
    },
    on: () => () => {},
    view: (_version: number, _capture: unknown, onRestore: typeof restore) => {
      restore = onRestore
    }
  })
  start()
  await vi.waitFor(() => expect(openTab()).toBe('Overview'))
})
afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('offers only the sections that exist, and each reads its own data', async () => {
  expect(tabs().map(({ textContent }) => textContent)).toEqual([
    'Overview',
    'Outcomes',
    'Verified work',
    'Datasets',
    'Reviewers',
    'Experiments',
    'Improvements'
  ])
  for (const [name, command] of [
    ['Outcomes', 'outcomes.read'],
    ['Verified work', 'workEvidence.read'],
    ['Datasets', 'datasets.read'],
    ['Reviewers', 'reviews.read'],
    ['Experiments', 'experiments.read'],
    ['Improvements', 'proposals.read']
  ]) {
    asked = []
    press(name)
    expect(openTab()).toBe(name)
    await vi.waitFor(() => expect(asked).toEqual([command]))
  }
})

it('opens Overview when a newer release saved a section that this one lacks', async () => {
  await restore({ projectKey: project, section: 'datasets' })
  expect(openTab()).toBe('Datasets')
  await restore({ projectKey: project, section: 'not-here-yet' })
  expect(openTab()).toBe('Overview')
})

it('stays on a section that was opened while the projects were loading', async () => {
  start()
  asked = []
  press('Datasets')
  await vi.waitFor(() => expect(asked).toContain('datasets.read'))
  expect(openTab()).toBe('Datasets')
  expect(asked).not.toContain('panel.read')
})
