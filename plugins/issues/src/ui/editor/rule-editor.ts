import {
  button,
  code,
  details,
  element,
  field,
  form,
  group,
  note,
  title,
  words
} from '../controls.js'
import { markDraft } from '../drafts.js'
import type { WorkflowDetail } from '../../workflows/workflow-run-types'
import type { WorkflowDefinition, WorkflowProblem } from '../../workflows/workflow-types'
import { diffView } from './diff-view'
import {
  applyDefinitionToYaml,
  evaluateWorkflowDraft,
  mergeWorkflowProblems,
  readDraftWorkflowId
} from './draft'
import { NEW_WORKFLOW_ID } from './editor-model'
import { t } from './editor-text'
import type { PanelContext } from './panel-context'
import { proposalReview } from './proposal-review'
import { runPreview } from './run-preview'
import { loadStartWorkOptions, SAMPLE_WORKFLOW_YAML, type Starter } from './rule-source'
import { visualPane } from './visual-pane'

const HOST_VALIDATION_DELAY_MS = 350

type Mode = 'visual' | 'yaml'
let preferredMode: Mode = 'visual'

/** One rule, edited as a canvas or as YAML over a single draft: the text in the YAML field. */
export async function ruleEditor(context: PanelContext): Promise<Node[]> {
  const { call, id, go, perform, owner, save, clear } = context
  const creating = owner && id.startsWith('starter:')
  const workflow = !creating && id ? id : undefined
  const starters: Starter[] = creating ? await call('workflow.starters') : []
  const starter = starters.find((entry) => `starter:${entry.id}` === id)
  const item: WorkflowDetail | null = workflow
    ? (await call('workflow.get', { workflow })).workflow
    : null
  const needsLive = item?.liveRev != null && (item.proposed || item.fileState === 'invalid')
  const liveYaml: string = needsLive
    ? (await call('workflow.get', { workflow, rev: item?.liveRev })).workflow.yaml
    : ''

  const editor = field(
    'yaml',
    t('Rule YAML'),
    item?.yaml ?? starter?.yaml ?? (creating ? '' : SAMPLE_WORKFLOW_YAML),
    { class: 'mono', lines: 16, required: true, readonly: !owner, spellcheck: 'false' }
  )
  const area: HTMLTextAreaElement = editor.querySelector('textarea')
  const slug = (): string => item?.slug ?? readDraftWorkflowId(area.value) ?? NEW_WORKFLOW_ID

  let evaluation = evaluateWorkflowDraft(slug(), area.value)
  let problems: WorkflowProblem[] = evaluation.problems
  /** The last canvas edit, drawn while the file it wrote does not yet validate. */
  let edited: WorkflowDefinition | null = null
  let evaluated = area.value
  let fromCanvas = false
  let mode: Mode = item?.fileState === 'invalid' || !evaluation.definition ? 'yaml' : preferredMode
  let check = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const definition = (): WorkflowDefinition | null => evaluation.definition ?? edited

  const problemList = element('div', { 'aria-live': 'polite' })
  const output = element('div', { class: 'wf-group' })
  let commit: HTMLElement | undefined
  const visual = visualPane({
    context,
    definition,
    problems: () => problems,
    request: () => ({ workflow: slug(), yaml: area.value }),
    edit: (next, rename) => edit(next, rename),
    openYaml: () => setMode('yaml')
  })

  function showProblems(answered: boolean): void {
    const invalid = problems.length > 0
    area.setAttribute('aria-invalid', String(invalid))
    commit?.toggleAttribute('disabled', invalid || (!answered && owner))
    problemList.replaceChildren(
      invalid
        ? element(
            'div',
            { role: 'alert', class: 'wf-problems' },
            problems.map(({ line, column, field: path, message }) => {
              const where = [line && [line, column].filter(Boolean).join(':'), path]
                .filter(Boolean)
                .join(' · ')
              return element(
                'p',
                {},
                line && button(where, () => jumpTo(line), 'wf-link'),
                !line && where && element('span', { class: 'muted' }, where),
                ` ${message}`
              )
            })
          )
        : answered
          ? note(t('No validation problems.'))
          : ''
    )
    visual.showProblems()
  }

  async function validate(): Promise<void> {
    clearTimeout(timer)
    const attempt = ++check
    const yaml = area.value
    commit?.setAttribute('disabled', '')
    try {
      const response: { problems: WorkflowProblem[] } = await call('workflow.validate', {
        workflow,
        yaml
      })
      if (attempt !== check || !area.isConnected) {
        return
      }
      problems = mergeWorkflowProblems(evaluation.problems, response.problems)
      showProblems(true)
    } catch (error) {
      if (attempt === check && area.isConnected) {
        problemList.replaceChildren(
          element('div', { role: 'alert' }, error instanceof Error ? error.message : String(error))
        )
      }
    }
  }

  function update(): void {
    evaluated = area.value
    evaluation = evaluateWorkflowDraft(slug(), area.value)
    problems = evaluation.problems
    visual.clearTest()
    if (!fromCanvas) {
      edited = null
    }
    check++
    clearTimeout(timer)
    showProblems(false)
    if (owner) {
      timer = setTimeout(() => {
        if (area.isConnected) {
          void validate()
        }
      }, HOST_VALIDATION_DELAY_MS)
    }
    if (mode === 'visual') {
      visual.drawCanvas()
    }
  }

  function edit(next: WorkflowDefinition, rename?: { from: string; to: string }): void {
    edited = next
    area.value = applyDefinitionToYaml(area.value, next, rename)
    fromCanvas = true
    // the shell preserves unsaved drafts from this event
    area.dispatchEvent(new Event('input', { bubbles: true }))
    fromCanvas = false
  }

  function jumpTo(line: number): void {
    setMode('yaml')
    const lines = area.value.split('\n')
    const start = lines.slice(0, line - 1).join('\n').length + (line > 1 ? 1 : 0)
    area.focus()
    area.setSelectionRange(start, start + (lines[line - 1]?.length ?? 0))
  }

  function setMode(next: Mode): void {
    // text that does not parse has no graph, so the problems stay in front of the reader
    mode = next === 'visual' && !definition() ? 'yaml' : next
    editor.hidden = mode !== 'yaml'
    visual.node.hidden = mode !== 'visual'
    for (const [key, node] of toggles) {
      node.setAttribute('aria-pressed', String(key === mode))
    }
    if (mode === 'visual') {
      visual.draw()
    }
  }

  const toggles = (['visual', 'yaml'] as const).map((key) => {
    const node = button(key === 'visual' ? t('Visual') : t('YAML'), () => {
      preferredMode = key
      setMode(key)
    })
    return [key, node] as const
  })
  const controls = group(
    'actions',
    element(
      'div',
      { class: 'actions wf-modes', role: 'group', 'aria-label': t('Editor view') },
      toggles.map(([, node]) => node)
    ),
    button(t('Validate'), () => validate()),
    button(t('Select YAML'), () => {
      setMode('yaml')
      area.focus()
      area.select()
    })
  )
  if (owner) {
    commit = button(
      t('Save rule'),
      () =>
        perform(async () => {
          const result: { status: string; workflow: WorkflowDetail; proposedRev?: number } =
            await call('workflow.save', {
              workflow,
              yaml: area.value,
              ifRevision: item ? (item.proposedRev ?? item.liveRev ?? undefined) : 0
            })
          clear()
          await context.render('Rule', result.workflow.slug)
          if (result.status === 'proposed') {
            context.message(
              t('Saved as rev {rev}, a proposal. It goes live once accepted.', {
                rev: result.proposedRev
              })
            )
          }
        }),
      'primary'
    )
    controls.append(commit)
    area.addEventListener('input', update)
    area.addEventListener('change', () => {
      if (area.value !== evaluated) {
        update()
      }
    })
  }

  const preview = item && workflow ? runPreview(context, workflow) : null
  if (preview) {
    controls.append(button(t('Check matches'), () => preview.checkMatches()))
    if (owner) {
      controls.append(button(t('Restore file'), () => save('workflow.restoreFile', { workflow })))
    }
  }
  const draft = form(() => {}, controls, problemList, editor, visual.node)
  markDraft(draft, item?.uid, item && JSON.stringify([item.liveRev, item.proposedRev]))

  const body: Node[] = [
    group(
      'actions',
      button(t('Back to workflows'), () => go('Workflows'))
    ),
    title(item?.name ?? (starter ? t(starter.name) : t('New workflow')))
  ]
  if (item?.fileState === 'invalid') {
    body.push(
      element(
        'article',
        { class: 'wf-warning' },
        element('p', {}, t('The file was edited outside Quirky and has problems.')),
        item.liveRev !== null && [
          element('p', {}, t('Rev {rev} keeps running until it is fixed.', { rev: item.liveRev })),
          details(t('Show diff'), diffView(liveYaml, item.yaml))
        ]
      )
    )
  }
  if (item?.proposed && workflow) {
    body.push(
      context.reviewer
        ? proposalReview(context, workflow, item.proposed, liveYaml)
        : note(t('Rev {rev} is waiting for review.', { rev: item.proposed.rev }))
    )
  }
  if (!owner) {
    body.push(note(t('Manage rules on the owning desktop.')))
  }
  body.push(draft)
  if (preview) {
    body.push(preview.node)
  }
  if (item) {
    body.push(
      details(
        t('Revision history'),
        (item.revisions ?? []).map(({ rev, status }) =>
          button(`${t('Revision {rev}', { rev })} · ${words(status)}`, () =>
            perform(async () => {
              const old = await call('workflow.get', { workflow, rev })
              output.replaceChildren(code(old.workflow.yaml))
            })
          )
        )
      ),
      output
    )
  }

  if (owner && (creating || item?.fileState === 'invalid')) {
    update()
  } else {
    showProblems(false)
    commit?.toggleAttribute('disabled', problems.length > 0)
  }
  // a restored draft arrives after the page is shown and may no longer parse
  context.onShown = () => {
    if (!evaluation.definition && !edited) {
      setMode('yaml')
    }
  }
  setMode(mode)
  void loadStartWorkOptions(context).then((options) => visual.offer(options))
  return body
}
