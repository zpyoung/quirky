import { z } from 'zod'
import type { ResourceContext } from './approved-projects'
import { INVESTIGATOR } from './investigation-agent'
import { ReferenceRefusal } from './reference-refusal'
import { projectKey, steppedCommand, type InStore } from './scoped-command'
import { agentsIn, answerOf, placesToStart, startOf, workstreamsRefusal } from './start-checks'

/** The host inspects this many references at once. */
const INSPECTED_TOGETHER = 50

const optionsInput = z.strictObject({
  projectKey,
  /** Whose agents to list. The first one that can be used when it is absent. */
  workspaceId: z.string().min(1).max(4110).optional()
})
type OptionsInput = z.infer<typeof optionsInput>
type Unusable = 'remote' | 'missing' | 'no_answer'

/** Agents only start in a workspace whose folder is on this computer now. */
async function usabilityOf(
  { fileReferences }: ResourceContext,
  project: string,
  ids: string[]
): Promise<(Unusable | null)[]> {
  const found: (Unusable | null)[] = []
  for (let at = 0; at < ids.length; at += INSPECTED_TOGETHER) {
    const references = ids.slice(at, at + INSPECTED_TOGETHER).map((workspaceId) => ({
      place: { kind: 'workspace' as const, workspaceId, path: '.' }
    }))
    const { results } = await answerOf(fileReferences.inspect({ projectKey: project, references }))
    found.push(
      ...references.map((_reference, index) => {
        const { state, reason } = results[index] ?? { state: 'offline' }
        return state === 'available'
          ? null
          : state === 'missing'
            ? 'missing'
            : reason === 'remote'
              ? 'remote'
              : 'no_answer'
      })
    )
  }
  return found
}

type Agents = Awaited<ReturnType<typeof agentsIn>>

/** Null when the host can't start anything there, which is a reason and not an error. */
const agentsOrNull = async (
  context: ResourceContext,
  place: { projectKey: string; workspaceId: string | null }
): Promise<Agents | null> =>
  agentsIn(context, place).catch((error: unknown) => {
    if (error instanceof ReferenceRefusal) {
      return null
    }
    throw error
  })

const offered = (agents: Agents | null, target: 'task' | 'workstream') =>
  (agents ?? []).flatMap((agent) => {
    const start = startOf(agent, target)
    const { id, label, isDefault } = agent
    return start ? [{ id, label, isDefault, ...start }] : []
  })

async function optionsFor(
  context: ResourceContext,
  input: OptionsInput,
  inStore: InStore<unknown>
) {
  const places = await inStore(({ catalog }) => placesToStart(catalog, input.projectKey))
  const unusable = await usabilityOf(
    context,
    input.projectKey,
    places.map(({ id }) => id)
  )
  const workspaces = places.map(({ id, kind, name }, index) => ({
    id,
    kind,
    name,
    disabled: unusable[index] ?? null
  }))
  const chosen = input.workspaceId
    ? workspaces.find(({ id }) => id === input.workspaceId)
    : (workspaces.find(({ disabled }) => disabled === null) ?? workspaces[0])
  if (input.workspaceId && !chosen) {
    throw new ReferenceRefusal('unknown_workspace')
  }
  const isUsable = chosen?.disabled === null
  const [there, anywhere, workstreams] = await Promise.all([
    isUsable
      ? agentsOrNull(context, { projectKey: input.projectKey, workspaceId: chosen.id })
      : null,
    agentsOrNull(context, { projectKey: input.projectKey, workspaceId: null }),
    workstreamsRefusal(context, input.projectKey)
  ])
  const agents = offered(there, 'task')
  const coordinators = offered(anywhere, 'workstream')
  const investigator = there?.find(({ id }) => id === INVESTIGATOR)
  const investigation = investigator ? startOf(investigator, 'investigation') : null
  const noPlace = !chosen ? 'no_workspace' : (chosen.disabled ?? null)
  const isRemote =
    workspaces.length > 0 && workspaces.every(({ disabled }) => disabled === 'remote')
  const noAgents = noPlace ?? (there ? null : 'no_answer')
  return {
    /** Each with a code for why it can't be chosen, or null. */
    targets: {
      task: noAgents ?? (agents.length > 0 ? null : 'no_agent'),
      investigation: noAgents ?? (investigation ? null : 'no_claude'),
      loop: noPlace,
      workstream:
        workstreams ??
        (anywhere
          ? coordinators.length > 0
            ? null
            : 'no_agent'
          : isRemote
            ? 'remote'
            : 'no_answer')
    },
    workspaces,
    workspaceId: chosen?.id ?? null,
    agents,
    coordinators,
    investigation
  }
}

/** What can be started here now. It asks, and never saves or starts anything. */
export const startOptionsCommand = steppedCommand(optionsInput, optionsFor)
