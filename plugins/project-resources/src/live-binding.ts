import type { ResourceAddress, ResourceLocator } from '@quirky/plugin-sdk/live-resources'
import type { ResourceSource } from './resource-entry'

export const PIPELINES = 'quirky.pipelines'
/** The plugins whose saved views are reviewed resource views. Others use the word for their own. */
const VIEW_OWNERS = ['lab.run-history']
/** The types this plugin asks to read in its manifest. */
const READABLE_TYPES = ['run-delivery', 'run-status', 'run-verification']
/** What this version of the plugin can show. */
export const LIVE_SCHEMAS: readonly number[] = [1]

/** What keeps a saved resource current. It is worked out from the reference and never stored. */
export type LiveBinding =
  | { kind: 'run'; resource: ResourceLocator | ResourceAddress }
  | { kind: 'view' }
  /** Live, but nothing this plugin can read or show. */
  | { kind: 'unsupported' }

export const isReadable = ({ provider, type }: Pick<ResourceLocator, 'provider' | 'type'>) =>
  provider === PIPELINES && READABLE_TYPES.includes(type)

/** Null for a source that stays as it was saved. */
export function liveBindingOf(source: ResourceSource): LiveBinding | null {
  if (source.kind === 'live') {
    const { address } = source
    return isReadable(address) && address.type === 'run-delivery'
      ? { kind: 'run', resource: address }
      : { kind: 'unsupported' }
  }
  if (source.kind !== 'record') {
    return null
  }
  const { pluginKey, recordType, recordId } = source
  if (pluginKey === PIPELINES && recordType === 'run') {
    return {
      kind: 'run',
      resource: { provider: PIPELINES, type: 'run-delivery', key: recordId }
    }
  }
  return recordType === 'view' && VIEW_OWNERS.includes(pluginKey) ? { kind: 'view' } : null
}
