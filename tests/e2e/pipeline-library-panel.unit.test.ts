// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { parsePipelineYaml } from '../../plugins/pipelines/src/domain/pipeline-yaml'
import { definitionYamlPath } from '../../plugins/pipelines/src/library/definition-yaml-files'
import plugin from '../../plugins/pipelines/src/worker'
import { openPipelinesPanel } from './helpers/pipelines-panel-document'

const manifest = z
  .object({
    contributes: z.object({
      commands: z.array(z.object({ id: z.string() })),
      provides: z.array(z.object({ handler: z.string() })),
      liveResources: z.array(z.object({ handler: z.string() }))
    })
  })
  .parse(JSON.parse(readFileSync('plugins/pipelines/quirky-plugin.json', 'utf8')))
const projectKey = 'project:shop'
const cleanups: (() => void)[] = []

afterEach(() => {
  plugin.dispose?.()
  document.body.innerHTML = ''
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

const definition = z.object({
  name: z.string(),
  revision: z.number(),
  rawYaml: z.string(),
  archivedAt: z.number().nullable()
})

type Send = Context['requests']['send']

async function open(send: Send = async () => ({ available: false, reason: 'not_enabled' })) {
  const directory = mkdtempSync(join(tmpdir(), 'pipeline-library-panel-'))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  // SAFETY: the library commands use only these host capabilities.
  const context = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
    profile: { directory: async () => ({ path: directory, generation: 'current' }) },
    projects: {
      catalog: async () => ({
        approved: [projectKey],
        projects: [{ id: 'shop', displayName: 'Shop' }],
        folders: []
      })
    },
    requests: { send }
  } as unknown as Context
  const command = await preparePlugin(plugin, [
    ...manifest.contributes.commands.map((entry) => entry.id),
    ...manifest.contributes.provides.map((entry) => entry.handler),
    ...manifest.contributes.liveResources.map((entry) => entry.handler)
  ])
  const act = async (action: string, payload: Record<string, unknown>) =>
    definition.parse(await command('panel.action', context, { projectKey, action, payload }))
  const read = async (id: string) =>
    z
      .object({ definition })
      .parse(await command('panel.read', context, { projectKey, view: 'definition', id }))
      .definition
  const { navigate } = openPipelinesPanel((name, input) => command(name, context, input))
  await vi.waitFor(() => expect(shown(/^Feature \(r1\)$/)).toBeTruthy())
  shown(/^Feature \(r1\)$/)!.click()
  const fromPhone = (id: string, input: object) =>
    command(
      id,
      {
        ...context,
        invocation: { kind: 'paired-device', subject: 'phone', projectKeys: [projectKey] }
      },
      { projectKey, ...input }
    )
  return {
    act,
    read,
    navigate,
    fromPhone,
    file: definitionYamlPath(directory, projectKey, 'feature')
  }
}

function shown(text: RegExp) {
  return [...document.querySelectorAll('button')].find((node) => text.test(node.textContent ?? ''))
}

async function press(text: RegExp) {
  await vi.waitFor(() => expect(shown(text)?.disabled).toBe(false))
  shown(text)!.click()
}

const page = () => document.getElementById('view-root')!.textContent ?? ''
const editor = () =>
  document.querySelector<HTMLTextAreaElement>('[aria-label="Pipeline YAML editor"]')!

function type(yaml: string) {
  editor().value = yaml
  editor().dispatchEvent(new Event('input'))
}

it('shows what a restore changes before it happens, and brings an archived pipeline back', async () => {
  const f = await open()
  const original = (await f.read('feature')).rawYaml
  await press(/^YAML$/)
  type(original.replace('name: Feature', 'name: Ship it'))
  await press(/^Save YAML$/)
  await vi.waitFor(() => expect(shown(/^Ship it \(r2\)$/)).toBeTruthy())
  await press(/^Archive$/)
  await vi.waitFor(() => expect(shown(/^Ship it \(r3\) \[archived\]$/)).toBeTruthy())

  await press(/^Revisions$/)
  await vi.waitFor(() => expect(page()).toContain('r1 (seed)'))
  expect(shown(/^Restore$/)).toBeUndefined()
  await press(/^Compare r1$/)
  await vi.waitFor(() => expect(page()).toContain('Restoring r1 makes these changes:'))
  expect(page()).toContain('-name: Ship it')
  expect(page()).toContain('+name: Feature')
  expect(page()).toContain('takes the pipeline out of the archive')
  expect((await f.read('feature')).revision).toBe(3)

  await press(/^Restore$/)
  await vi.waitFor(() => expect(page()).toContain('r4 (restore)'))
  expect(await f.read('feature')).toMatchObject({
    name: 'Feature',
    rawYaml: original,
    archivedAt: null
  })
})

it('keeps typed YAML when someone else saves first, and never saves it over them unasked', async () => {
  const f = await open()
  const original = (await f.read('feature')).rawYaml
  await press(/^YAML$/)
  const mine = original.replace('name: Feature', 'name: Mine')
  type(mine)
  const theirs = original.replace('name: Feature', 'name: Theirs')
  await f.act('definition.saveYaml', { id: 'feature', rawYaml: theirs, expectedRevision: 1 })

  await press(/^Save YAML$/)
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('nothing was saved')
  )
  await vi.waitFor(() => expect(page()).toContain('now at r2. Your unsaved edits started from r1'))
  expect(editor().value).toBe(mine)
  expect(shown(/^Save YAML$/)!.disabled).toBe(true)
  expect((await f.read('feature')).rawYaml).toBe(theirs)

  await press(/^Keep my edits$/)
  await press(/^Save YAML$/)
  await vi.waitFor(() => expect(shown(/^Mine \(r3\)$/)).toBeTruthy())
  expect((await f.read('feature')).rawYaml).toBe(mine)
})

it('shows an edit made in the file before replacing or using it', async () => {
  const f = await open()
  const original = (await f.read('feature')).rawYaml
  await press(/^YAML$/)
  const mine = original.replace('name: Feature', 'name: Mine')
  type(mine)
  const outside = original.replace('name: Feature', 'name: From the file')
  writeFileSync(f.file, outside)

  await press(/^Save YAML$/)
  await vi.waitFor(() => expect(page()).toContain('was changed outside Quirky, so nothing'))
  await press(/^Show changes$/)
  await vi.waitFor(() => expect(page()).toContain('+name: From the file'))
  const newer = `${outside}# still editing\n`
  writeFileSync(f.file, newer)
  await press(/^Replace the file with r1$/)
  await vi.waitFor(() => expect(page()).toContain('Review the file'))
  expect(readFileSync(f.file, 'utf8')).toBe(newer)

  await press(/^Show changes$/)
  await vi.waitFor(() => expect(page()).toContain('+# still editing'))
  await press(/^Use the file$/)
  await vi.waitFor(() => expect(shown(/^From the file \(r2\)$/)).toBeTruthy())
  expect((await f.read('feature')).rawYaml).toBe(newer)
  expect(page()).not.toContain('was changed outside Quirky')
  expect(editor().value).toBe(mine)
  expect(page()).toContain('Your unsaved edits started from r1')
})

it('opens on the pipeline a Needs you card was about, archived or not', async () => {
  const f = await open()
  await f.act('definition.create', { id: 'triage', name: 'Triage', starter: 'blank' })
  await f.act('definition.archive', { id: 'triage', expectedRevision: 1 })

  await f.navigate({ slotId: 'record', projectKey, resourceId: 'triage' })
  await vi.waitFor(() =>
    expect(shown(/^Triage \(r2\) \[archived\]$/)?.getAttribute('aria-current')).toBe('true')
  )

  // a declined creation left no record to open
  await f.navigate({ slotId: 'record', projectKey, resourceId: 'never-saved' })
  await vi.waitFor(() => expect(document.querySelector('button[aria-current="true"]')).toBeTruthy())
})

it('approves exact copies for one stage at once, on the computer that has the project', async () => {
  const copy = { id: 'copy-1', revision: 'git:1', digest: 'd'.repeat(64) }
  const asked: unknown[] = []
  const f = await open(async (request) => {
    asked.push(request)
    return {
      available: true,
      result: {
        ok: true,
        value: {
          items: [
            {
              ...copy,
              label: 'limits.ts',
              origin: { kind: 'project-path', workspace: 'app', lines: null, uncommitted: true },
              characters: 24_000,
              capturedAt: 1
            }
          ],
          total: 1,
          nextCursor: null
        }
      }
    }
  })
  await f.act('definition.setHandoff', {
    id: 'feature',
    stageId: 'discovery',
    side: 'stage',
    policy: 'clean',
    expectedRevision: 1
  })
  expect(asked).toEqual([])
  await press(/^Refresh$/)
  const block = () =>
    document.querySelector<HTMLElement>(
      '[aria-label="Discovery: Exact copies to give each new agent session"]'
    )
  const box = (text: string) =>
    [...(block()?.querySelectorAll('label') ?? [])]
      .find((label) => label.textContent === text)
      ?.querySelector('input')
  await vi.waitFor(() => expect(box('limits.ts')?.checked).toBe(false))
  expect(asked[0]).toMatchObject({ name: 'inputs.list', projectKey, input: {} })
  expect(shown(/^Save exact copies$/)!.disabled).toBe(true)

  box('limits.ts')!.checked = true
  box('limits.ts')!.dispatchEvent(new Event('change'))
  expect(block()!.textContent).toContain('24,000 characters')
  await press(/^Save exact copies$/)
  await vi.waitFor(() => expect(shown(/^Feature \(r3\)$/)).toBeTruthy())
  await vi.waitFor(() => expect(document.activeElement).toBe(block()))
  expect(box('limits.ts')!.checked).toBe(true)
  const saved = parsePipelineYaml('feature', (await f.read('feature')).rawYaml).definition
  expect(saved?.stages.find(({ id }) => id === 'discovery')?.handoff).toEqual({
    policy: 'clean',
    resources: [{ provider: 'quirky.project-resources', ...copy, required: true }]
  })

  const before = asked.length
  expect(await f.fromPhone('panel.read', { view: 'exact-copies' })).toEqual({
    status: 'other-computer'
  })
  await expect(
    f.fromPhone('panel.action', { action: 'definition.setHandoffCopies', payload: {} })
  ).rejects.toThrow('scope_denied')
  expect(asked).toHaveLength(before)
})

it('saves what new agents inherit for one stage, and changes nothing else in the file', async () => {
  const f = await open()
  const original = (await f.read('feature')).rawYaml
  const commented = original.replace('stages:', '# the team agreed on these stages\nstages:')
  await f.act('definition.saveYaml', { id: 'feature', rawYaml: commented, expectedRevision: 1 })
  await press(/^Refresh$/)
  await press(/^Feature \(r2\)$/)
  const choice = () => {
    const group = document.querySelector('[aria-label="What new agent sessions inherit"]')
    return [...(group?.querySelectorAll('label') ?? [])]
      .find((label) => label.textContent?.startsWith('Discovery'))
      ?.querySelector('select')
  }
  const choose = (policy: string) => {
    choice()!.value = policy
    choice()!.dispatchEvent(new Event('change'))
  }
  await vi.waitFor(() => expect(choice()?.value).toBe(''))

  choose('evidence-only')
  await vi.waitFor(() => expect(shown(/^Feature \(r3\)$/)).toBeTruthy())
  const chosen = (await f.read('feature')).rawYaml
  expect(chosen).toContain('# the team agreed on these stages')
  expect(chosen).toMatch(/handoff:\n\s+policy: evidence-only/)
  await vi.waitFor(() => expect(choice()?.value).toBe('evidence-only'))

  choose('')
  await vi.waitFor(() => expect(shown(/^Feature \(r4\)$/)).toBeTruthy())
  expect((await f.read('feature')).rawYaml).toBe(commented)
})
function byLabel<T extends HTMLElement = HTMLElement>(label: string): T | null {
  return document.querySelector<T>(`[aria-label="${label.replaceAll('"', '')}"]`)
}

function setText(input: HTMLElement, value: string) {
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
    throw new Error('Expected a text input')
  }
  input.focus()
  input.value = value
  input.dispatchEvent(new Event('input'))
  input.dispatchEvent(new Event('change'))
}

function choose(select: HTMLElement, value: string) {
  if (!(select instanceof HTMLSelectElement)) {
    throw new Error('Expected a dropdown')
  }
  select.value = value
  select.dispatchEvent(new Event('change'))
}

function inspectorTab(label: string) {
  const tabs = document.querySelector('.pi-tabs')
  return [...(tabs?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label)
}

async function openInspector(tab = 'Instructions') {
  const title = document.querySelector<HTMLButtonElement>(
    '[data-stage-id="discovery"] .pipeline-stage-title'
  )
  expect(title, 'discovery stage node').toBeTruthy()
  title!.click()
  await vi.waitFor(() => expect(inspectorTab(tab)).toBeTruthy())
  if (inspectorTab(tab)?.getAttribute('aria-selected') !== 'true') {
    inspectorTab(tab)!.click()
  }
  await vi.waitFor(() => expect(inspectorTab(tab)?.getAttribute('aria-selected')).toBe('true'))
}

it('saves visual edits, keeps the file comment, and keeps exact copies with a new handoff policy', async () => {
  const f = await open()
  await f.act('definition.setHandoff', {
    id: 'feature',
    stageId: 'discovery',
    side: 'stage',
    policy: 'clean',
    expectedRevision: 1
  })
  const copy = {
    provider: 'quirky.project-resources',
    id: 'copy-1',
    revision: 'git:1',
    digest: 'd'.repeat(64),
    required: true
  }
  await f.act('definition.setHandoffCopies', {
    id: 'feature',
    stageId: 'discovery',
    side: 'stage',
    expectedRevision: 2,
    resources: [copy]
  })
  const commented = (await f.read('feature')).rawYaml.replace('stages:', '# team note\nstages:')
  await f.act('definition.saveYaml', { id: 'feature', rawYaml: commented, expectedRevision: 3 })
  await press(/^Refresh$/)
  await vi.waitFor(() => expect(shown(/^Feature \(r4\)$/)).toBeTruthy())
  await openInspector('Instructions')
  setText(byLabel('Prompt')!, 'Explore requirements and verify the design.')
  await vi.waitFor(() => expect(shown(/^Save$/)).toBeTruthy())
  inspectorTab('Handoff')!.click()
  await vi.waitFor(() => expect(byLabel('Discovery: stage handoff policy')).toBeTruthy())
  choose(byLabel('Discovery: stage handoff policy')!, 'evidence-only')
  await press(/^Save$/)
  await vi.waitFor(() => expect(shown(/^Feature \(r5\)$/)).toBeTruthy())
  const raw = (await f.read('feature')).rawYaml
  expect(raw).toContain('# team note')
  const stage = parsePipelineYaml('feature', raw).definition?.stages.find(
    (s) => s.id === 'discovery'
  )
  expect(stage?.prompt).toBe('Explore requirements and verify the design.')
  expect(stage?.handoff).toEqual({ policy: 'evidence-only', resources: [copy] })
})

it('adds, moves, duplicates and deletes stages on the canvas, and blocks an invalid save', async () => {
  const f = await open()
  await openInspector('Instructions')
  byLabel('Add stage')!.click()
  await vi.waitFor(() => expect(document.querySelector('[data-stage-id="stage-7"]')).toBeTruthy())
  setText(byLabel('Prompt')!, 'Write release notes.')
  byLabel('Move stage earlier')!.click()
  await vi.waitFor(() => expect(byLabel('Stage name')).toBeTruthy())
  const panel = [...document.querySelectorAll('.pipeline-stage-panel')]
  expect(panel.slice(0, 2).map((node) => node.getAttribute('data-stage-id'))).toEqual([
    'stage-7',
    'discovery'
  ])
  byLabel('Duplicate stage')!.click()
  await vi.waitFor(() => expect(page()).toContain('copy'))
  byLabel('Delete stage')!.click()
  await vi.waitFor(() => expect(document.querySelector('.stage-inspector')).toBeFalsy())
  // An empty prompt with no skill is invalid: Save stays disabled and says why.
  await openInspector('Instructions')
  setText(byLabel('Prompt')!, '')
  await vi.waitFor(() => expect(page()).toContain('Stage must specify a skill or prompt.'))
  expect(shown(/^Save$/)?.disabled ?? true).toBe(true)
  setText(byLabel('Prompt')!, 'Explore requirements and design.')
  await press(/^Save$/)
  await vi.waitFor(() => expect(shown(/^Feature \(r2\)$/)).toBeTruthy())
  const stages =
    parsePipelineYaml('feature', (await f.read('feature')).rawYaml).definition?.stages ?? []
  expect(stages.map((s) => s.id)).not.toContain('stage-7-copy')
  expect(stages[0]).toMatchObject({ id: 'stage-7', prompt: 'Write release notes.' })
  expect(stages.find((s) => s.id === 'discovery')?.prompt).toBe('Explore requirements and design.')
})

it('warns when a refetch moves the pipeline under unsaved visual edits, and never saves over it unasked', async () => {
  const f = await open()
  await openInspector('Instructions')
  setText(byLabel('Prompt')!, 'My visual edit.')
  await vi.waitFor(() => expect(shown(/^Save$/)).toBeTruthy())
  const original = (await f.read('feature')).rawYaml
  await f.act('definition.saveYaml', {
    id: 'feature',
    rawYaml: original.replace('name: Feature', 'name: Theirs'),
    expectedRevision: 1
  })
  await press(/^Refresh$/)
  await vi.waitFor(() => expect(page()).toContain('Your unsaved visual edits started from r1'))
  expect(page()).toContain('now at r2')
  expect(shown(/^Save$/)!.disabled).toBe(true)
  expect((await f.read('feature')).name).toBe('Theirs')
  shown(/^Keep my edits$/)!.click()
  await vi.waitFor(() => expect(shown(/^Save$/)!.disabled).toBe(false))
  await press(/^Save$/)
  await vi.waitFor(() => expect(shown(/^Feature \(r3\)$/)).toBeTruthy())
  const saved = parsePipelineYaml('feature', (await f.read('feature')).rawYaml).definition
  expect(saved?.stages.find((s) => s.id === 'discovery')?.prompt).toBe('My visual edit.')
})

it('edits cast fallbacks, rounds, inputs, outputs and limits, then saves them all', async () => {
  const f = await open()
  await openInspector('Instructions')
  byLabel('Customize cast')!.click()
  await vi.waitFor(() => expect(byLabel('Cast 1 agent')).toBeTruthy())
  setText(byLabel('Cast 1 agent')!, 'codex')
  setText(byLabel('Cast 1 effort')!, 'high')
  const addFallback = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Add fallback')
  )
  addFallback!.click()
  await vi.waitFor(() => expect(byLabel('Cast 2 agent')).toBeTruthy())
  setText(byLabel('Cast 2 agent')!, 'gemini')
  inspectorTab('Rounds')!.click()
  await vi.waitFor(() => expect(byLabel('Run in rounds')).toBeTruthy())
  const roundsBox = byLabel<HTMLInputElement>('Run in rounds')!
  roundsBox.checked = true
  roundsBox.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(byLabel('Max rounds')).toBeTruthy())
  setText(byLabel('Max rounds')!, '4')
  inspectorTab('Inputs & outputs')!.click()
  await vi.waitFor(() => expect(page()).toContain('Declared outputs'))
  const addOutput = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Add output')
  )
  addOutput!.click()
  await vi.waitFor(() => expect(byLabel('Output 2 key')).toBeTruthy())
  setText(byLabel('Output 2 key')!, 'notes')
  setText(byLabel('Output 2 path')!, 'notes.md')
  inspectorTab('Limits')!.click()
  await vi.waitFor(() => expect(byLabel('Soft limit (minutes)')).toBeTruthy())
  setText(byLabel('Soft limit (minutes)')!, '45')
  await press(/^Save$/)
  await vi.waitFor(() => expect(shown(/^Feature \(r2\)$/)).toBeTruthy())
  const stage = parsePipelineYaml(
    'feature',
    (await f.read('feature')).rawYaml
  ).definition?.stages.find((s) => s.id === 'discovery')
  expect(stage?.rounds?.max).toBe(4)
  expect(stage?.outputs).toContainEqual({ key: 'notes', path: 'notes.md' })
  expect(stage?.limits.softMinutes).toBe(45)
  expect(stage?.cast?.primary).toMatchObject({ kind: 'agent', agent: 'codex', effort: 'high' })
  expect(stage?.cast?.fallbacks).toEqual([{ kind: 'agent', agent: 'gemini' }])
})

it('creates a pipeline from the New dialog starter, and refuses a bad id without closing', async () => {
  const f = await open()
  await press(/^New pipeline$/)
  await vi.waitFor(() => expect(byLabel('File ID')).toBeTruthy())
  document.querySelector<HTMLButtonElement>('[data-starter="blank"]')!.click()
  const name = () =>
    document.querySelector<HTMLInputElement>('[role="dialog"] [aria-label="Name"]')!
  await vi.waitFor(() => expect(name().value).toBe('Custom'))
  setText(name(), 'Triage Flow')
  await vi.waitFor(() => expect(page()).toContain('triage-flow.yaml'))
  setText(byLabel('File ID')!, 'Not Valid!')
  await press(/^Create pipeline$/)
  await vi.waitFor(() => expect(page()).toContain('ID must start with'))
  expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  setText(byLabel('File ID')!, 'triage-flow')
  await press(/^Create pipeline$/)
  await vi.waitFor(() => expect(shown(/^Triage Flow \(r1\)$/)).toBeTruthy())
  const created = await f.read('triage-flow')
  expect(created.name).toBe('Triage Flow')
  expect(
    parsePipelineYaml('triage-flow', created.rawYaml).definition?.stages.map((s) => s.id)
  ).toEqual(['work'])
})

async function chooseFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  input.dispatchEvent(new Event('change'))
}

it('imports a YAML file into the editor only after choosing it, and cannot save it before validation', async () => {
  const f = await open()
  const original = (await f.read('feature')).rawYaml
  await press(/^YAML$/)
  const imported = original.replace('name: Feature', 'name: Imported')
  const file = new File([imported], 'imported.yaml', { type: 'text/yaml' })
  const input = byLabel<HTMLInputElement>('Import a YAML file')!
  expect(input).toBeTruthy()
  await chooseFile(input, file)
  await vi.waitFor(() => expect(editor().value).toContain('name: Imported'))
  expect(shown(/^Save YAML$/)!.disabled).toBe(true)
  await press(/^Validate YAML$/)
  await vi.waitFor(() => expect(shown(/^Save YAML$/)!.disabled).toBe(false))
  await press(/^Save YAML$/)
  await vi.waitFor(() => expect(shown(/^Imported \(r2\)$/)).toBeTruthy())
  expect((await f.read('feature')).rawYaml).toBe(imported)
})

it('creates a pipeline from an imported YAML file only after it validates', async () => {
  const f = await open()
  const original = (await f.read('feature')).rawYaml
  const imported = original
    .replace('id: feature', 'id: imported-flow')
    .replace('name: Feature', 'name: Imported Flow')
    .replace('defaultFor:\n  - task', 'defaultFor: []')
  await press(/^New pipeline$/)
  await vi.waitFor(() => expect(byLabel('File ID')).toBeTruthy())
  const input = document.querySelector<HTMLInputElement>(
    '[role="dialog"] [aria-label="Import a YAML file"]'
  )!
  await chooseFile(input, new File([imported], 'imported.yaml', { type: 'text/yaml' }))
  await vi.waitFor(() => expect(page()).toContain('YAML valid. Creating uses this file.'))
  await vi.waitFor(() => expect(byLabel<HTMLInputElement>('File ID')!.value).toBe('imported-flow'))
  await press(/^Create pipeline$/)
  await vi.waitFor(() => expect(shown(/^Imported Flow \(r1\)$/)).toBeTruthy())
  expect((await f.read('imported-flow')).name).toBe('Imported Flow')
})

it('saves tier overrides for this project and shows them again after leaving Settings', async () => {
  const f = await open()
  const settingsTab = document.querySelector<HTMLButtonElement>('[data-tab="settings"]')!
  settingsTab.click()
  await vi.waitFor(() => expect(page()).toContain('Cheap tier'))
  const addCheap = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('Add cheap candidate')
  )
  addCheap!.click()
  await vi.waitFor(() => expect(byLabel('cheap candidate 1 agent')).toBeTruthy())
  setText(byLabel('cheap candidate 1 agent')!, 'claude')
  setText(byLabel('cheap candidate 1 model')!, 'haiku')
  await press(/^Save tier overrides$/)
  const overview = await f.fromPhone('panel.read', { view: 'overview' })
  expect(overview).toMatchObject({
    tierOverrides: { cheap: [{ agent: 'claude', model: 'haiku' }] }
  })
  const libraryTab = document.querySelector<HTMLButtonElement>('[data-tab="library"]')!
  libraryTab.click()
  await vi.waitFor(() => expect(page()).toContain('Feature'))
  settingsTab.click()
  await vi.waitFor(() =>
    expect(byLabel<HTMLInputElement>('cheap candidate 1 agent')!.value).toBe('claude')
  )
})

it('previews visual edits into YAML without saving, then saves them from the form', async () => {
  const f = await open()
  const original = (await f.read('feature')).rawYaml
  const commented = original.replace('stages:', '# keep this comment\nstages:')
  await f.act('definition.saveYaml', { id: 'feature', rawYaml: commented, expectedRevision: 1 })
  await press(/^Refresh$/)
  await vi.waitFor(() => expect(shown(/^Feature \(r2\)$/)).toBeTruthy())
  await openInspector('Instructions')
  setText(byLabel('Prompt')!, 'A prompt only seen in YAML first.')
  await vi.waitFor(() => expect(shown(/^Save$/)).toBeTruthy())
  await press(/^YAML$/)
  await vi.waitFor(() => expect(editor().value).toContain('A prompt only seen in YAML first.'))
  expect(editor().value).toContain('# keep this comment')
  expect((await f.read('feature')).revision).toBe(2)
  await press(/^Visual$/)
  await vi.waitFor(() => expect(page()).toContain('Discovery'))
  await press(/^Save$/)
  await vi.waitFor(() => expect(shown(/^Feature \(r3\)$/)).toBeTruthy())
  const raw = (await f.read('feature')).rawYaml
  expect(raw).toContain('# keep this comment')
  expect(
    parsePipelineYaml('feature', raw).definition?.stages.find((s) => s.id === 'discovery')?.prompt
  ).toBe('A prompt only seen in YAML first.')
})
