import { z } from 'zod'
import { liveBindingOf } from './live-binding'
import { ReferenceRefusal } from './reference-refusal'
import type { ResourceEntry, ResourceSource } from './resource-entry'
import { collectionNameSchema, labelSchema, refuseCredentials } from './user-text'

const MAX_STEPS = 20

const stepFields = {
  /** Names the step's tab, shell or agent in every workspace, so it never stands for another. */
  id: z.string().regex(/^step_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
  required: z.boolean()
}
const stepSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('resource'),
    ...stepFields,
    resourceId: z.string().min(1).max(100),
    /** Where it pointed when the preset was saved. Another one now is shown, and still opens. */
    bindingRevision: z.int().positive()
  }),
  z.strictObject({
    kind: z.literal('terminal'),
    ...stepFields,
    /** An empty shell is all that Quirky has. */
    profile: z.literal('default'),
    title: labelSchema
  }),
  z.strictObject({
    kind: z.literal('agent'),
    ...stepFields,
    agent: z.string().min(1).max(64),
    target: z.enum(['task', 'investigation'])
  })
])
export type PresetStep = z.infer<typeof stepSchema>

const areDistinct = (values: string[]) => new Set(values).size === values.length
const resourceIdsOf = (steps: PresetStep[]) =>
  steps.flatMap((step) => (step.kind === 'resource' ? [step.resourceId] : []))

/** Strict, so a command, a goal or an environment is refused and never dropped in silence. */
export const presetDefinitionSchema = z.strictObject({
  version: z.literal(1),
  steps: z
    .array(stepSchema)
    .min(1)
    .max(MAX_STEPS)
    .refine((steps) => areDistinct(steps.map(({ id }) => id)))
    .refine((steps) => areDistinct(resourceIdsOf(steps)))
})
export type PresetDefinition = z.infer<typeof presetDefinitionSchema>

/** What a person can change about a preset. */
export const presetFields = { name: collectionNameSchema, definition: presetDefinitionSchema }

export type Preset = {
  id: string
  name: string
  definition: PresetDefinition
  revision: number
  createdAt: number
  updatedAt: number
}

/** A path without an item was saved unchecked, so only opening it can tell. */
function opensFromPreset(source: ResourceSource): boolean {
  switch (source.kind) {
    case 'link':
    case 'tracker':
    case 'live':
      return true
    case 'project-path':
    case 'workspace-path':
      return source.item !== 'folder'
    case 'record':
      return liveBindingOf(source)?.kind === 'view'
    default:
      return false
  }
}

const subjectOf = (step: PresetStep): string => {
  switch (step.kind) {
    case 'resource':
      return JSON.stringify([step.kind, step.resourceId])
    case 'terminal':
      return JSON.stringify([step.kind, step.profile])
    case 'agent':
      return JSON.stringify([step.kind, step.agent, step.target])
  }
}

/** Refuses what a preset may never hold, and an earlier step's ID on something else. */
export function requireSavable(
  { name, definition: { steps } }: Pick<Preset, 'name' | 'definition'>,
  before: PresetDefinition | null,
  find: (resourceId: string) => ResourceEntry | null
): void {
  const earlier = new Map(before?.steps.map((step) => [step.id, step]))
  for (const step of steps) {
    const was = earlier.get(step.id)
    if (was && subjectOf(was) !== subjectOf(step)) {
      throw new ReferenceRefusal('invalid_argument')
    }
    if (step.kind !== 'resource') {
      refuseCredentials(step.kind === 'terminal' ? step.title : step.agent)
      continue
    }
    const entry = find(step.resourceId)
    // One that was deleted since stays in the list, where the preview says that it is missing.
    if (!was && !entry) {
      throw new ReferenceRefusal('not_found')
    }
    if (
      entry &&
      ((!was && !opensFromPreset(entry.source)) || step.bindingRevision > entry.binding.revision)
    ) {
      throw new ReferenceRefusal('invalid_argument')
    }
  }
  refuseCredentials(name)
}
