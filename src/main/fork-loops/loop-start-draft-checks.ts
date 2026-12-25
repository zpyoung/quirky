import { z } from 'zod'
import type { PluginService } from '../plugins/plugin-service'
import { LOOP_DRAFT_CHECK, type LoopDraft } from '../plugins/plugin-reviewed-starts'
import { projectWorkspaces } from '../plugins/plugin-session-project-scope'
import { sessionWorkspace } from '../plugins/plugin-session-workspaces'
import { LoopStoreError } from './loop-database'
import type { LoopStartDraftDeps } from './loop-start-drafts'

const READER = { kind: 'desktop', subject: 'loops' } as const

const draftCheck = z.strictObject({ ready: z.boolean() })

type DraftPlugins = Pick<PluginService, 'findValidPlugin'> & {
  providers: Pick<PluginService['providers'], 'read'>
  options: Pick<PluginService['options'], 'projectCatalog' | 'projectGrants'>
}

function uncheckable(cause: unknown): never {
  console.warn('[fork-loops] could not check a drafted loop', cause)
  throw new LoopStoreError(
    'loop_runtime_unavailable',
    "Quirky couldn't check what this loop starts from, so nothing was started. Try again."
  )
}

/** Asks again, just before a drafted loop starts, whether its plugin may start it and still would. */
export function loopStartDraftChecks(
  plugins: () => DraftPlugins | null
): Pick<LoopStartDraftDeps, 'isAllowed' | 'isUnchanged'> {
  return {
    async isAllowed({ pluginKey, projectKey, worktreeId }: LoopDraft) {
      const service = plugins()
      const plugin = service?.findValidPlugin(pluginKey)
      if (!service || !plugin) {
        return false
      }
      const { projectCatalog, projectGrants } = service.options
      try {
        const catalog = projectCatalog && (async () => projectCatalog().catch(uncheckable))
        const scope = await projectWorkspaces(plugin, projectKey, catalog, () => {}, projectGrants)
        return sessionWorkspace(pluginKey, worktreeId, scope) !== null
      } catch (error) {
        if (error instanceof LoopStoreError) {
          throw error
        }
        return false
      }
    },
    async isUnchanged({ pluginKey, projectKey, operationId }: LoopDraft) {
      try {
        const answer = await plugins()?.providers.read(
          { pluginKey, projectKey, ...LOOP_DRAFT_CHECK, input: { operationId } },
          READER
        )
        if (!answer?.available) {
          throw new Error(answer?.reason ?? 'no plugin service')
        }
        return draftCheck.parse(answer.result).ready
      } catch (error) {
        return uncheckable(error)
      }
    }
  }
}
