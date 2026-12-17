import { z } from 'zod'

export const LOCAL_MODULE_TRANSITION_CHANNELS = {
  request: 'localModules:transitionRequest',
  response: 'localModules:transitionResponse'
} as const

export const LOCAL_MODULE_TRANSITION_HOLD_MS = 35_000

const transitionId = z.uuid()

export const LocalModuleTransitionRequestSchema = z.strictObject({
  id: transitionId,
  phase: z.enum(['inspect', 'checkpoint', 'release']),
  scope: z.enum(['drafts']).optional()
})
export type LocalModuleTransitionRequest = z.infer<typeof LocalModuleTransitionRequestSchema>

export const LocalModuleTransitionResponseSchema = z.strictObject({
  id: transitionId,
  blockers: z.array(z.string().min(1).max(512)).max(16)
})
export type LocalModuleTransitionResponse = z.infer<typeof LocalModuleTransitionResponseSchema>

export type LocalModuleTransitionApi = {
  onRequest(listener: (request: LocalModuleTransitionRequest) => void): () => void
  respond(response: LocalModuleTransitionResponse): void
}
