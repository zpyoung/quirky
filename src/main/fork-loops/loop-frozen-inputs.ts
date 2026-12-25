import { frozenInputFound, frozenInputLabel } from '../../packages/plugin-sdk/handoff'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import type { PluginService } from '../plugins/plugin-service'
import { sha256Of } from './loop-artifact-store'
import type { LoopHandoffSources } from './loop-driver-types'

const PROVIDER = 'quirky.project-resources'
const READER = { kind: 'desktop', subject: 'loops' } as const

/** A new session waits for this. */
const TIMEOUT_MS = 5_000

type CopyPlugins = { providers: Pick<PluginService['providers'], 'read'> }

/**
 * Asks Project Resources for the exact copies a loop names. Every failure to ask reads as null, which
 * the handoff takes as unknown, never as withdrawn.
 */
export function createLoopFrozenInputs(
  plugins: () => CopyPlugins | null,
  nameOf: (loopId: string) => string | undefined
): NonNullable<LoopHandoffSources['readResource']> {
  return async (ref, { loopId, worktreeId }) => {
    const service = ref.provider === PROVIDER ? plugins() : null
    if (!service) {
      return null
    }
    const { id, revision, digest } = ref
    const use = { kind: 'loop', placeId: loopId, name: frozenInputLabel(nameOf(loopId)) ?? '' }
    const answer = await withTimeout(
      service.providers.read(
        {
          pluginKey: PROVIDER,
          workspace: worktreeId,
          name: 'inputs.open',
          version: 1,
          input: { id, revision, digest, use }
        },
        READER
      ),
      TIMEOUT_MS,
      null
    )
    return answer?.available ? frozenInputFound(ref, answer.result, sha256Of) : null
  }
}
