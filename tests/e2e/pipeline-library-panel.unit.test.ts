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

async function open(
  send: Send = async () => ({ available: false, reason: 'not_enabled' })
) {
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
