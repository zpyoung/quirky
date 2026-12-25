import type { Context } from '@quirky/plugin-sdk'
import { frozenInputFound, frozenInputLabel } from '@quirky/plugin-sdk/handoff'
import { z } from 'zod'
import { stageHandoffResourcesSchema } from './domain/pipeline-schema'
import type { StageHandoffSources } from './engine/stage-handoff'
import type { DefinitionLibrary } from './library/definition-library'
import { withinScopeSyncDeadline } from './scope-sync-deadline'
import { sha256Hex } from './store/pipelines-db'

const PROVIDER = 'quirky.project-resources'

/** A new agent waits for this, and so does every other run of the project. */
const TIMEOUT_MS = 5_000

const listedCopies = z.object({
  ok: z.literal(true),
  value: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        revision: z.string(),
        digest: z.string(),
        label: z.string(),
        origin: z.object({
          kind: z.string(),
          workspace: z.string().nullable(),
          lines: z.object({ start: z.number(), end: z.number() }).nullable(),
          uncommitted: z.boolean().nullable()
        }),
        characters: z.number(),
        capturedAt: z.number()
      })
    ),
    nextCursor: z.string().nullable()
  })
})
type CopyChoices =
  | { status: 'ready'; copies: CopyChoice[] }
  | { status: 'off' | 'too-old' | 'not-allowed' | 'failed' | 'other-computer' }
type CopyChoice = Omit<z.infer<typeof listedCopies>['value']['items'][number], 'id'> & {
  provider: string
  id: string
}

/** The exact copies that a stage could name, for the person who approves them on this computer. */
export async function readCopyChoices(
  { invocation, requests }: Pick<Context, 'invocation' | 'requests'>,
  projectKey: string
): Promise<CopyChoices> {
  if (invocation?.kind !== 'desktop') {
    return { status: 'other-computer' }
  }
  const deadline = Date.now() + TIMEOUT_MS
  const copies = new Map<string, CopyChoice>()
  try {
    for (let cursor: string | null | undefined; cursor !== null;) {
      const input = cursor === undefined ? {} : { cursor }
      const answer = await withinScopeSyncDeadline(deadline, () =>
        requests.send({ pluginKey: PROVIDER, name: 'inputs.list', version: 1, projectKey, input })
      )
      if (!answer.available) {
        return { status: answer.reason === 'incompatible' ? 'too-old' : 'off' }
      }
      const { items, nextCursor } = listedCopies.parse(answer.result).value
      for (const copy of items) {
        copies.set(copy.id, { provider: PROVIDER, ...copy })
      }
      cursor = nextCursor
    }
    return { status: 'ready', copies: [...copies.values()] }
  } catch (error) {
    const isDenied = error instanceof Error && error.message.includes('scope_denied')
    return { status: isDenied ? 'not-allowed' : 'failed' }
  }
}

const stageCopies = z.object({
  id: z.string(),
  stageId: z.string(),
  side: z.enum(['stage', 'agent', 'check', 'fix']),
  resources: stageHandoffResourcesSchema,
  expectedRevision: z.number().int().positive()
})

export function saveStageCopies(
  library: DefinitionLibrary,
  projectKey: string,
  payload: unknown,
  actor: string
) {
  const { resources, ...place } = stageCopies.parse(payload)
  return library.saveStageHandoff(projectKey, { ...place, change: { resources }, actor })
}

/** Asks Project Resources for the exact copies a stage names. Without an answer nothing is known. */
export function createFrozenInputs({
  requests
}: {
  requests: Pick<Context['requests'], 'send'>
}): StageHandoffSources {
  return {
    async readResource(ref, { run }) {
      if (ref.provider !== PROVIDER) {
        return null
      }
      const { id, revision, digest } = ref
      const use = {
        kind: 'pipeline-run',
        placeId: run.runId,
        name: frozenInputLabel(run.pipelineName) ?? ''
      }
      const answer = await withinScopeSyncDeadline(Date.now() + TIMEOUT_MS, () =>
        requests.send({
          pluginKey: PROVIDER,
          name: 'inputs.open',
          version: 1,
          projectKey: run.projectKey,
          input: { id, revision, digest, use }
        })
      )
      return answer.available ? frozenInputFound(ref, answer.result, sha256Hex) : null
    }
  }
}
