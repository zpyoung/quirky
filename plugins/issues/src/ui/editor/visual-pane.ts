import { button, element, group, note } from '../controls.js'
import type { WorkflowDefinition, WorkflowProblem } from '../../workflows/workflow-types'
import { newCanvasView, workflowCanvas } from './canvas'
import { workflowSelectedStepId, workflowSelectionKeyOfStep } from './canvas-layout'
import { checkbox, labelled, showFieldProblems, textInput, type Option } from './dom'
import {
  WORKFLOW_TRIGGER_ID,
  insertStepOnEdge,
  primaryEdgeOf,
  removeStep,
  type WorkflowEdgeRef
} from './editor-model'
import { t } from './editor-text'
import type { InspectorContext, StartWorkOptions } from './inspector-context'
import { stepPalette } from './palette'
import type { PanelContext } from './panel-context'
import { stepInspector } from './step-inspector'
import { stepList } from './step-list'
import { newTestState, testPanel } from './test-panel'
import { triggerInspector } from './trigger-inspector'

type Props = {
  context: PanelContext
  definition: () => WorkflowDefinition | null
  problems: () => readonly WorkflowProblem[]
  request: () => { workflow: string; yaml: string }
  edit: (next: WorkflowDefinition, rename?: { from: string; to: string }) => void
  openYaml: () => void
}

/** The graph, the selected node's settings and the dry run, all over the caller's draft. */
export function visualPane(props: Props) {
  const { context, definition, edit } = props
  const { owner, call } = context
  const view = newCanvasView()
  const test = newTestState()
  let selected: string | null = null
  let inserting: WorkflowEdgeRef | null = null
  let testing = false
  let listOpen = false
  let issues: Option[] = []

  const header = element('div', { class: 'wf-header' })
  const canvasHost: HTMLElement = element('div', { class: 'wf-main' })
  const inspectorHost: HTMLElement = element('fieldset', { class: 'wf-inspector' })
  const node: HTMLElement = element(
    'div',
    { class: 'wf-visual' },
    header,
    element('div', { class: 'wf-workspace' }, canvasHost, inspectorHost)
  )

  const inspectorContext: InspectorContext = {
    definition: () => {
      const current = definition()
      if (!current) {
        throw new Error('No workflow to edit')
      }
      return current
    },
    change: (next, how) => {
      edit(next, how?.rename)
      if (how?.rebuild) {
        draw()
      }
    },
    select: (key) => {
      selected = key
      testing = false
      draw()
    },
    folder: context.project?.key?.startsWith('folder:') === true,
    options: null,
    pendingCriteria: new Set()
  }

  function fieldMessages(): Map<string, string> {
    const stepId = workflowSelectedStepId(selected)
    const messages = new Map<string, string>()
    for (const problem of props.problems()) {
      const mine = stepId ? problem.stepId === stepId : !problem.stepId
      if (mine) {
        const key = problem.field?.replace(/(\.\d+)+$/, '') ?? '*'
        messages.set(key, [messages.get(key), problem.message].filter(Boolean).join(' '))
      }
    }
    return messages
  }

  const showProblems = (): void => showFieldProblems(node, fieldMessages())

  /** Redraws without losing the reader's place. */
  function keepingFocus(work: () => void): void {
    const key = document.activeElement?.getAttribute('data-focus')
    work()
    if (key) {
      node.querySelector<HTMLElement>(`[data-focus="${CSS.escape(key)}"]`)?.focus()
    }
  }

  function select(key: string): void {
    selected = key
    testing = false
    keepingFocus(draw)
  }

  function remove(stepId: string): void {
    const current = definition()
    if (current) {
      edit(removeStep(current, stepId))
      selected = null
      draw()
      canvasHost.querySelector<HTMLElement>('[data-node="trigger"]')?.focus()
    }
  }

  function offerInsert(edge: WorkflowEdgeRef): void {
    inserting = edge
    drawCanvas()
    canvasHost.querySelector<HTMLElement>('.wf-palette button:enabled')?.focus()
  }

  function toggleTest(): void {
    testing = !testing
    selected = null
    if (testing && issues.length === 0) {
      void call('inbox')
        .then((inbox) => {
          const rows: { id: string; title: string }[] = inbox.items
          issues = rows.map((row) => [row.id, row.title] as const)
          drawInspector()
        })
        .catch(() => {})
    }
    draw()
  }

  function insert(current: WorkflowDefinition, edge: WorkflowEdgeRef): HTMLElement {
    return stepPalette(
      current.claimsIssue,
      (kind) => {
        const inserted = insertStepOnEdge(current, edge, kind)
        inserting = null
        selected = workflowSelectionKeyOfStep(inserted.stepId)
        edit(inserted.definition)
        draw()
        inspectorHost.querySelector<HTMLElement>('input, select')?.focus()
      },
      () => {
        inserting = null
        drawCanvas()
      }
    )
  }

  function drawCanvas(): void {
    const current = definition()
    if (!current) {
      canvasHost.replaceChildren(
        note(t('The file has problems that prevent drawing the canvas.')),
        button(t('Edit in YAML view'), props.openYaml)
      )
      return
    }
    const editable = owner && !testing
    const stepId = workflowSelectedStepId(selected)
    keepingFocus(() => {
      const toolbar = group(
        'actions',
        editable && button(t('Add step'), () => offerInsert(primaryEdgeOf(current, stepId))),
        button(testing ? t('Exit test') : t('Test workflow'), toggleTest)
      )
      const list = stepList(current, select, listOpen)
      list.addEventListener('toggle', () => {
        listOpen = list.hasAttribute('open')
      })
      canvasHost.replaceChildren(
        toolbar,
        ...(inserting && editable ? [insert(current, inserting)] : []),
        workflowCanvas({
          definition: current,
          view,
          selected,
          problemStepIds: new Set(
            props.problems().flatMap((problem) => (problem.stepId ? [problem.stepId] : []))
          ),
          path: testing ? (test.result?.path ?? null) : null,
          onSelect: select,
          ...(editable ? { onInsert: offerInsert, onRemove: remove } : {})
        }),
        list
      )
    })
  }

  function drawHeader(): void {
    const current = definition()
    if (!current) {
      header.replaceChildren()
      return
    }
    const name = textInput(current.name, (value) =>
      edit({ ...inspectorContext.definition(), name: value })
    )
    const alsoRuns = checkbox(t('Also runs'), !current.claimsIssue, (on) => {
      edit({ ...inspectorContext.definition(), claimsIssue: !on })
      draw()
    })
    if (!owner) {
      name.setAttribute('disabled', '')
      alsoRuns.querySelector('input')?.setAttribute('disabled', '')
    }
    header.replaceChildren(labelled(t('Workflow name'), name, { problem: 'name' }), alsoRuns)
  }

  function inspector(current: WorkflowDefinition): HTMLElement | null {
    if (testing) {
      return testPanel({
        context,
        state: test,
        definition: current,
        issues,
        request: props.request,
        redraw: () => keepingFocus(draw)
      })
    }
    const redraw = (): void => keepingFocus(drawInspector)
    if (selected === WORKFLOW_TRIGGER_ID) {
      return triggerInspector(inspectorContext, redraw)
    }
    const stepId = workflowSelectedStepId(selected)
    return stepId ? stepInspector(inspectorContext, stepId, redraw) : null
  }

  function drawInspector(): void {
    const current = definition()
    inspectorHost.toggleAttribute('disabled', !owner && !testing)
    inspectorHost.replaceChildren(
      (current && inspector(current)) ??
        note(t('Select the trigger or a step to see its settings.'))
    )
    showProblems()
  }

  function draw(): void {
    keepingFocus(() => {
      drawHeader()
      drawCanvas()
      drawInspector()
    })
  }

  return {
    node,
    draw,
    drawCanvas,
    showProblems,
    clearTest: () => {
      test.result = null
    },
    offer: (options: StartWorkOptions | null) => {
      inspectorContext.options = options
      // a step opened before the answer is still showing free text
      if (options && definition() && workflowSelectedStepId(selected)) {
        keepingFocus(drawInspector)
      }
    }
  }
}
