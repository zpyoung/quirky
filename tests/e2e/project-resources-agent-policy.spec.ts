import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { withPresetApp } from './helpers/preset-workspaces'
import {
  capturePanel,
  openResources,
  project,
  resources,
  runResources,
  showScope,
  tracker,
  withRepository
} from './helpers/project-resources-profile'
import { expect, test } from './helpers/quirky-app'

const present = [resources, tracker].every((key) =>
  existsSync(resolve('plugins', key.slice('quirky.'.length), 'quirky-plugin.json'))
)
test.skip(!present, 'Requires both first-party plugin packages')

const savedSchema = z.object({
  ok: z.literal(true),
  value: z.looseObject({ entry: z.looseObject({ id: z.string() }) })
})

let operations = 0
const operation = () => `agent-policy-${Date.now()}-${++operations}`

test('reviews an agent suggestion in the panel and explains a human-only exclusion', async () => {
  test.setTimeout(300_000)
  await withRepository(async (base, repository) => {
    await withPresetApp(test.info(), { base, repository }, {}, async ({ page }) => {
      const saved = savedSchema.parse(
        await runResources(page, 'resources.save', {
          projectKey: project,
          operationId: operation(),
          target: { kind: 'snippet', text: 'Ship on Tuesday after the review.' },
          label: 'Release note'
        })
      ).value.entry
      const listed = z
        .object({
          ok: z.literal(true),
          value: z.object({
            items: z.array(
              z.looseObject({
                id: z.string(),
                revision: z.number(),
                binding: z.looseObject({ revision: z.number() })
              })
            )
          })
        })
        .parse(await runResources(page, 'resources.list', { projectKey: project, only: saved.id }))
      let entry = listed.value.items[0]
      // An agent may only propose what agents may see: share explicitly, then re-read
      // the revision the proposal will bind.
      const shared = z
        .object({
          ok: z.literal(true),
          value: z.looseObject({
            entry: z.looseObject({ id: z.string(), visibility: z.literal('agents') })
          })
        })
        .parse(
          await runResources(page, 'resources.share', {
            projectKey: project,
            operationId: operation(),
            id: entry.id,
            expectedRevision: entry.revision,
            visibility: 'agents'
          })
        ).value.entry
      expect(shared.id).toBe(entry.id)
      entry = z
        .object({
          ok: z.literal(true),
          value: z.object({
            items: z.array(
              z.looseObject({
                id: z.string(),
                revision: z.number(),
                binding: z.looseObject({ revision: z.number() })
              })
            )
          })
        })
        .parse(await runResources(page, 'resources.list', { projectKey: project, only: entry.id }))
        .value.items[0]
      const ack = z
        .object({
          ok: z.literal(true),
          value: z.looseObject({ suggestionId: z.string(), outcome: z.string() })
        })
        .parse(
          await runResources(page, 'suggestions.tools', {
            method: 'call',
            projectKey: project,
            name: 'propose_resource',
            input: {
              operationId: operation(),
              payload: {
                sources: [
                  {
                    resourceId: entry.id,
                    revision: entry.revision,
                    bindingRevision: entry.binding.revision
                  }
                ],
                purpose: 'Release note for Tuesday',
                suggestedCollectionId: null,
                rationale: 'This decides the ship day.',
                retain: 'reference'
              }
            }
          })
        ).value
      expect(ack.suggestionId).toBeTruthy()

      const frame = await openResources(page)
      await showScope(frame, project)
      const access = frame.locator('#agent-access')
      await expect(access).toContainText('Release note for Tuesday', { timeout: 30_000 })
      await expect(access).toContainText('Release note')
      await capturePanel(page, frame, 'agent-suggestion-review')
      await access.locator('button[data-control="accept-suggestion"]').click()
      await expect(access).toContainText('Decided', { timeout: 30_000 })
      await capturePanel(page, frame, 'agent-suggestion-accepted')
      await expect(access).toContainText('accepted')

      const item = access.locator('.agent-manifest-item', { hasText: 'Release note' })
      await runResources(page, 'policies.setOverride', {
        projectKey: project,
        operationId: operation(),
        scopeKind: 'resource',
        scopeId: entry.id,
        policy: 'human-only'
      })
      await frame.getByRole('button', { name: 'Refresh' }).click()
      await expect(item).toContainText('human-only', { timeout: 30_000 })
      await expect(item).toContainText('excluded')

      const refused = z.object({ ok: z.literal(false), code: z.string() }).parse(
        await runResources(page, 'policies.setOverride', {
          projectKey: project,
          operationId: operation(),
          scopeKind: 'branch',
          scopeId: 'definitely-not-a-verified-branch',
          policy: 'required'
        })
      )
      expect(refused.code).toBe('invalid_argument')

      // A private (people-only) source stays excluded even under a permissive override:
      // no policy widens what visibility denies.
      const privateSaved = savedSchema.parse(
        await runResources(page, 'resources.save', {
          projectKey: project,
          operationId: operation(),
          target: { kind: 'snippet', text: 'Private diary note' },
          label: 'Private note'
        })
      ).value.entry
      await runResources(page, 'policies.setOverride', {
        projectKey: project,
        operationId: operation(),
        scopeKind: 'resource',
        scopeId: privateSaved.id,
        policy: 'reference'
      })
      await frame.getByRole('button', { name: 'Refresh' }).click()
      const privateItem = access.locator('.agent-manifest-item', { hasText: 'Private note' })
      await expect(privateItem).toContainText('human-only', { timeout: 30_000 })
      await expect(privateItem).toContainText('excluded')

      await runResources(page, 'policies.setOverride', {
        projectKey: project,
        operationId: operation(),
        scopeKind: 'resource',
        scopeId: entry.id,
        policy: 'reference'
      })
      await frame.getByRole('button', { name: 'Refresh' }).click()
      await expect(item).toContainText('reference-only', { timeout: 30_000 })
      await capturePanel(page, frame, 'agent-manifest-panel')
    })
  })
})
