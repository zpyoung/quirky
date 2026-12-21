import { z } from 'zod'
import {
  LocalModuleActivationActionSchema,
  type LocalModuleActivationPlan,
  type LocalModuleExplanation,
  type LocalModuleRevisionStates
} from './activation-plan'
import {
  LocalModuleBindingIdSchema,
  LocalModuleRevisionSchema,
  type LocalModuleAck,
  type LocalModuleSnapshot
} from './artifacts'

export const LOCAL_MODULES_STOCK_ENTRY_ARGUMENT = '--quirky-local-modules-stock-entry='

export const LOCAL_MODULES_CHANNELS = {
  command: 'localModules:command',
  snapshot: 'localModules:snapshot',
  snapshotChanged: 'localModules:snapshotChanged',
  acknowledge: 'localModules:acknowledge'
} as const

const MAX_PATH_INPUT_LENGTH = 4096
const pathInput = z
  .string()
  .max(MAX_PATH_INPUT_LENGTH)
  .refine((value) => /\S/u.test(value) && !/\p{Cc}/u.test(value), {
    message: 'Expected non-blank text without control characters'
  })

const selectionFields = {
  root: pathInput,
  selection: pathInput,
  replaceId: LocalModuleBindingIdSchema.optional(),
  expectedRevision: LocalModuleRevisionSchema.optional()
}

// Commands request changes; only main can approve their source.
export const LocalModuleCommandSchema = z
  .unknown()
  .refine((value) => {
    if (typeof value !== 'object' || value === null) {
      return false
    }
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
  }, 'Expected a plain local module command')
  .pipe(
    z.discriminatedUnion('action', [
      z.strictObject({ action: z.literal('status') }),
      z.strictObject({ action: z.literal('preview'), ...selectionFields }),
      z.strictObject({ action: z.literal('attach'), ...selectionFields }),
      z.strictObject({
        action: z.literal('detach'),
        id: LocalModuleBindingIdSchema,
        cascade: z.boolean().optional()
      }),
      z.strictObject({ action: z.literal('rollback'), id: LocalModuleBindingIdSchema }),
      z.strictObject({ action: z.literal('resume'), id: LocalModuleBindingIdSchema }),
      z.strictObject({ action: z.literal('reset') }),
      z.strictObject({ action: z.literal('mode'), enabled: z.boolean() }),
      z.strictObject({ action: z.literal('explain'), root: pathInput, path: pathInput }),
      z.strictObject({ action: z.literal('plan'), id: LocalModuleBindingIdSchema }),
      // Requests execution only; main still asks the human for any consent the plan needs.
      z.strictObject({
        action: z.literal('apply'),
        planId: z.string().regex(/^[a-f0-9]{64}$/),
        // One of the plan's own route or the alternatives its deciding groups list.
        route: LocalModuleActivationActionSchema.optional()
      })
    ])
  )
  .refine(
    (command) =>
      command.action !== 'attach' ||
      (command.replaceId === undefined) === (command.expectedRevision === undefined),
    'Attach replacement requires both replaceId and expectedRevision'
  )

export type LocalModuleCommand = z.infer<typeof LocalModuleCommandSchema>

export type LocalModuleDiagnostic = {
  message: string
  moduleId?: string
  importChain?: string[]
}

export type LocalModuleTiming = {
  compileMs?: number
  deliveryMs?: number
  commitMs?: number
}

export type LocalModulePreview = {
  root: string
  selection: string
  moduleIds: string[]
  impactedModuleIds?: string[]
  conflicts?: { moduleId: string; bindingId: string }[]
  diagnostics?: LocalModuleDiagnostic[]
}

export type LocalModuleBindingStatus = {
  id: string
  root: string
  selection: string
  moduleIds: string[]
  impactedModuleIds?: string[]
  state: 'building' | 'active' | 'paused' | 'error'
  activeRevision?: number
  pendingRevision?: number
  diagnostics?: LocalModuleDiagnostic[]
  timing?: LocalModuleTiming
  revisions?: LocalModuleRevisionStates
  /** A staged change that needs more than a compatible refresh, awaiting an explicit apply. */
  plan?: LocalModuleActivationPlan
}

export type LocalModuleWindowStatus = {
  id: number
  entry?: 'index' | 'popout' | 'space'
  activeRevision?: number
  pendingRevision?: number
  timing?: LocalModuleTiming
  error?: string
}

export type LocalModuleStatus = {
  enabled: boolean
  available: boolean
  instance: string
  /** Host identity for local CLI builds; older hosts omit these. */
  protocol?: number
  version?: string
  isolated?: boolean
  revision: number
  bindings: LocalModuleBindingStatus[]
  windows: LocalModuleWindowStatus[]
  error?: string
}

export type LocalModuleResult = {
  status: LocalModuleStatus
  bindingId?: string
  preview?: LocalModulePreview
  blockers?: string[]
  plan?: LocalModuleActivationPlan
  explanations?: LocalModuleExplanation[]
}

export type LocalModulesApi = {
  command(command: LocalModuleCommand): Promise<LocalModuleResult>
  snapshot(): Promise<LocalModuleSnapshot>
  onSnapshot(listener: (snapshot: LocalModuleSnapshot) => void): () => void
  acknowledge(ack: LocalModuleAck): void
}
