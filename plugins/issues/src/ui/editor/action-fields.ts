import { element } from '../controls.js'
import {
  WORKFLOW_START_WORK_ACTIONS,
  type StartWorkAction,
  type WorkflowStep
} from '../../workflows/workflow-types'
import { labelled, selectInput, textInput, type Option } from './dom'
import { workflowKindLabel } from './editor-model'
import { t } from './editor-text'
import type { StartWorkOptions } from './inspector-context'
import { approvalOptions } from './trigger-inspector'

type ActionStep = Extract<WorkflowStep, { type: 'action' }>

function withActionKind(step: ActionStep, action: StartWorkAction): ActionStep {
  const common = {
    type: 'action' as const,
    done: step.done,
    ...(step.failed ? { failed: step.failed } : {})
  }
  switch (action) {
    case 'worktree_run':
    case 'new_workstream':
      return { ...common, action }
    case 'feed_workstream':
      return { ...common, action, workstream: '' }
    case 'hand_to_bot':
      return { ...common, action, bot: '' }
  }
}

/** The host answers with a code for a missing or old plugin, and otherwise with its own words. */
function reasonText(reason: string): string {
  if (reason === 'not_enabled') {
    return t('the plugin that provides these is not enabled')
  }
  return reason === 'incompatible' ? t('the plugin that provides these is incompatible') : reason
}

/** Fields of a start-work step: which action, and what it needs. */
export function actionFields(
  step: () => ActionStep,
  change: (next: ActionStep, redraw?: boolean) => void,
  options: StartWorkOptions | null,
  folder: boolean
): HTMLElement {
  const current = step()
  /** A select over the host's list, or free text when the host gave no lists at all. */
  const choice = (
    field: {
      kind: 'pipelines' | 'repos' | 'agents' | 'workstreams' | 'bots'
      label: string
      problem: string
      empty: string
    },
    value: string,
    set: (value: string) => ActionStep
  ): HTMLElement => {
    const commit = (next: string): void => change(set(next), field.kind === 'repos')
    if (!options) {
      return labelled(field.label, textInput(value, commit, { placeholder: field.empty }), {
        problem: field.problem
      })
    }
    const listed = options[field.kind]
    const missing: Option[] =
      value === '' || listed.some(([id]) => id === value)
        ? []
        : [[value, t('{value} (unavailable)', { value })]]
    const reason = options.unavailable[field.kind]
    const select = selectInput(value, [['', field.empty], ...listed, ...missing], commit)
    // choosing a repo redraws the form, so focus has to find its way back
    select.dataset.focus = `pick:${field.problem}`
    return labelled(field.label, select, {
      problem: field.problem,
      hint: reason ? t('Not available: {reason}', { reason: reasonText(reason) }) : undefined
    })
  }
  /** Leaving a start-in-repo field empty drops it from the file. */
  const withTarget = (
    key: 'pipeline' | 'repo' | 'base' | 'orchestrator',
    value: string
  ): ActionStep => {
    const latest = step()
    if (latest.action !== 'worktree_run' && latest.action !== 'new_workstream') {
      return latest
    }
    const next = { ...latest }
    if (value === '') {
      delete next[key]
    } else {
      next[key] = value
    }
    return next
  }
  const targetFields = (): HTMLElement[] => {
    if (current.action === 'feed_workstream') {
      return [
        choice(
          {
            kind: 'workstreams',
            label: t('Workstream'),
            problem: 'workstream',
            empty: t('Choose…')
          },
          current.workstream,
          (workstream) => ({ ...current, workstream })
        ),
        element('p', { class: 'muted' }, t('Feeding a workstream always asks first.'))
      ]
    }
    if (current.action === 'hand_to_bot') {
      return [
        choice(
          { kind: 'bots', label: t('Bot'), problem: 'bot', empty: t('Choose…') },
          current.bot,
          (bot) => ({ ...current, bot })
        )
      ]
    }
    const target = (
      key: 'pipeline' | 'repo' | 'orchestrator',
      kind: 'pipelines' | 'repos' | 'agents',
      label: string,
      empty: string
    ): HTMLElement =>
      choice({ kind, label, problem: key, empty }, current[key] ?? '', (value) =>
        withTarget(key, value)
      )
    const onlyRepo = options?.repos.length === 1 ? options.repos[0]?.[0] : undefined
    const baseRef = options?.repoBases.get(current.repo ?? onlyRepo ?? '')
    const isRun = current.action === 'worktree_run'
    const inRepo = !(folder && isRun)
    // A new workstream can't run a pipeline; one saved earlier stays visible so it can be cleared.
    const pipelineField =
      isRun || current.pipeline
        ? [
            target(
              'pipeline',
              'pipelines',
              t('Pipeline'),
              isRun ? t("Default for the issue's kind") : t('No pipeline')
            )
          ]
        : []
    return [
      ...pipelineField,
      ...(inRepo
        ? [
            target('repo', 'repos', t('Repo'), t("The project's only repo")),
            labelled(
              t('Base branch'),
              textInput(current.base ?? '', (value) => change(withTarget('base', value)), {
                placeholder: baseRef
                  ? t("The repo's default branch ({ref})", { ref: baseRef })
                  : t("The repo's default branch")
              }),
              { problem: 'base' }
            )
          ]
        : []),
      target('orchestrator', 'agents', t('Orchestrator'), t('Project default'))
    ]
  }
  return element(
    'div',
    { class: 'wf-group' },
    labelled(
      t('Action'),
      selectInput(
        current.action,
        WORKFLOW_START_WORK_ACTIONS.map((kind) => [kind, workflowKindLabel(kind)] as const),
        (value) => {
          const action = WORKFLOW_START_WORK_ACTIONS.find((kind) => kind === value)
          if (action) {
            change(withActionKind(step(), action), true)
          }
        }
      ),
      { problem: 'action' }
    ),
    targetFields(),
    current.action !== 'feed_workstream' &&
      labelled(
        t('Approval'),
        selectInput(
          current.approval ?? '',
          [['', t('Use workflow default')], ...approvalOptions()],
          (value) => {
            const latest = step()
            if (latest.action === 'feed_workstream') {
              return
            }
            const next = { ...latest }
            if (value === 'ask' || value === 'auto') {
              next.approval = value
            } else {
              delete next.approval
            }
            change(next)
          }
        ),
        { problem: 'approval' }
      )
  )
}
