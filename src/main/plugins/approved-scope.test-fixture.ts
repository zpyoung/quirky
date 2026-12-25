import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequirementTrackingHost } from '../fork-heimdall-objective/requirement-tracking-test-host'
import { approvedRequirementsOwner } from './plugin-approved-requirements-owner'

const FIXTURES = join(process.cwd(), 'plugins/code-intelligence/src/fixtures')
export const UNDO_TURN_FIXTURES = join(FIXTURES, 'undo-turn')
export const PROMPT_ONCE_FIXTURES = join(FIXTURES, 'prompt-once')
const PLAN = { kind: 'imported-plan', sourceId: 'existing-plan' } as const

/** Trades two entries of the spec. Their numbers move with them, as they would in an edit. */
function swapped(spec: string, first: string, second: string): string {
  const lines = spec.split('\n')
  const starts = lines.flatMap((line, at) => (/^(?:\d+\. |#)/.test(line) ? [at] : []))
  const entry = (id: string) => {
    const at = lines.findIndex((line) => line.includes(`**${id}:`))
    return lines.slice(
      at,
      starts.find((start) => start > at)
    )
  }
  const [before, after] = [entry(first), entry(second)]
  return spec.replace([...before, ...after].join('\n'), [...after, ...before].join('\n'))
}

/** An objective in Heimdall whose owner approves whatever scope it asks for next. */
async function approvingHost(
  texts: { objectiveText: string; existingPlan?: string },
  temporaryDirectories: string[]
) {
  const host = await createRequirementTrackingHost({
    workspace: 'folder',
    contract: { ...texts, requirements: { version: 1, mode: 'advisory' } },
    answer: () => {
      throw new Error('This objective only needs its scope approved')
    },
    temporaryDirectories
  })
  const approveNext = async () => {
    const { action } = await host.run()
    if (action?.kind !== 'approve-requirements') {
      throw new Error('Heimdall did not ask for the scope')
    }
    host.approve(action)
    await host.tick()
  }
  await approveNext()
  return { host, approveNext }
}

/** Approves the one scenario that a rule for recorded runs is confirmed for. */
export async function approvedPromptOnce(temporaryDirectories: string[]) {
  const objectiveText = await readFile(join(PROMPT_ONCE_FIXTURES, 'scenarios.md'), 'utf8')
  return (await approvingHost({ objectiveText }, temporaryDirectories)).host
}

/** Approves the Undo Turn spec in Heimdall, then the same spec reordered, then one reworded. */
export async function approvedUndoTurn(temporaryDirectories: string[]) {
  const spec = await readFile(join(UNDO_TURN_FIXTURES, 'scenarios.md'), 'utf8')
  const { host, approveNext } = await approvingHost(
    {
      objectiveText: 'Let me undo what an agent changed in one turn.',
      existingPlan: spec
    },
    temporaryDirectories
  )
  const propose = (reason: string, text: string) =>
    host.objectiveStore.requirements.request(host.watcherId, host.contract, {
      kind: 'source',
      version: 1,
      baseRevision: host.objectiveStore.requirements.approved(host.watcherId)?.revision ?? 0,
      reason,
      source: { ...PLAN, revision: null },
      text
    })
  const reordered = swapped(spec, 'SC-2', 'SC-3')
  propose('The order changed', reordered)
  await approveNext()
  propose(
    'A later edit has to be named',
    reordered.replace(
      'The confirmation says your later edit will be kept.',
      'The confirmation names your later edit and says it will be kept.'
    )
  )
  await approveNext()
  return host
}

type RequirementTrackingHost = Awaited<ReturnType<typeof createRequirementTrackingHost>>

/** Reads one objective the way the app does, from the enrollment and the real store. */
export function portOf(
  host: Pick<RequirementTrackingHost, 'enrollment' | 'objectiveStore' | 'target'>,
  enrolledAs: Partial<ReturnType<RequirementTrackingHost['enrollment']>> = {},
  resolveTarget = async () => host.target
) {
  return approvedRequirementsOwner({
    watchers: async () => [{ enrollment: { ...host.enrollment(), ...enrolledAs } }],
    objectiveStore: () => host.objectiveStore,
    resolveTarget
  })
}
