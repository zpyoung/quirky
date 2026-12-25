import { z } from 'zod'
import { exportOfCase, filesOf, stepsOf, type DriftCase } from './drift-cases'
import { DUPLICATED_RUN, LOOP_RUNS, LOOP_STEPS, loopBinding } from './interrupted-loop'
import { LOOP_WORKSPACE } from './interrupted-loop-workspace'
import { mappedWorkspace, PROMPT_ONCE, SEND_PROMPT } from './mapped-workspace'
import { ownerInbox } from './owner-inbox'
import type { SourceHostOptions } from './source-host'

const STEPS_FILE = 'recordings/steps.json'
/** What a person confirms about the function that sends the prompt. */
export const ONCE = { rule: 'once', environments: ['ci'], steps: STEPS_FILE }
const RECORDED = { ...LOOP_RUNS, duplicated: DUPLICATED_RUN }
const requested = z.looseObject({ status: z.literal('ok'), approvalId: z.string() })
const imported = z.looseObject({ status: z.literal('imported') })

/** A Loop with one confirmed link, an owner who can be asked about runs, and no run yet. */
export async function ruledWorkspace({
  files = LOOP_WORKSPACE,
  steps = LOOP_STEPS,
  linked = SEND_PROMPT,
  expects = ONCE,
  ...options
}: SourceHostOptions & {
  files?: Record<string, string>
  steps?: string
  linked?: object
  /** Null for a link without a rule. */
  expects?: object | null
} = {}) {
  const owner = ownerInbox()
  const all = { ...files, [STEPS_FILE]: steps }
  const workspace = mappedWorkspace({
    ...options,
    scope: 'prompt-once',
    files: all,
    base: all,
    ownerApprovals: owner.ownerApprovals
  })
  const { host, tool, index, link, approval, open } = workspace
  await index()
  await link(linked, { ...PROMPT_ONCE, ...(expects ? { expects } : {}) })
  const importInto = async (approvalId: string, text: string) =>
    imported.parse(await tool('import_observations', { approvalId, export: { text } }))
  return {
    ...workspace,
    owner,
    importInto,
    /** Lets the owner approve a run and imports it. */
    async record(binding: ReturnType<typeof loopBinding>, text: string): Promise<string> {
      const { approvalId } = requested.parse(await tool('request_observations', { binding }))
      owner.answer('approve')
      await importInto(approvalId, text)
      return approvalId
    },
    /** Lets something happen after a run was read and before the verifier answers. */
    async onceRead(happens: () => Promise<unknown>) {
      const { observations } = await open()
      const read = Promise.withResolvers<void>()
      const { run } = observations
      observations.run = (...asked) => {
        read.resolve()
        return run.apply(observations, asked)
      }
      approval.state.whileVerifying = async () => {
        await read.promise
        await happens()
      }
    },
    /** Puts other files on the disk and indexes them. */
    async becomes(changed: Record<string, string>) {
      host.state.disk = new Map(Object.entries({ ...changed, [STEPS_FILE]: steps }))
      return index()
    }
  }
}

/** A workspace after all that a case tells: the confirmed rule, the later edits and the run. */
export async function driftCaseWorkspace(one: DriftCase, options: SourceHostOptions = {}) {
  const { confirmed, now } = filesOf(one)
  const { steps: _steps, ...withoutSteps } = ONCE
  const workspace = await ruledWorkspace({
    ...options,
    files: confirmed,
    steps: stepsOf(one),
    linked: { kind: 'range', ...one.linked },
    expects: one.withoutSteps ? withoutSteps : ONCE
  })
  const { host, approval, tool, refresh, becomes, record } = workspace
  await becomes(now)
  await refresh({ tree: 'head' })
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
  const text = recorded?.text ?? exportOfCase(one, binding)
  const approvalId = await record(binding, text)
  if (one.erased) {
    await tool('erase_observations', { approvalId })
  }
  return { ...workspace, binding, text, approvalId }
}
