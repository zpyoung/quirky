// Saves presets, and previews and opens them in the project home of Project Resources.
import type { FrameLocator, Locator, Page } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { openResources, press, runResources, settled, showScope } from './project-resources-profile'
import { newStepId, type PresetStep } from './project-resources-store'
import { expect } from './quirky-app'

const savedResource = z.object({
  ok: z.literal(true),
  value: z.object({
    entry: z.object({
      id: z.string(),
      revision: z.number(),
      binding: z.object({ revision: z.number() })
    })
  })
})
const savedPresetReply = z.object({
  ok: z.literal(true),
  value: z.object({ preset: z.object({ id: z.string() }) })
})
const placesReply = z.object({
  ok: z.literal(true),
  value: z.object({ places: z.array(z.object({ place: z.string(), name: z.string() })) })
})

export type SavedResource = { id: string; revision: number; bindingRevision: number }

export const savedFile = (path: string) => ({ kind: 'project-path', path })
export const link = (url: string) => ({ kind: 'url', url })

export async function saveResource(
  page: Page,
  projectKey: string,
  label: string,
  target: Record<string, unknown>
): Promise<SavedResource> {
  const reply = await runResources(page, 'resources.save', {
    projectKey,
    operationId: randomUUID(),
    target,
    label
  })
  const { id, revision, binding } = savedResource.parse(reply).value.entry
  return { id, revision, bindingRevision: binding.revision }
}

export async function letAgentsUse(
  page: Page,
  projectKey: string,
  { id, revision: expectedRevision }: SavedResource
) {
  const change = { projectKey, operationId: randomUUID(), id, expectedRevision }
  expect(
    await runResources(page, 'resources.share', { ...change, visibility: 'agents' })
  ).toMatchObject({ ok: true })
}

export const resourceStep = (
  { id: resourceId, bindingRevision }: SavedResource,
  required = false
): PresetStep => ({ kind: 'resource', id: newStepId(), required, resourceId, bindingRevision })

export const terminalStep = (title: string): PresetStep => ({
  kind: 'terminal',
  id: newStepId(),
  required: false,
  profile: 'default',
  title
})

export const agentStep = (agent: string): PresetStep => ({
  kind: 'agent',
  id: newStepId(),
  required: false,
  agent,
  target: 'task'
})

export async function savePreset(
  page: Page,
  projectKey: string,
  name: string,
  steps: PresetStep[]
): Promise<string> {
  const reply = await runResources(page, 'presets.save', {
    projectKey,
    operationId: randomUUID(),
    name,
    definition: { version: 1, steps }
  })
  return savedPresetReply.parse(reply).value.preset.id
}

const previewReply = z.object({
  ok: z.literal(true),
  value: z.object({ runId: z.string(), revision: z.number(), digest: z.string() })
})
const runReply = z.object({
  ok: z.literal(true),
  value: z.object({ isComplete: z.boolean(), done: z.number(), total: z.number() })
})

/** Opens every entry of a preset without a panel, as pressing Open does. */
export async function openEverything(
  page: Page,
  at: { projectKey: string; presetId: string; place: string }
) {
  const { projectKey } = at
  const reviewed = previewReply.parse(await runResources(page, 'presets.preview', at)).value
  const { runId, revision, digest } = reviewed
  const opened = await runResources(page, 'presets.open', { ...at, runId, revision, digest })
  let run = runReply.parse(opened).value
  await expect
    .poll(
      async () => {
        if (!run.isComplete) {
          const reply = await runResources(page, 'presets.resume', { projectKey, runId })
          run = runReply.parse(reply).value
        }
        return run
      },
      { timeout: 60_000 }
    )
    .toMatchObject({ isComplete: true, done: run.total })
}

/** What the panel calls a workspace of the project. */
export async function placeName(page: Page, projectKey: string, place: string): Promise<string> {
  const { places } = placesReply.parse(
    await runResources(page, 'presets.list', { projectKey })
  ).value
  const found = places.find((one) => one.place === place)
  if (!found) {
    throw new Error('The project has no such workspace')
  }
  return found.name
}

export const presetsIn = (frame: FrameLocator) => frame.locator('#presets')
const outcomes = (frame: FrameLocator) => presetsIn(frame).locator('li[data-outcome]')
export const results = (frame: FrameLocator) =>
  presetsIn(frame).locator('li[data-step][data-state]')
export const openButton = (frame: FrameLocator) =>
  presetsIn(frame).locator('[data-control="preset-open-now"]')

/** Opens the panel in the active workspace, with the home of one project or folder. */
export async function openPresets(page: Page, projectKey: string): Promise<FrameLocator> {
  const frame = await openResources(page)
  await showScope(frame, projectKey)
  // An open panel stays on the home when its project changes.
  if ((await frame.locator('#go-home').textContent()) === 'Project home') {
    await press(frame, 'Project home')
    await settled(frame)
  }
  await expect(
    presetsIn(frame).getByRole('button', { name: 'New preset', exact: true })
  ).toBeVisible({ timeout: 30_000 })
  return frame
}

/** Leaves no hidden panel behind that a locator could find instead of the next one. */
export async function closeResources(page: Page) {
  await page.evaluate(() => {
    const state = window.__store!.getState()
    for (const tab of Object.values(state.unifiedTabsByWorktree).flat()) {
      if (tab.contentType === 'plugin') {
        state.closeUnifiedTab(tab.id)
      }
    }
  })
  await expect(page.locator('iframe[title="Project Resources"]')).toHaveCount(0)
}

/** The name of each row and what is said about it. */
const readRows = (rows: Locator) =>
  rows.evaluateAll((items) =>
    items.map((item) => [
      item.querySelector('strong')?.textContent,
      item.querySelector('[data-status]')?.textContent
    ])
  )

type Rows = [name: string, status: string][]

export const expectPreview = (frame: FrameLocator, rows: Rows) =>
  expect.poll(() => readRows(outcomes(frame)), { timeout: 30_000 }).toEqual(rows)

export const expectResults = (frame: FrameLocator, rows: Rows) =>
  expect.poll(() => readRows(results(frame)), { timeout: 60_000 }).toEqual(rows)

/** Previews what the preset would do in one workspace, and waits for the answer. */
export async function previewPreset(frame: FrameLocator, name: string, place: string) {
  await press(presetsIn(frame), `Open preset ${name}`)
  const where = presetsIn(frame).locator('[data-control="preset-where"]')
  await expect(where).toBeVisible()
  if ((await where.inputValue()) !== place) {
    await where.selectOption(place)
  }
  await expect(where).toHaveValue(place)
  await expect(openButton(frame)).toBeVisible({ timeout: 30_000 })
}

/** Nothing works on the run any more, and this many of its entries are ready. */
export const expectReady = (
  frame: FrameLocator,
  { done, total, workspace }: { done: number; total: number; workspace: string }
) =>
  expect(presetsIn(frame).locator('[data-preset-status]')).toHaveText(
    `${done} of ${total} ready in ${workspace}. The tabs are in ${workspace}.`,
    { timeout: 60_000 }
  )

/** Goes back to the list of presets. */
export async function closePreset(frame: FrameLocator) {
  await presetsIn(frame).locator('[data-control="preset-close"]').dispatchEvent('click')
  await expect(
    presetsIn(frame).getByRole('button', { name: 'New preset', exact: true })
  ).toBeVisible()
}

/** Answers yes to the question that comes before a blank terminal. */
export async function startTerminal(frame: FrameLocator, title: string) {
  await press(presetsIn(frame), `Start terminal: ${title}`)
  await expect(presetsIn(frame).locator('.question')).toContainText('Quirky runs no command.')
  await presetsIn(frame).locator('[data-control="preset-terminal-now"]').dispatchEvent('click')
}
