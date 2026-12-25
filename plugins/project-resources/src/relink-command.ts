import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import { findRecord } from './captured-source'
import { inspectTarget, isFile, sightingIn } from './file-reference-state'
import type { HeldRecord } from './record-provider'
import { ReferenceRefusal } from './reference-refusal'
import { savedRevisionOf, type ResourceEntry, type ResourceSource } from './resource-entry'
import { atPath, fileTargetSchema, recordSource, resolveTarget } from './resource-target'
import {
  confirmedUses,
  expectedRevision,
  id,
  operationId,
  preparedWriteCommand,
  projectKey,
  requireConfirmedUses,
  type Command
} from './scoped-command'
import { checkSources, type Moved, type Subject } from './source-check'
import type { BindingCause } from './store/binding-store'
import type { Sighting } from './store/resource-store'
import { refuseCredentials } from './user-text'

/** What the user was shown, so a source that changed again meanwhile is never taken unseen. */
const observedTarget = z.discriminatedUnion('kind', [
  /** What is at the saved place now. */
  z.strictObject({ kind: z.literal('current'), observed: z.string().max(256).nullable() }),
  /** The new place of the original, although something else has the old one. */
  z.strictObject({ kind: z.literal('moved'), path: z.string().min(1).max(1024) }),
  /** The record that replaced this one. */
  z.strictObject({ kind: z.literal('successor'), id: z.string().min(1).max(256) })
])
type ObservedTarget = z.infer<typeof observedTarget>

const relinkInput = z.strictObject({
  projectKey,
  operationId,
  id,
  expectedRevision,
  target: z.union([fileTargetSchema, observedTarget]),
  ...confirmedUses
})

type Replacement = {
  source: (catalog: ProjectCatalog) => ResourceSource
  seen: Sighting
  cause: BindingCause
}

/** An edit on the way is still to be accepted, so the earlier sighting stays the reference. */
export function followedSighting(
  { binding }: ResourceEntry,
  moved: Moved,
  sighting: string | null
): Sighting {
  const now = sightingIn(moved)
  return {
    sighting: moved.state === 'available' ? now.sighting : sighting,
    revision: binding.sourceRevision ?? now.revision
  }
}

type RecordSource = Extract<ResourceSource, { kind: 'record' }>

async function replacementRecord(
  context: ResourceContext,
  key: string,
  source: RecordSource,
  target: ObservedTarget
): Promise<Replacement | ReferenceRefusal> {
  const { pluginKey, recordType: type } = source
  const now = await findRecord(context, key, { pluginKey, type, id: source.recordId })
  if (now instanceof ReferenceRefusal) {
    return now
  }
  if (target.kind === 'current') {
    return now.revision !== null && now.revision === target.observed
      ? { ...boundRecord(source, source.recordId, now), cause: 'accepted' }
      : new ReferenceRefusal('source_changed')
  }
  if (target.kind !== 'successor' || now.supersededBy?.id !== target.id) {
    return new ReferenceRefusal('source_changed')
  }
  const successor = await findRecord(context, key, { pluginKey, type, id: target.id })
  return successor instanceof ReferenceRefusal
    ? successor
    : { ...boundRecord(source, target.id, successor), cause: 'relinked' }
}

const boundRecord = (
  { pluginKey, recordType }: RecordSource,
  recordId: string,
  { title, revision }: HeldRecord
): Omit<Replacement, 'cause'> => ({
  source: () => {
    refuseCredentials(title)
    return recordSource({ pluginKey, recordType, recordId, recordRevision: revision, name: title })
  },
  seen: { sighting: null, revision }
})

async function replacementFile(
  context: ResourceContext,
  { entry, sighting }: Subject,
  target: ObservedTarget
): Promise<Replacement | ReferenceRefusal> {
  const { scope, source } = entry
  const checked = await checkSources(context, scope.projectKey, [{ entry, sighting }], new Set())
  const finding = checked.findings.get(entry.id)
  const moved = finding?.moved
  if (target.kind === 'moved' && moved?.path === target.path) {
    return {
      source: (catalog) => atPath(entry, { path: moved.path }, catalog),
      seen: followedSighting(entry, moved, sighting),
      cause: 'relinked'
    }
  }
  if (
    target.kind !== 'current' ||
    !finding?.repairs.includes('accept') ||
    finding.health?.observedRevision !== target.observed
  ) {
    return new ReferenceRefusal('source_changed')
  }
  const { seen, lines } = finding
  return {
    // Without lines the file now ends before them, so the whole file is kept.
    source: (catalog) =>
      'lines' in source ? atPath(entry, { lines: lines ?? undefined }, catalog) : source,
    seen,
    cause: 'accepted'
  }
}

const isObserved = (target: z.infer<typeof relinkInput>['target']): target is ObservedTarget =>
  ['current', 'moved', 'successor'].includes(target.kind)

/** Points a resource somewhere else once the user has seen what it affects. */
export const relinkCommand: Command = preparedWriteCommand(
  'relink',
  relinkInput,
  async (context, input, inStore): Promise<Replacement | ReferenceRefusal> => {
    const { projectKey: key, target } = input
    if (!isObserved(target)) {
      const { refusal, ...seen } = await inspectTarget(context, { projectKey: key, target })
      return (
        refusal ?? {
          source: (catalog) => resolveTarget(target, catalog, key),
          seen,
          cause: 'relinked'
        }
      )
    }
    const subject = await inStore(({ resources, bindings }) => {
      const entry = resources.find(input.id)
      return entry && { entry, sighting: bindings.sightingOf(input.id) }
    })
    if (!subject) {
      return new ReferenceRefusal('not_found')
    }
    const { source } = subject.entry
    if (source.kind === 'record') {
      return replacementRecord(context, key, source, target)
    }
    return isFile(source)
      ? replacementFile(context, subject, target)
      : new ReferenceRefusal('invalid_argument')
  },
  (call) => {
    const { resources, bindings, input, catalog, prepared } = call
    const entry = resources.requireRevision(input.id, input.expectedRevision)
    if (!isObserved(input.target) && !isFile(entry.source)) {
      throw new ReferenceRefusal('invalid_argument')
    }
    if (prepared instanceof ReferenceRefusal) {
      throw prepared
    }
    const source = prepared.source(catalog)
    requireConfirmedUses(call, input.id, input)
    bindings.rebind(
      entry,
      source,
      { ...prepared.seen, revision: savedRevisionOf(source) ?? prepared.seen.revision },
      prepared.cause
    )
    return { subjectId: input.id, outcome: 'relinked' }
  },
  ({ resources }, { subjectId }) => ({ entry: resources.require(subjectId) })
)
