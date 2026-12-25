import { z } from 'zod'
import { exportOfCase, filesOf, stepsOf, type DriftCase } from './drift-cases'
import { DUPLICATED_RUN, LOOP_RUNS, loopBinding } from './interrupted-loop'
import { mappedWorkspace, PROMPT_ONCE } from './mapped-workspace'
import { ownerInbox } from './owner-inbox'

const STEPS_FILE = 'recordings/steps.json'
const RECORDED = { ...LOOP_RUNS, duplicated: DUPLICATED_RUN }
const requested = z.looseObject({ status: z.literal('ok'), approvalId: z.string() })
const imported = z.looseObject({ status: z.literal('imported') })

/** A workspace after all that a case tells: the confirmed rule, the later edits and the run. */
export async function driftCaseWorkspace(one: DriftCase) {
  const owner = ownerInbox()
  const { confirmed, now } = filesOf(one)
  const steps = { [STEPS_FILE]: stepsOf(one) }
  const workspace = mappedWorkspace({
    scope: 'prompt-once',
    files: { ...confirmed, ...steps },
    base: { ...confirmed, ...steps },
    ownerApprovals: owner.ownerApprovals
  })
  const { host, approval, tool, index, link, refresh } = workspace
  await index()
  await link(
    { kind: 'range', ...one.linked },
    {
      ...PROMPT_ONCE,
      expects: {
        rule: 'once',
        environments: ['ci'],
        ...(one.withoutSteps ? {} : { steps: STEPS_FILE })
      }
    }
  )

  host.state.disk = new Map(Object.entries({ ...now, ...steps }))
  await refresh({ tree: 'head' })
  await index()
  const { scenario } = one
  if (scenario !== undefined) {
    approval.approve(() => scenario)
  }

  const recorded = one.recorded && RECORDED[one.recorded]
  const binding = {
    ...loopBinding(host.workspaceId, recorded?.run ?? `case-${one.id}`),
    environment: one.environment,
    build: { kind: 'commit', digest: one.commit }
  }
  /** Lets the owner approve a run and imports it. */
  const record = async (run: typeof binding, text: string): Promise<string> => {
    const { approvalId } = requested.parse(await tool('request_observations', { binding: run }))
    owner.answer('approve')
    imported.parse(await tool('import_observations', { approvalId, export: { text } }))
    return approvalId
  }
  const approvalId = await record(binding, recorded?.text ?? exportOfCase(one, binding))
  if (one.erased) {
    await tool('erase_observations', { approvalId })
  }
  return { ...workspace, binding, approvalId, record }
}
