import type { ResourceEntry } from '../resource-entry'
import type { PresetDefinition, PresetStep } from '../workspace-preset'
import { storesOf } from '../project-stores'
import type { PresetSlot } from '../store/preset-slot-store'
import { openResourcesDb } from '../store/resources-db'
import { APP, entryOf, nextOperation, type prepareResourceCommands } from './command-caller'

export const stepId = (n: number) => `step_00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
type More = { required?: boolean }
type Step<Kind> = Extract<PresetStep, { kind: Kind }>

export const resource = (
  n: number,
  { id, binding }: Pick<ResourceEntry, 'id' | 'binding'>,
  { required = false }: More = {}
): Step<'resource'> => ({
  kind: 'resource',
  id: stepId(n),
  required,
  resourceId: id,
  bindingRevision: binding.revision
})
export const terminal = (n: number, { required = false }: More = {}): Step<'terminal'> => ({
  kind: 'terminal',
  id: stepId(n),
  required,
  profile: 'default',
  title: 'Server'
})
export const agent = (n: number, more: Partial<Step<'agent'>> = {}): Step<'agent'> => ({
  kind: 'agent',
  id: stepId(n),
  required: false,
  agent: 'claude',
  target: 'task',
  ...more
})
export const presetOf = (...steps: PresetStep[]): PresetDefinition => ({ version: 1, steps })

type Commands = Pick<ReturnType<typeof prepareResourceCommands>, 'host' | 'call'>

/** The stores as a command has them, and the resources that a preset can name. */
export function preparePresets({ host, call }: Commands) {
  function inStores<T>(work: (stores: ReturnType<typeof storesOf>) => T, projectKey = APP): T {
    const db = openResourcesDb(host.directory)
    try {
      return work(storesOf(db, projectKey))
    } finally {
      db.close()
    }
  }
  return {
    inStores,
    async saveTarget(target: object, projectKey = APP): Promise<ResourceEntry> {
      const input = { projectKey, operationId: nextOperation(), target }
      return entryOf(await call('resources.save', input)).entry
    },
    savePreset: (...steps: PresetStep[]): string =>
      inStores(({ presets }) =>
        presets.create({ name: 'Release review', definition: presetOf(...steps) })
      ),
    /** Asks for the first time, as a run does right before it calls the host. */
    fill(place: { presetId: string; workspaceKey: string }, step: PresetStep): PresetSlot {
      const bindingRevision = step.kind === 'resource' ? step.bindingRevision : null
      const slot = inStores(({ presetSlots }) =>
        presetSlots.claim(place, step.id, null, { bindingRevision, repeat: false })
      )
      if (!slot) {
        throw new Error('The slot was taken.')
      }
      return slot
    }
  }
}
