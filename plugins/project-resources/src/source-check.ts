import type { FileReference, FileReferenceInspection } from '@quirky/plugin-sdk'
import type { ResourceContext } from './approved-projects'
import { isFile, referenceTo, sightingIn, type FileSource } from './file-reference-state'
import { checkRecords, type ProviderReport, type RecordSubject } from './record-check'
import { isScopeDenied } from './record-provider'
import type { ResourceEntry, SavedLines } from './resource-entry'
import { fileHealth, healthOf, type Health } from './source-health'
import type { CheckoutChoice } from './scoped-command'
import type { Sighting } from './store/resource-store'

/**
 * How the user can fix a resource that isn't current:
 * - `accept`: keep what is there now as the new revision.
 * - `follow`: go with the original to its new place, although something else has the old one.
 * - `successor`: use the record that replaced this one.
 * - `any_checkout`: use the same path in the project's other checkouts.
 * - `choose`: pick the file or folder again.
 * - `retry`: ask again now.
 */
export type Repair = 'accept' | 'follow' | 'successor' | 'any_checkout' | 'choose' | 'retry'

export type Subject = { entry: ResourceEntry; sighting: string | null }
export type Moved = NonNullable<FileReferenceInspection['moved']>
export type Finding = {
  entry: ResourceEntry
  /** Null when nobody was asked. */
  health: Health | null
  /** What is there now, for the next check to compare with. */
  seen: Sighting
  /** The saved lines as they read now. */
  lines: SavedLines | null
  moved: Moved | null
  repairs: Repair[]
  checkouts: CheckoutChoice[]
}

export const checkoutsOf = ({ workspaces }: FileReferenceInspection) =>
  workspaces?.map(({ workspaceId, name }) => ({ workspaceKey: workspaceId, name })) ?? []

function repairsOfFile(
  { state, reason, moved, item }: FileReferenceInspection,
  saved: FileSource,
  elsewhere: FileReferenceInspection | undefined
): Repair[] {
  switch (state) {
    case 'offline':
      return ['retry']
    case 'missing':
      return elsewhere?.state === 'available' || elsewhere?.state === 'ambiguous'
        ? ['any_checkout', 'choose']
        : ['choose']
    case 'changed':
      switch (reason) {
        case 'lines':
        case 'edited':
        case 'branch':
          return ['accept']
        case 'rewritten':
          return ['accept', 'choose']
        case 'replaced':
          return [
            ...(moved ? ['follow' as const] : []),
            ...(moved && (saved.item ?? item) === item ? ['accept' as const] : []),
            'choose'
          ]
        default:
          return ['choose']
      }
    default:
      return []
  }
}

async function inspect(
  { fileReferences }: ResourceContext,
  projectKey: string,
  references: FileReference[]
): Promise<FileReferenceInspection[] | null> {
  if (references.length === 0) {
    return []
  }
  try {
    return (await fileReferences.inspect({ projectKey, references })).results
  } catch (error) {
    if (isScopeDenied(error)) {
      throw error
    }
    return null
  }
}

/** Where the exact checkout is gone, the same path in another one can still have it. */
async function inspectElsewhere(
  context: ResourceContext,
  projectKey: string,
  lost: { id: string; reference: FileReference }[]
): Promise<Map<string, FileReferenceInspection>> {
  const asked = lost.flatMap(({ id, reference: { known: _known, ...reference } }) =>
    reference.place.kind === 'workspace'
      ? [
          {
            id,
            reference: {
              ...reference,
              place: { kind: 'project' as const, path: reference.place.path }
            }
          }
        ]
      : []
  )
  const results = await inspect(
    context,
    projectKey,
    asked.map(({ reference }) => reference)
  )
  return new Map(results?.map((result, index) => [asked[index]!.id, result]))
}

async function checkFiles(
  context: ResourceContext,
  projectKey: string,
  subjects: Subject[]
): Promise<Finding[]> {
  const files = subjects.flatMap(({ entry, sighting }) => {
    const { source } = entry
    const reference = isFile(source) ? referenceTo(source, sighting) : null
    return isFile(source) && reference ? [{ id: entry.id, entry, source, reference }] : []
  })
  const results = await inspect(
    context,
    projectKey,
    files.map(({ reference }) => reference)
  )
  if (!results) {
    return files.map(({ entry }) => ({
      ...nothingFound(entry, healthOf('unknown', 'no_answer')),
      repairs: ['retry']
    }))
  }
  const elsewhere =
    context.invocation?.kind === 'desktop'
      ? await inspectElsewhere(
          context,
          projectKey,
          files.filter((_file, index) => {
            const result = results[index]
            return result?.state === 'missing' && !result.moved
          })
        )
      : new Map<string, FileReferenceInspection>()
  return files.map(({ id, entry, source }, index) => {
    const result = results[index]!
    return {
      entry,
      health: fileHealth(result, entry.binding.sourceRevision !== null),
      seen: sightingIn(result),
      lines: result.lines ?? null,
      moved: result.moved ?? null,
      repairs: repairsOfFile(result, source, elsewhere.get(id)),
      checkouts: result.state === 'ambiguous' ? checkoutsOf(result) : []
    }
  })
}

const nothingFound = (entry: ResourceEntry, health: Health | null): Finding => ({
  entry,
  health,
  seen: { sighting: null, revision: health?.observedRevision ?? null },
  lines: null,
  moved: null,
  repairs: [],
  checkouts: []
})

function repairsOfRecord({ state }: Health): Repair[] {
  switch (state) {
    case 'superseded':
      return ['successor']
    case 'changed':
      return ['accept']
    case 'unknown':
    case 'inaccessible':
      return ['retry']
    default:
      return []
  }
}

/** Asks the host about files and each plugin about its records. Nothing else can be checked. */
export async function checkSources(
  context: ResourceContext,
  projectKey: string,
  subjects: Subject[],
  waiting: ReadonlySet<string>
): Promise<{ findings: Map<string, Finding>; providers: ProviderReport[] }> {
  const records = subjects.flatMap(({ entry }): RecordSubject[] =>
    entry.source.kind === 'record' ? [{ entry, source: entry.source }] : []
  )
  const [files, { found, providers }] = await Promise.all([
    checkFiles(context, projectKey, subjects),
    checkRecords(context, projectKey, records, waiting)
  ])
  const findings = [
    ...files,
    ...records.map(({ entry }) => {
      const health = found.get(entry.id) ?? null
      return {
        ...nothingFound(entry, health),
        repairs: health ? repairsOfRecord(health) : ['retry' as const]
      }
    })
  ]
  return { findings: new Map(findings.map((finding) => [finding.entry.id, finding])), providers }
}
