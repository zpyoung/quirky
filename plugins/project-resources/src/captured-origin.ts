import type { CapturesContext } from '@quirky/plugin-sdk'
import type { ResourceContext } from './approved-projects'
import { findRecord } from './captured-source'
import { ReferenceRefusal } from './reference-refusal'
import type { ResourceSource } from './resource-entry'

type Origin = Parameters<CapturesContext['open']>[0]['source']

/** What the owning host opens for a source that was picked in a chat, an artifact or a plugin. */
export function originOf(source: ResourceSource): Origin {
  if (source.kind === 'record') {
    const { pluginKey, recordType: type, recordId } = source
    return { kind: 'record', pluginKey, type, id: recordId }
  }
  if ((source.kind === 'chat' || source.kind === 'artifact') && source.handle !== undefined) {
    return { kind: 'handle', handle: source.handle }
  }
  throw new ReferenceRefusal('invalid_argument')
}

export async function openOrigin(
  context: ResourceContext,
  projectKey: string,
  origin: Origin
): Promise<{ opened: boolean; state: 'available' | 'missing' | 'changed' | 'unsupported' }> {
  if (origin.kind === 'record') {
    const record = await findRecord(context, projectKey, origin)
    if (record instanceof ReferenceRefusal) {
      throw record
    }
  }
  const { result } = await context.captures.open({ projectKey, source: origin })
  switch (result) {
    case 'opened':
      return { opened: true, state: 'available' }
    case 'unavailable':
      return { opened: false, state: 'unsupported' }
    default:
      return { opened: false, state: result }
  }
}
