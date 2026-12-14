import { markDraft } from './drafts.js'
import {
  t,
  button,
  group,
  element,
  form,
  field,
  primary,
  pageControls,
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
  items.map((item) =>
    article(meta(time(item.at), item.issueId, item.stepId), element('div', {}, item.summary))
  )

async function hostControls({ call, save }) {
  const { paused, hostMaxActive, activeOnHost, heldByPause, version } =
    await call('workflow.settings')
  const change = (input) => save('workflow.settings', { ...input, expected: version })
  return article(
    heading(paused ? t('Automation paused on this host') : t('Automation on this host')),
    note(t('Applies to all approved projects. Active work continues during a pause.')),
    meta(
      t('{count} active', { count: activeOnHost }),
      t('{count} held by pause', { count: heldByPause })
    ),
    paused
      ? actions(
          button(t('Resume and start held runs'), () =>
            change({ paused: false, onResume: 'start' })
          ),
          button(t('Resume and dismiss held runs'), () =>
            change({ paused: false, onResume: 'dismiss' })
          )
        )
      : actions(button(t('Pause automation'), () => change({ paused: true }))),
    form(
      ({ maximum }) => change({ hostMaxActive: Number(maximum) }),
      group(
        'actions',
        field('maximum', t('Maximum concurrent starts'), hostMaxActive, {
          type: 'number',
          min: 1,
          max: 100,
          step: 1,
          required: true
        }),
        primary(t('Save limit'))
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
      title(t('Workflows')),
      owner
        ? button(t('New workflow'), () => go('Rule'))
        : note(t('Manage rules on the owning desktop.'))
    ),
    owner && (await hostControls(ctx)),
    ...items.map((item, index) =>
      article(
        group(
          'bar',
          button(item.name, () => go('Rule', item.slug)),
          meta(
            item.enabled ? t('Enabled') : t('Paused'),
            t('Revision {rev}', { rev: item.liveRev ?? t('pending') }),
            item.proposedRev ? t('Needs review') : ''
          )
        ),
        note(item.triggerSummary),
        meta(
          t('{count} active', { count: item.active }),
          t('{count} matches today', { count: item.matchesToday }),
          words(item.approval)
        ),
        owner &&
          actions(
            button(item.enabled ? t('Pause') : t('Enable'), () =>
              save('workflow.setEnabled', { workflow: item.slug, enabled: !item.enabled })
            ),
            index > 0 && button(t('Move up'), () => move(index, -1)),
            index + 1 < items.length && button(t('Move down'), () => move(index, 1)),
            button(t('Archive'), () => save('workflow.archive', { workflow: item.slug }))
          )
      )
    ),
    ...(!items.length ? [empty(t('No active rules. Create one from YAML to get started.'))] : []),
    ...(archived.length
      ? [
          details(
            t('Archived rules'),
            archived.map((item) =>
              group(
                'bar',
                item.name,
                button(t('Restore'), () => save('workflow.restore', { workflow: item.slug }))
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
  const editor = field('yaml', t('Rule YAML'), item?.yaml ?? sample, {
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
          ? note(t('No validation problems.'))
          : code(response)
      )
    })
  const body = [
    actions(button(t('Back to workflows'), () => go('Workflows'))),
    title(item?.name ?? t('New workflow'))
  ]
  if (owner && item?.proposed) {
    const { rev, contentHash, yaml } = item.proposed
    const review = (decision) => save('workflow.review', { workflow, rev, contentHash, decision })
    body.push(
      article(
        heading(t('Proposed revision {rev}', { rev })),
        code(yaml),
        actions(
          button(t('Accept revision'), () => review('accept'), 'primary'),
          button(t('Reject revision'), () => review('reject'))
        )
      )
    )
  }
  const controls = actions(
    button(t('Validate'), () => inspect('workflow.validate', { workflow, yaml: area.value })),
    button(t('Select YAML'), () => {
      area.focus()
      area.select()
    })
  )
  if (owner) {
    controls.append(
      button(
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
    )
  }
  if (item) {
    controls.append(button(t('Check matches'), () => inspect('workflow.matches', { workflow })))
    if (owner) {
      controls.append(button(t('Restore file'), () => save('workflow.restoreFile', { workflow })))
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

export async function runs({ call, go }, history) {
  const refresh = () => go('Runs')
  const [data, notices] = await Promise.all([
    call('workflow.runs.list', {
      limit: 25,
      beforeRunId: history.runs.at(-1),
      beforeEventId: history.events.at(-1)
    }),
    call('notices', { before: history.notices.at(-1) })
  ])
  return [
    title(t('Automation history')),
    ...(notices.items.length || history.notices.length
      ? [
          element(
            'details',
            { open: history.notices.length > 0 },
            element('summary', {}, t('Notifications')),
            notices.items.map((event) =>
              article(meta(time(event.created), event.kind), code(JSON.parse(event.payload)))
            ),
            pageControls(history.notices, notices.before, refresh)
          )
        ]
      : []),
    element(
      'section',
      { 'aria-label': t('Runs') },
      data.runs.map((run) =>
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
      !data.runs.length && empty(t('No workflow runs yet.')),
      pageControls(history.runs, data.beforeRunId, refresh)
    ),
    element(
      'section',
      { 'aria-label': t('Recent events') },
      heading(t('Recent events')),
      changes(data.recent),
      pageControls(history.events, data.beforeEventId, refresh)
    )
  ]
}

export async function runDetail({ call, id, owner, save, go, open }) {
  const { run } = await call('workflow.runs.get', { runId: id })
  const command = (label, action, params = { runId: id }) =>
    button(label, () => save(`workflow.runs.${action}`, params))
  const body = [
    actions(
      button(t('Back to history'), () => go('Runs')),
      button(run.issueId, () => open(run.issueId))
    ),
    title(run.workflowName),
    meta(
      words(run.state),
      words(run.origin),
      run.stateReason,
      t('Revision {rev}', { rev: run.workflowRev })
    ),
    note(run.issueTitle)
  ]
  if (run.holds.length) {
    body.push(heading(t('Holds')), code(run.holds))
  }
  if (run.offer) {
    body.push(heading(t('Offer')), code(run.offer))
    if (owner && run.offer.status === 'open') {
      body.push(
        actions(
          command(t('Approve'), 'approve', { offerId: run.offer.id }),
          command(t('Dismiss'), 'dismiss', { runId: id, offerId: run.offer.id })
        )
      )
    }
  }
  if (owner) {
    body.push(
      actions(
        run.state === 'failed' && command(t('Retry'), 'retry'),
        run.state === 'waiting' &&
          run.cursorStepId &&
          command(t('Continue'), 'continue', { runId: id, stepId: run.cursorStepId }),
        run.state === 'held' && command(t('Release now'), 'release', { runId: id, mode: 'now' }),
        run.state === 'held' &&
          command(t('Release against base'), 'release', { runId: id, mode: 'against-base' }),
        ['held', 'pending', 'active', 'waiting', 'queued'].includes(run.state) &&
          command(t('Cancel run'), 'cancel')
      )
    )
  }
  return [
    ...body,
    heading(t('Steps')),
    ...run.steps.map((step) => details(`${step.stepId} · ${words(step.state)}`, code(step))),
    heading(t('Events')),
    ...changes(run.events)
  ]
}

function heldWork({ go, save, open }, item) {
  const { category, identity, revision } = item
  return article(
    heading(item.title),
    actions(
      button(item.id, () => open(item.id)),
      category === 'run' && button(t('Inspect run'), () => go('Run', identity))
    ),
    meta(
      words(category),
      identity,
      category === 'run' && item.prior ? words(item.prior) : item.prior
    ),
    note(
      t(
        'Check the original work before allowing another start. Leave active or uncertain work on hold. Recording an outcome never restarts an old run.'
      )
    ),
    form(
      ({ outcome, reference }) =>
        save('recovery.resolve', { category, identity, revision, outcome, reference }),
      field('outcome', t('Verified outcome'), '', {
        required: true,
        choices: [
          ['', t('Leave on hold')],
          ['not-started', t('I verified that work never started')],
          ['finished', t('I verified that work ended')]
        ]
      }),
      field('reference', t('Result reference for finished work'), '', { maxlength: 512 }),
      primary(t('Record outcome and release hold'))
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
  const pages = (initial, method, label, render) => {
    const list = group('stack')
    const append = ({ records, more }) => {
      list.append(...records.map(render))
      if (more) {
        const next = button(label, () =>
          perform(async () => {
            const page = await call(method, { after: records.at(-1).cursor })
            next.remove()
            append(page)
          })
        )
        list.append(next)
      }
    }
    append(initial)
    return list
  }
  return [
    title(t('Owner review')),
    note(t('Check the caller, exact change and revision before approving.')),
    ...requests.map((entry) =>
      article(
        heading(entry.consumer),
        meta(
          entry.operationId,
          t('Revision {rev}', { rev: entry.revision }),
          t('Expires {time}', { time: time(entry.expiresAt) })
        ),
        code(entry.payload),
        actions(
          button(
            t('Approve'),
            () => save('approval.decide', { digest: entry.digest, approve: true }),
            'primary'
          ),
          button(t('Refuse'), () =>
            save('approval.decide', { digest: entry.digest, approve: false })
          )
        )
      )
    ),
    pages(starts, 'start.pending', t('More work requests'), (item) =>
      article(
        heading(t('Start work')),
        meta(item.request.tracker.id, words(item.status), time(item.expiresAt)),
        code(item.request),
        actions(
          button(item.status === 'uncertain' ? t('Check outcome') : t('Approve start'), () =>
            save('start.approve', { digest: item.digest })
          ),
          item.status === 'pending' &&
            button(t('Cancel start'), () => save('start.cancel', { digest: item.digest }))
        )
      )
    ),
    pages(recovery, 'recovery.list', t('More held work'), (item) => heldWork(ctx, item)),
    ...(!requests.length && !starts.records.length && !recovery.records.length
      ? [empty(t('Nothing needs review.'))]
      : []),
    details(t('Import receipt'), code(recovery.receipt))
  ]
}
