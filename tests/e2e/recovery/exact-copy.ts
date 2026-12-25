import { z } from 'zod'
import type { PluginRecoveryHost } from './plugin-recovery-host'
import type { WorkTarget } from './plugin-work-routes'

const saved = z.object({
  ok: z.literal(true),
  value: z.object({ entry: z.object({ id: z.string(), revision: z.number() }) })
})
const frozen = z.object({
  ok: z.literal(true),
  value: z.object({
    copy: z.object({ id: z.string(), revision: z.string(), digest: z.string() })
  })
})

/** Saves a snippet that agents may use and an exact copy of it, as the panel does. */
export async function saveExactCopy(
  host: PluginRecoveryHost,
  { projectKey }: WorkTarget,
  text: string
) {
  const call = (command: string, operationId: string, input: object) =>
    host.invoke('project-resources', command, { projectKey, operationId, ...input })
  const target = { kind: 'snippet', text }
  const { id, revision } = saved.parse(await call('resources.save', 'save-limits', { target }))
    .value.entry
  const access = { id, expectedRevision: revision, visibility: 'agents' }
  saved.parse(await call('resources.share', 'share-limits', access))
  const { copy } = frozen.parse(
    await call('inputs.freeze', 'copy-limits', { id, expectedBindingRevision: 1 })
  ).value
  return {
    ref: { provider: 'quirky.project-resources', ...copy },
    remove: () => call('inputs.delete', 'delete-limits', { id: copy.id })
  }
}
