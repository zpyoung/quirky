import type { Context } from '@quirky/plugin-sdk'
import { frozenInputFound, frozenInputLabel } from '@quirky/plugin-sdk/handoff'
import type { StageHandoffSources } from './engine/stage-handoff'
import { withinScopeSyncDeadline } from './scope-sync-deadline'
import { sha256Hex } from './store/pipelines-db'

const PROVIDER = 'quirky.project-resources'

/** A new agent waits for this, and so does every other run of the project. */
const TIMEOUT_MS = 5_000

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
