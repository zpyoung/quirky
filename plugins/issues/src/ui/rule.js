import { markDraft } from './drafts.js'
import {
  t,
  button,
  group,
  element,
  form,
  field,
  primary,
  heading,
  note,
  title,
  meta,
  details,
  split,
  words,
  code
} from './controls.js'

const sample = `id: annotate
name: Annotate a new bug
claims_issue: false
approval: ask
max_active: 1
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: annotate
steps:
  annotate:
    issue_action: { comment: "Please include reproduction steps." }
    next: end
`
const article = (...children) => element('article', {}, ...children)
const actions = (...children) => group('actions', ...children)
export async function rule(ctx) {
  const { call, id, go, perform, owner, save, clear } = ctx
  const creating = owner && id.startsWith('starter:')
  const workflow = !creating && id ? id : undefined
  const starter = creating
    ? (await call('workflow.starters')).find((entry) => `starter:${entry.id}` === id)
    : null
  const item = workflow ? (await call('workflow.get', { workflow })).workflow : null
  const output = group('stack')
  const editor = field(
    'yaml',
    t('Rule YAML'),
    item?.yaml ?? starter?.yaml ?? (creating ? '' : sample),
    {
      class: 'mono',
      lines: 16,
      required: true,
      readonly: !owner,
      spellcheck: 'false'
    }
  )
  const area = editor.querySelector('textarea')
  const inspect = (method, input) =>
    perform(async () => {
      output.replaceChildren(code(await call(method, input)))
    })
  const problems = element('div', { 'aria-live': 'polite' })
  let check = 0
  let timer
  let commit
  async function validate() {
    clearTimeout(timer)
    const attempt = ++check
    const yaml = area.value
    if (commit) {
      commit.disabled = true
    }
    try {
      const response = await call('workflow.validate', { workflow, yaml })
      if (attempt !== check || !area.isConnected) {
        return
      }
      const invalid = response.problems.length > 0
      area.setAttribute('aria-invalid', String(invalid))
      if (commit) {
        commit.disabled = invalid
      }
      problems.replaceChildren(
        invalid
          ? element(
              'div',
              { role: 'alert' },
              response.problems.map(({ line, column, field, message }) =>
                article(meta([line, column].filter(Boolean).join(':'), field), message)
              )
            )
          : note(t('No validation problems.'))
      )
    } catch (error) {
      if (attempt === check && area.isConnected) {
        problems.replaceChildren(element('div', { role: 'alert' }, error.message))
      }
    }
  }
  function schedule() {
    check++
    clearTimeout(timer)
    commit.disabled = true
    problems.replaceChildren()
    timer = setTimeout(() => {
      if (area.isConnected) {
        void validate()
      }
    }, 350)
  }
  const body = [
    actions(button(t('Back to workflows'), () => go('Workflows'))),
    title(item?.name ?? (starter ? t(starter.name) : t('New workflow')))
  ]
  if (ctx.reviewer && item?.proposed) {
    const { rev, contentHash, yaml } = item.proposed
    const review = (decision) => save('workflow.review', { workflow, rev, contentHash, decision })
    body.push(
      article(
        heading(t('Proposed revision {rev}', { rev })),
        item.proposed.proposesEnable && note(t('Accepting this revision also enables the rule.')),
        code(yaml),
        actions(
          button(t('Accept revision'), () => review('accept'), 'primary'),
          button(t('Reject revision'), () => review('reject'))
        )
      )
    )
  }
  const controls = actions(
    button(t('Validate'), validate),
    button(t('Select YAML'), () => {
      area.focus()
      area.select()
    })
  )
  if (owner) {
    commit = button(
      t('Save rule'),
      () =>
        perform(async () => {
          const result = await call('workflow.save', {
            workflow,
            yaml: area.value,
            ifRevision: item ? (item.proposedRev ?? item.liveRev ?? undefined) : 0
          })
          clear()
          await ctx.render('Rule', result.workflow.slug)
        }),
      'primary'
    )
    controls.append(commit)
    area.addEventListener('input', schedule)
    area.addEventListener('change', () => {
      if (commit.disabled) {
        schedule()
      }
    })
    if (creating) {
      schedule()
    }
  }
  if (item) {
    controls.append(button(t('Check matches'), () => inspect('workflow.matches', { workflow })))
    if (owner) {
      controls.append(button(t('Restore file'), () => save('workflow.restoreFile', { workflow })))
    }
  }
  const draft = form(() => {}, editor, controls)
  markDraft(draft, item?.uid, item && JSON.stringify([item.liveRev, item.proposedRev]))
  body.push(draft, problems)
  if (item) {
    if (item.problems.length) {
      body.push(code(item.problems))
    }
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
      )
    )
    body.push(
      form(
        ({ ids }) =>
          perform(async () => {
            const issues = split(ids)
            const preview = await call('workflow.preview', { workflow, issues })
            output.replaceChildren(heading(t('Run preview')), code(preview))
            const items = preview.items
              .filter((row) => row.startable)
              .map((row) => ({
                issue: row.issueId,
                stepId: row.stepId,
                planHash: row.plan?.hash ?? null
              }))
            if (owner && items.length) {
              output.append(
                button(
                  t('Start reviewed runs'),
                  () =>
                    save(
                      'workflow.runs.start',
                      { workflow, items, workflowRev: preview.workflowRev },
                      'Runs'
                    ),
                  'primary'
                )
              )
            }
          }),
        group(
          'fields',
          field('ids', t('Issue IDs'), '', {
            required: true,
            placeholder: t('Separate with commas')
          }),
          primary(t('Preview runs'))
        )
      )
    )
  }
  return [...body, output]
}
