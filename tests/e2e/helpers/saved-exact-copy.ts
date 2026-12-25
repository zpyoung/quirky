import type { Page } from '@stablyai/playwright-test'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { letAgentsUse, saveResource } from './preset-panel'
import { runResources } from './project-resources-profile'
import { expect } from './quirky-app'

const frozenReply = z.object({
  ok: z.literal(true),
  value: z.object({ copy: z.object({ id: z.string() }) })
})

/** Saves a snippet that agents may use, and an exact copy of it. Answers with the copy's ID. */
export async function saveExactCopy(
  page: Page,
  projectKey: string,
  label: string,
  text: string
): Promise<string> {
  const saved = await saveResource(page, projectKey, label, { kind: 'snippet', text })
  await letAgentsUse(page, projectKey, saved)
  const reply = await runResources(page, 'inputs.freeze', {
    projectKey,
    operationId: randomUUID(),
    id: saved.id,
    expectedBindingRevision: saved.bindingRevision
  })
  return frozenReply.parse(reply).value.copy.id
}

export async function deleteExactCopy(page: Page, projectKey: string, id: string) {
  const reply = await runResources(page, 'inputs.delete', {
    projectKey,
    operationId: randomUUID(),
    id
  })
  expect(reply).toMatchObject({ ok: true })
}
