import { markDraft } from './drafts.js'
import {
  button,
  group,
  element,
  form,
  field,
  primary,
  heading,
  note,
  title,
  empty,
  meta,
  details,
  split,
  words,
  time,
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
const changes = (items) =>
  items.map((item) => article(meta(time(item.at), item.issueId, item.stepId), item.summary))

async function hostControls({ call, save }) {
  const { paused, hostMaxActive, activeOnHost, heldByPause, version } =
    await call('workflow.settings')
  const change = (input) => save('workflow.settings', { ...input, expected: version })
  return article(
    heading(paused ? 'Automation paused on this host' : 'Automation on this host'),
    note('Applies to all approved projects. Active work continues during a pause.'),
    meta(`${activeOnHost} active`, `${heldByPause} held by pause`),
    paused
      ? actions(
          button('Resume and start held runs', () => change({ paused: false, onResume: 'start' })),
          button('Resume and dismiss held runs', () =>
            change({ paused: false, onResume: 'dismiss' })
          )
        )
      : actions(button('Pause automation', () => change({ paused: true }))),
    form(
      ({ maximum }) => change({ hostMaxActive: Number(maximum) }),
      group(
        'actions',
        field('maximum', 'Maximum concurrent starts', hostMaxActive, {
          type: 'number',
          min: 1,
          max: 100,
          step: 1,
          required: true
        }),
        primary('Save limit')
      )
    )
  )
}

export async function workflows(ctx) {
  const { call, go, save, owner } = ctx
  const { workflows: items } = await call('workflow.list')
  const archived = owner
    ? (await call('workflow.list', { archived: true })).workflows.filter((item) => item.archivedAt)
    : []
  function move(index, delta) {
    const order = items.map((item) => item.slug)
    const at = index + delta
    ;[order[index], order[at]] = [order[at], order[index]]
    save('workflow.reorder', { workflows: order })
  }
  return [
    group(
      'bar',
      title('Workflows'),
      owner ? button('New workflow', () => go('Rule')) : note('Manage rules on the owning desktop.')
    ),
    owner && (await hostControls(ctx)),
    ...items.map((item, index) =>
      article(
        group(
          'bar',
          button(item.name, () => go('Rule', item.slug)),
          meta(
            item.enabled ? 'Enabled' : 'Paused',
            `Revision ${item.liveRev ?? 'pending'}`,
            item.proposedRev ? 'Needs review' : ''
          )
        ),
        note(item.triggerSummary),
        meta(`${item.active} active`, `${item.matchesToday} matches today`, item.approval),
        owner &&
          actions(
            button(item.enabled ? 'Pause' : 'Enable', () =>
              save('workflow.setEnabled', { workflow: item.slug, enabled: !item.enabled })
            ),
            index > 0 && button('Move up', () => move(index, -1)),
            index + 1 < items.length && button('Move down', () => move(index, 1)),
            button('Archive', () => save('workflow.archive', { workflow: item.slug }))
          )
      )
    ),
    ...(!items.length ? [empty('No active rules. Create one from YAML to get started.')] : []),
    ...(archived.length
      ? [
          details(
            'Archived rules',
            archived.map((item) =>
              group(
                'bar',
                item.name,
                button('Restore', () => save('workflow.restore', { workflow: item.slug }))
              )
            )
          )
        ]
      : [])
  ]
}

export async function rule(ctx) {
  const { call, id, go, perform, owner, save, clear } = ctx
  const workflow = id || undefined
  const item = id ? (await call('workflow.get', { workflow })).workflow : null
  const output = group('stack')
  const editor = field('yaml', 'Rule YAML', item?.yaml ?? sample, {
    class: 'mono',
    lines: 16,
    required: true,
    readonly: !owner,
    spellcheck: 'false'
  })
  const area = editor.querySelector('textarea')
  const inspect = (method, input) =>
    perform(async () => {
      const response = await call(method, input)
      output.replaceChildren(
        method === 'workflow.validate' && !response.problems.length
          ? note('No validation problems.')
          : code(response)
      )
    })
  const body = [
    actions(button('Back to workflows', () => go('Workflows'))),
    title(item?.name ?? 'New workflow')
  ]
  if (owner && item?.proposed) {
    const { rev, contentHash, yaml } = item.proposed
    const review = (decision) => save('workflow.review', { workflow, rev, contentHash, decision })
    body.push(
      article(
        heading(`Proposed revision ${rev}`),
        code(yaml),
        actions(
          button('Accept revision', () => review('accept'), 'primary'),
          button('Reject revision', () => review('reject'))
        )
      )
    )
  }
  const controls = actions(
    button('Validate', () => inspect('workflow.validate', { workflow, yaml: area.value })),
    button('Select YAML', () => {
      area.focus()
      area.select()
    })
  )
  if (owner) {
    controls.append(
      button(
        'Save rule',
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
    )
  }
  if (item) {
    controls.append(button('Check matches', () => inspect('workflow.matches', { workflow })))
    if (owner) {
      controls.append(button('Restore file', () => save('workflow.restoreFile', { workflow })))
    }
  }
  const draft = form(() => {}, editor, controls)
  markDraft(draft, item?.uid, item && JSON.stringify([item.liveRev, item.proposedRev]))
  body.push(draft)
  if (item) {
    if (item.problems.length) {
      body.push(code(item.problems))
    }
    body.push(
      details(
        'Revision history',
        (item.revisions ?? []).map(({ rev, status }) =>
          button(`Revision ${rev} · ${status}`, () =>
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
            output.replaceChildren(heading('Run preview'), code(preview))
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
                  'Start reviewed runs',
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
          field('ids', 'Issue IDs', '', { required: true, placeholder: 'Separate with commas' }),
          primary('Preview runs')
        )
      )
    )
  }
  return [...body, output]
}

export async function runs({ call, go }) {
  const [data, notices] = await Promise.all([
    call('workflow.runs.list', { limit: 25 }),
    call('notices')
  ])
  return [
    title('Automation history'),
    ...(notices.length
      ? [
          details(
            'Notifications',
            notices.map((event) =>
              article(meta(time(event.created), event.kind), code(JSON.parse(event.payload)))
            )
          )
        ]
      : []),
    ...data.runs.map((run) =>
      article(
        group(
          'bar',
          button(`${run.workflowName} · ${run.issueId}`, () => go('Run', run.id)),
          meta(words(run.state), time(run.updatedAt))
        ),
        run.issueTitle,
        run.stateReason && note(run.stateReason)
      )
    ),
    ...(!data.runs.length ? [empty('No workflow runs yet.')] : []),
    heading('Recent events'),
    ...changes(data.recent)
  ]
}

export async function runDetail({ call, id, owner, save, go, open }) {
  const { run } = await call('workflow.runs.get', { runId: id })
  const command = (label, action, params = { runId: id }) =>
    button(label, () => save(`workflow.runs.${action}`, params))
  const body = [
    actions(
      button('Back to history', () => go('Runs')),
      button(run.issueId, () => open(run.issueId))
    ),
    title(run.workflowName),
    meta(words(run.state), run.origin, run.stateReason, `Revision ${run.workflowRev}`),
    note(run.issueTitle)
  ]
  if (run.holds.length) {
    body.push(heading('Holds'), code(run.holds))
  }
  if (run.offer) {
    body.push(heading('Offer'), code(run.offer))
    if (owner && run.offer.status === 'open') {
      body.push(
        actions(
          command('Approve', 'approve', { offerId: run.offer.id }),
          command('Dismiss', 'dismiss', { runId: id, offerId: run.offer.id })
        )
      )
    }
  }
  if (owner) {
    body.push(
      actions(
        run.state === 'failed' && command('Retry', 'retry'),
        run.state === 'waiting' &&
          run.cursorStepId &&
          command('Continue', 'continue', { runId: id, stepId: run.cursorStepId }),
        run.state === 'held' && command('Release now', 'release', { runId: id, mode: 'now' }),
        run.state === 'held' &&
          command('Release against base', 'release', { runId: id, mode: 'against-base' }),
        ['held', 'pending', 'active', 'waiting', 'queued'].includes(run.state) &&
          command('Cancel run', 'cancel')
      )
    )
  }
  return [
    ...body,
    heading('Steps'),
    ...run.steps.map((step) => details(`${step.stepId} · ${step.state}`, code(step))),
    heading('Events'),
    ...changes(run.events)
  ]
}

function heldWork({ go, save, open }, item) {
  const { category, identity, revision } = item
  return article(
    heading(item.title),
    actions(
      button(item.id, () => open(item.id)),
      category === 'run' && button('Inspect run', () => go('Run', identity))
    ),
    meta(category, identity, item.prior),
    note(
      'Check the original work before allowing another start. Leave active or uncertain work on hold. Recording an outcome never restarts an old run.'
    ),
    form(
      ({ outcome, reference }) =>
        save('recovery.resolve', { category, identity, revision, outcome, reference }),
      field('outcome', 'Verified outcome', '', {
        required: true,
        choices: [
          ['', 'Leave on hold'],
          ['not-started', 'I verified that work never started'],
          ['finished', 'I verified that work ended']
        ]
      }),
      field('reference', 'Result reference for finished work', '', { maxlength: 512 }),
      primary('Record outcome and release hold')
    )
  )
}

export async function approvalQueue(ctx) {
  const { call, save, perform } = ctx
  const [requests, starts, recovery] = await Promise.all([
    call('approval.list'),
    call('start.pending'),
    call('recovery.list')
  ])
  const held = group('stack')
  function append({ records, more }) {
    held.append(...records.map((item) => heldWork(ctx, item)))
    if (more) {
      const next = button('More held work', () =>
        perform(async () => {
          const page = await call('recovery.list', { after: records.at(-1).cursor })
          next.remove()
          append(page)
        })
      )
      held.append(next)
    }
  }
  append(recovery)
  return [
    title('Owner review'),
    note('Check the caller, exact change and revision before approving.'),
    ...requests.map((entry) =>
      article(
        heading(entry.consumer),
        meta(entry.operationId, `Revision ${entry.revision}`, `Expires ${time(entry.expiresAt)}`),
        code(entry.payload),
        actions(
          button(
            'Approve',
            () => save('approval.decide', { digest: entry.digest, approve: true }),
            'primary'
          ),
          button('Refuse', () => save('approval.decide', { digest: entry.digest, approve: false }))
        )
      )
    ),
    ...starts.map((item) =>
      article(
        heading('Start work'),
        meta(item.status, time(item.expires_at)),
        code(JSON.parse(item.payload)),
        actions(
          button(item.status === 'uncertain' ? 'Check outcome' : 'Approve start', () =>
            save('start.approve', { digest: item.digest })
          ),
          item.status === 'pending' &&
            button('Cancel start', () => save('start.cancel', { digest: item.digest }))
        )
      )
    ),
    held,
    ...(!requests.length && !starts.length && !recovery.records.length
      ? [empty('Nothing needs review.')]
      : []),
    details('Import receipt', code(recovery.receipt))
  ]
}
