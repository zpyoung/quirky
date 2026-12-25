import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import { sightingIn } from './file-reference-state'
import { noticeOf, tellOwners, type OwnerNotice } from './owner-notices'
import type { ProviderReport } from './record-check'
import type { Stores } from './project-stores'
import { ReferenceRefusal } from './reference-refusal'
import { followedSighting } from './relink-command'
import type { ResourceEntry } from './resource-entry'
import { atPath } from './resource-target'
import {
  checkCommand,
  id,
  pageInput,
  projectKey,
  readCommand,
  type Call,
  type Command,
  type InStore
} from './scoped-command'
import { checkSources, type Finding, type Repair, type Subject } from './source-check'
import { assumedHealth, healthForReader, healthOf, isAnswered, type Health } from './source-health'
import { bindingFor } from './visible-entry'

const MAX_CHECKED = 50

const checkInput = z.strictObject({
  projectKey,
  ids: z.array(id).min(1).max(MAX_CHECKED),
  /** The user asked for these ones again, so a provider that just failed is asked too. */
  retry: z.boolean().default(false)
})
const refreshInput = z.strictObject({
  projectKey,
  limit: z.int().min(1).max(MAX_CHECKED).default(MAX_CHECKED),
  cursor: pageInput.cursor
})
const bindingsInput = z.strictObject({ projectKey, id })

type Checked = {
  subjects: Subject[]
  findings: Map<string, Finding>
  providers: ProviderReport[]
}
type Page = { subjects: Subject[]; waiting: Set<string> }

const subjectOf = ({ bindings }: Stores, entry: ResourceEntry): Subject => ({
  entry,
  sighting: bindings.sightingOf(entry.id)
})

async function check(context: ResourceContext, key: string, page: Page): Promise<Checked> {
  const { subjects, waiting } = page
  return { subjects, ...(await checkSources(context, key, subjects, waiting)) }
}

type Outcome = {
  entry: ResourceEntry
  health: Health
  /** False when nobody could tell how the source is now. */
  checked: boolean
  repairs: Repair[]
  /** The path it was followed from. */
  movedFrom: string | null
}

/** Goes with an item the host recognized in the same checkout, unless that place is saved already. */
function follow(
  { resources, bindings }: Stores,
  catalog: ProjectCatalog,
  { entry, moved }: Finding,
  at: number
): Outcome | null {
  const { source } = entry
  if (!moved || !('path' in source)) {
    return null
  }
  const seen = followedSighting(entry, moved, bindings.sightingOf(entry.id))
  try {
    bindings.rebind(entry, atPath(entry, { path: moved.path }, catalog), seen, 'followed')
  } catch (error) {
    if (error instanceof ReferenceRefusal) {
      return null
    }
    throw error
  }
  const observedRevision = sightingIn(moved).revision
  const found = { coverage: 'revision', observedRevision, checkedAt: at } as const
  return {
    entry: resources.require(entry.id),
    health:
      moved.state === 'available'
        ? healthOf('current', 'followed', found)
        : healthOf(
            'changed',
            moved.reason === 'lines' && !moved.lines ? 'lines_gone' : (moved.reason ?? 'edited'),
            found
          ),
    checked: true,
    repairs: moved.state === 'available' ? [] : ['accept'],
    movedFrom: source.path
  }
}

/** Keeps a finding only while the resource still points to what was checked. */
function keep(
  call: Stores & { catalog: ProjectCatalog },
  finding: Finding,
  stored: Health | undefined
): Outcome | null {
  const { resources, bindings, health: checks } = call
  const entry = resources.find(finding.entry.id)
  if (!entry) {
    return null
  }
  const known = { entry, movedFrom: null }
  if (entry.binding.revision !== finding.entry.binding.revision) {
    return { ...known, health: assumedHealth(entry), checked: false, repairs: [] }
  }
  if (!finding.health) {
    const { repairs } = finding
    return { ...known, health: stored ?? assumedHealth(entry), checked: false, repairs }
  }
  const at = Date.now()
  const isMoved = finding.moved !== null && finding.health.state === 'missing'
  const followed = isMoved ? follow(call, call.catalog, { ...finding, entry }, at) : null
  const health = {
    ...finding.health,
    ...(isMoved ? { reason: 'moved' as const } : {}),
    checkedAt: at
  }
  const outcome = followed ?? {
    ...known,
    health,
    checked: isAnswered(health),
    repairs: finding.repairs
  }
  if (health.state === 'current') {
    bindings.confirm(entry.id, finding.seen)
  }
  checks.record(entry.id, outcome.health)
  return outcome
}

/** What is known about a source that nothing here can ask about. */
function unasked(entry: ResourceEntry): Outcome {
  const health = assumedHealth(entry)
  return { entry, health, checked: isAnswered(health), repairs: [], movedFrom: null }
}

/** Every subject gets a row, so what could not be checked is counted and never left out. */
function record(call: Stores & { catalog: ProjectCatalog }, { subjects, findings }: Checked) {
  const { health: checks } = call
  const stored = checks.of(subjects.map(({ entry }) => entry.id))
  const notices: OwnerNotice[] = []
  const states = subjects.flatMap(({ entry: subject }) => {
    const finding = findings.get(subject.id)
    const outcome = finding ? keep(call, finding, stored.get(subject.id)) : unasked(subject)
    if (!outcome) {
      return []
    }
    const { entry, health, checked, repairs, movedFrom } = outcome
    const notice = checked ? noticeOf(call, entry, health) : null
    if (notice) {
      notices.push(notice)
    }
    return [
      {
        id: entry.id,
        health,
        checked,
        repairs,
        checkouts: finding?.checkouts ?? [],
        movedFrom,
        movedTo: movedFrom === null ? (finding?.moved?.path ?? null) : null,
        /** The entry as it is after it was followed. */
        entry: movedFrom === null ? null : entry
      }
    ]
  })
  return { states, notices }
}

/** A paired device learns whether a source is there, and nothing it could act on. */
function readerStates({ health: checks }: Stores, { subjects, findings }: Checked) {
  const stored = checks.of(subjects.map(({ entry }) => entry.id))
  const at = Date.now()
  return subjects.map(({ entry }) => {
    const finding = findings.get(entry.id)
    const { health, checked } = finding?.health
      ? { health: { ...finding.health, checkedAt: at }, checked: isAnswered(finding.health) }
      : finding
        ? { health: stored.get(entry.id) ?? assumedHealth(entry), checked: false }
        : unasked(entry)
    return { id: entry.id, ...healthForReader(health), checked }
  })
}

function keepFor(call: Call<unknown>, checked: Checked) {
  for (const { pluginKey, failed } of checked.providers) {
    if (failed) {
      call.health.providerFailed(pluginKey)
    } else {
      call.health.providerAnswered(pluginKey)
    }
  }
  return call.caller.kind === 'desktop'
    ? record(call, checked)
    : { states: readerStates(call, checked), notices: [] }
}

async function tell<T>(
  context: ResourceContext,
  key: string,
  notices: OwnerNotice[],
  inStore: InStore<T>
): Promise<void> {
  if (notices.length === 0) {
    return
  }
  const taken = await tellOwners(context, key, notices)
  if (taken.length > 0) {
    await inStore(({ health }) =>
      taken.forEach(({ resourceId, noticeId }) => health.noticeTaken(resourceId, noticeId))
    )
  }
}

export const healthCommands: Readonly<Record<string, Command>> = {
  /** Checks what is on screen. */
  'resources.check': checkCommand(
    checkInput,
    async (context, input, inStore) =>
      check(
        context,
        input.projectKey,
        await inStore((call) => ({
          subjects: input.ids.flatMap((entryId) => {
            const entry = call.resources.find(entryId)
            return entry ? [subjectOf(call, entry)] : []
          }),
          waiting: input.retry ? new Set<string>() : call.health.waiting()
        }))
      ),
    (call) => keepFor(call, call.prepared),
    async (context, { states, notices }, input, inStore) => {
      await tell(context, input.projectKey, notices, inStore)
      return { states }
    }
  ),
  /** Checks everything in the project, one page for each call, so leaving it stops the rest. */
  'resources.refresh': checkCommand(
    refreshInput,
    async (context, input, inStore) => {
      const page = await inStore((call) => {
        const { items, nextCursor } = call.resources.list(input)
        return {
          subjects: items.map((entry) => subjectOf(call, entry)),
          waiting: call.health.waiting(),
          nextCursor,
          total: call.resources.count()
        }
      })
      const { nextCursor, total } = page
      return { ...(await check(context, input.projectKey, page)), nextCursor, total }
    },
    (call) => {
      const { nextCursor, total } = call.prepared
      return { ...keepFor(call, call.prepared), nextCursor, total }
    },
    async (context, { notices, ...page }, input, inStore) => {
      await tell(context, input.projectKey, notices, inStore)
      return page
    }
  ),
  /** Every source a resource has pointed to. Work that was pinned to one names its revision. */
  'resources.bindings': readCommand(bindingsInput, ({ resources, bindings, input, caller }) => {
    const { binding, source } = resources.require(input.id)
    const current = bindingFor(caller, binding, source)
    return {
      current: { ...current.binding, source: current.source },
      replaced: bindings.replaced(input.id).map((earlier) => {
        const shown = bindingFor(caller, earlier, earlier.source)
        return { ...shown.binding, source: shown.source }
      })
    }
  })
}
