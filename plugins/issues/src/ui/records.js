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
  issueRow,
  pageControls,
  statuses,
  priorities,
  kinds,
  details,
  split,
  words,
  time,
  code,
  reasons
} from './controls.js'
const comma = (list) => list?.join(', ') ?? ''
const locationText = (location) =>
  location ? [location.path, location.line].filter(Boolean).join(':') : ''
const actor = (who) => who?.tool ?? words(who?.kind ?? 'unknown')
function linkTitle(link) {
  if (link.kind !== 'external') {
    return link.label ?? link.title ?? link.name
  }
  if (link.provider === 'quirky.pipelines') {
    try {
      const ref = JSON.parse(link.reference)
      if (ref?.kind === 'pipeline-run' && typeof ref.runId === 'string') {
        return details(`Pipeline run · ${ref.runId}`, code(ref))
      }
    } catch {
      // A manually entered reference can be any text.
    }
  }
  return `${link.provider} · ${link.reference}`
}
const prose = (text) => element('p', { class: 'prose' }, text)
function history(ctx, items, undo) {
  return group(
    'stack',
    heading('Activity'),
    items
      .toReversed()
      .map((item) =>
        element(
          'article',
          {},
          meta(actor(item.actor), words(item.type), time(item.at)),
          item.body && prose(item.body),
          item.to && details('Changes', code({ from: item.from, to: item.to })),
          undo &&
            ['status', 'edit', 'claim'].includes(item.type) &&
            button('Undo', () => ctx.save('undo', { activityId: item.id }))
        )
      )
  )
}

export async function editIssue(ctx) {
  const { id, call, go, render, perform, clear } = ctx
  const issue = id ? (await call('show', { id })).issue : null
  const warnings = group('stack')
  const cancel = field('cancelReason', 'Cancellation reason', issue?.cancelReason ?? '', {
    choices: [['', 'Select reason'], ...reasons]
  })
  const status = field('status', 'Status', issue?.status ?? 'backlog', {
    choices: issue ? statuses : ['backlog', 'todo']
  })
  cancel.hidden = issue?.status !== 'canceled'
  status.addEventListener('change', () => {
    cancel.hidden = status.querySelector('select').value !== 'canceled'
  })
  function submit(values, confirmed = false) {
    return perform(async () => {
      const input = { ...values, title: values.title.trim(), labels: split(values.labels) }
      if (!input.title) {
        throw new Error('Enter an issue title.')
      }
      if (!input.location) {
        delete input.location
      }
      if (values.status !== 'canceled') {
        delete input.cancelReason
      } else if (!values.cancelReason) {
        throw new Error('Select a cancellation reason.')
      }
      if (!issue) {
        delete input.cancelReason
      }
      const result = issue
        ? await call('update', {
            ...input,
            id,
            ifRevision: issue.revision,
            location: input.location ?? null
          })
        : await call('create', { ...input, notDuplicate: confirmed })
      if (result.kind === 'duplicates') {
        warnings.replaceChildren(
          heading('Possible duplicates'),
          group(
            'list',
            result.matches.map((match) =>
              issueRow(match.issue, ctx.open, match.possibleRegression ? 'Possible regression' : '')
            )
          ),
          button('File as a distinct issue', () => submit(values, true))
        )
        warnings.scrollIntoView({ block: 'nearest' })
        return
      }
      clear()
      await render('Detail', result.issue.id)
    })
  }
  const editor = form(
    (values) => submit(values),
    field('title', 'Title', issue?.title, {
      required: true,
      maxlength: 300,
      'data-autofocus': true
    }),
    field('description', 'Description', issue?.description, { lines: 6 }),
    group(
      'fields',
      field('kind', 'Kind', issue?.kind ?? 'task', { choices: kinds }),
      status,
      field('priority', 'Priority', issue?.priority ?? 'none', { choices: priorities }),
      cancel
    ),
    group(
      'fields',
      field('labels', 'Labels', comma(issue?.labels.map((l) => l.name)), {
        placeholder: 'Separate with commas'
      }),
      field('location', 'Location', locationText(issue?.location), {
        placeholder: 'path or path:line'
      })
    ),
    group(
      'actions',
      primary(id ? 'Save changes' : 'File issue'),
      button('Cancel', () => {
        clear()
        go(id ? 'Detail' : 'Issues', id)
      })
    )
  )
  markDraft(editor, issue?.uid, issue?.revision)
  editor.addEventListener('input', () => warnings.replaceChildren())
  return [title(id ? `Edit ${id}` : 'New issue'), editor, warnings]
}

export async function issueDetail(ctx) {
  const { id, call, go, save, project } = ctx
  const { issue, activity } = await call('show', { id })
  const comment = form(
    ({ body }) => save('comment', { id, body }),
    field('body', 'Comment', '', { lines: 3, required: true, maxlength: 20000 }),
    group('actions', primary('Add comment'))
  )
  markDraft(comment, issue.uid)
  const actions = group(
    'actions',
    button('Back to issues', () => go('Issues')),
    button('Edit', () => go('Edit', id))
  )
  if (issue.status === 'triage') {
    actions.append(
      button('Accept into backlog', () =>
        save('update', { id, ifRevision: issue.revision, status: 'backlog' })
      )
    )
  }
  if (!['done', 'canceled'].includes(issue.status)) {
    actions.append(
      button('Mark done', () => save('update', { id, ifRevision: issue.revision, status: 'done' }))
    )
  }
  const links = details(
    'Relationships and linked work',
    issue.relations.map((r) =>
      group(
        'actions',
        meta(r.direction, words(r.kind)),
        button(r.otherId, () => ctx.open(r.otherId)),
        button('Remove', () =>
          save('relate', {
            id: r.direction === 'in' ? r.otherId : id,
            otherId: r.direction === 'in' ? id : r.otherId,
            relation: r.kind,
            remove: true
          })
        )
      )
    ),
    form(
      (values) => save('relate', { ...values, id }),
      group(
        'fields',
        field('relation', 'Relation', 'related', {
          choices: ['related', 'blocks', 'duplicate_of']
        }),
        field('otherId', 'Other issue ID', '', { required: true }),
        primary('Link issue')
      )
    ),
    issue.linkedWork.map((work) =>
      group(
        'bar',
        linkTitle(work),
        button('Unlink', () => save('link', { id, work, remove: true }))
      )
    ),
    form(
      (values) => save('link', { id, work: { kind: 'external', ...values } }),
      group(
        'fields',
        field('provider', 'Provider', '', { required: true }),
        field('reference', 'Work reference', '', { required: true }),
        primary('Link work')
      )
    )
  )
  const content = [
    actions,
    title(`${id} · ${issue.title}`),
    meta(
      words(issue.status),
      words(issue.kind),
      issue.priority,
      words(issue.cancelReason ?? ''),
      locationText(issue.location),
      comma(issue.labels.map((l) => l.name)),
      `Filed by ${actor(issue.filedBy)}`,
      time(issue.createdAt),
      `Revision ${issue.revision}`
    ),
    issue.description ? prose(issue.description) : note('No description.'),
    links
  ]
  if (ctx.owner && ['todo', 'backlog', 'triage'].includes(issue.status)) {
    content.push(
      project.workspaces.length
        ? startWork(ctx, issue)
        : note('Start work requires an attached workspace.')
    )
  }
  return [...content, comment, history(ctx, activity, true)]
}

function startWork({ call, perform, project, render, id }, issue) {
  const body = group('stack')
  const show = () =>
    perform(async () => {
      const { workstreams, pipelines } = await call('start.options')
      const reasons = {
        not_enabled: 'Enable the provider on this host.',
        incompatible: 'Install a compatible provider.',
        unavailable: 'Check project access and connection.'
      }
      const available = pipelines
        ? { available: false, reason: pipelines }
        : await call('pipeline.list').catch(() => ({ available: false, reason: 'unavailable' }))
      const choices = new Map()
      const options = workstreams ? [] : [['', 'New workstream']]
      const label = (item) => `${item.title} · ${item.id}`
      for (const item of available.items ?? []) {
        choices.set(item.id, item)
        options.push([item.id, label(item)])
      }
      const notices = []
      if (workstreams) {
        notices.push(note(`Workstreams unavailable. ${reasons[workstreams]}`))
      }
      if (available.available === false) {
        notices.push(note(`Pipelines unavailable. ${reasons[available.reason]}`))
      } else if (!available.items.length) {
        notices.push(note('No pipelines are defined for this project.'))
      }
      if (!options.length) {
        body.replaceChildren(...notices)
        return
      }
      const picker = field('provider', 'Start with', options[0][0], { choices: options })
      let cursor = available.cursor
      const seen = new Set()
      const more = button('More pipelines', () =>
        perform(async () => {
          const page = await call('pipeline.list', { cursor })
          seen.add(cursor)
          for (const item of page.items) {
            if (!choices.has(item.id)) {
              choices.set(item.id, item)
              picker
                .querySelector('select')
                .append(element('option', { value: item.id }, label(item)))
            }
          }
          cursor = page.cursor
          if (!cursor || seen.has(cursor)) {
            more.remove()
          }
        })
      )
      const plan = form(
        ({ workspace, provider }) =>
          perform(async () => {
            const definition = choices.get(provider)
            if (!definition && (provider !== '' || workstreams)) {
              throw new Error('Choose a work provider.')
            }
            const request = {
              uid: issue.uid,
              revision: issue.revision,
              operationId: crypto.randomUUID(),
              workspace
            }
            if (definition) {
              request.provider = 'quirky.pipelines'
              request.definition = {
                id: definition.id,
                revision: definition.revision,
                digest: definition.digest
              }
            } else {
              request.provider = 'quirky.workstreams'
            }
            const intent = await call('start.plan', request)
            body.replaceChildren(
              heading('Review start'),
              code(intent.request),
              note(`Expires ${time(intent.expiresAt)}`),
              group(
                'actions',
                button(
                  'Approve start',
                  () =>
                    perform(async () => {
                      const outcome = await call('start.approve', { digest: intent.digest })
                      if (outcome.status === 'applied') {
                        await render('Detail', id)
                      } else {
                        body.replaceChildren(
                          note(outcome.reason ?? outcome.status),
                          ...(outcome.status === 'uncertain'
                            ? [note('Open Reviews to check for an uncertain outcome.')]
                            : [])
                        )
                      }
                    }),
                  'primary'
                ),
                button('Cancel start', () =>
                  perform(async () => {
                    await call('start.cancel', { digest: intent.digest })
                    body.replaceChildren(note('Start canceled.'))
                  })
                )
              )
            )
          }),
        group(
          'fields',
          field('workspace', 'Workspace', project.workspaces[0], { choices: project.workspaces }),
          picker,
          cursor && more,
          primary('Review start')
        )
      )
      body.replaceChildren(plan, ...notices)
    })
  return group('stack', group('actions', button('Start work…', show)), body)
}

export async function decisions({ call, go }, previous) {
  const { items, cursor } = await call('decisions', { cursor: previous.at(-1) })
  return [
    group(
      'bar',
      title('Decisions'),
      button('New decision', () => go('Decision'))
    ),
    items.length
      ? group(
          'list',
          items.map((item) =>
            issueRow(
              item,
              (id) => go('Decision', id),
              item.supersededBy ? `Superseded by ${item.supersededBy}` : ''
            )
          )
        )
      : empty('No decisions recorded.'),
    pageControls(previous, cursor, () => go('Decisions'))
  ]
}

export async function decision(ctx) {
  const { id, call, go, save, clear } = ctx
  const detail = id ? await call('decision.show', { id }) : null
  const item = detail?.decision
  const editor = form(
    (values) => {
      const input = { ...values, relatedIssueIds: split(values.relatedIssueIds) }
      if (!values.supersededBy) {
        delete input.supersededBy
      }
      if (item) {
        save(
          'decision.update',
          { ...input, id, ifRevision: item.revision, supersededBy: input.supersededBy ?? null },
          'Decisions'
        )
      } else {
        save('decision.create', input, 'Decisions')
      }
    },
    field('title', 'Title', item?.title, {
      required: true,
      maxlength: 300,
      'data-autofocus': true
    }),
    field('context', 'Context', item?.context, { lines: 3 }),
    field('decision', 'Decision', item?.decision, { lines: 4 }),
    field('consequences', 'Consequences', item?.consequences, { lines: 3 }),
    group(
      'fields',
      field('status', 'Status', item?.status ?? 'proposed', {
        choices: ['proposed', 'accepted', 'rejected', 'superseded']
      }),
      field('supersededBy', 'Superseded by', item?.supersededBy, { placeholder: 'Decision ID' }),
      field('relatedIssueIds', 'Related issues', comma(item?.relatedIssueIds), {
        placeholder: 'Comma-separated IDs'
      })
    ),
    group(
      'actions',
      primary('Save decision'),
      button('Cancel', () => {
        clear()
        go('Decisions')
      })
    )
  )
  markDraft(editor, item?.uid, item?.revision)
  return [
    title(id || 'New decision'),
    editor,
    ...(detail
      ? [
          group(
            'actions',
            item.relatedIssueIds.map((ref) => button(ref, () => ctx.open(ref)))
          ),
          history(ctx, detail.activity, false)
        ]
      : [])
  ]
}

export async function settings({ call, save, owner, project }) {
  const [settings, labels] = await Promise.all([call('settings'), call('labels')])
  const content = [
    title('Project settings'),
    meta(
      project.key,
      project.detached ? 'Detached' : '',
      settings.triageSeenAt ? `Last seen ${time(settings.triageSeenAt)}` : ''
    )
  ]
  if (owner) {
    content.push(
      form(
        (values) =>
          save('configure', { prefix: values.prefix, staleDays: Number(values.staleDays) }),
        group(
          'fields',
          field('prefix', 'Issue prefix', settings.prefix, {
            required: true,
            pattern: '[A-Z][A-Z0-9]{1,5}'
          }),
          field('staleDays', 'Days before stale', settings.staleDays, {
            type: 'number',
            required: true,
            min: 1,
            max: 3650
          }),
          primary('Save settings')
        )
      )
    )
  } else {
    content.push(
      note(
        `${settings.prefix} · Stale after ${settings.staleDays} days. Change settings on the owning desktop.`
      )
    )
  }
  content.push(
    heading('Labels'),
    group(
      'actions',
      labels.map((l) => element('span', { class: 'badge' }, `${l.name} · ${l.color}`))
    ),
    form(
      (values) => save('label.set', values),
      group(
        'fields',
        field('name', 'Name', '', { required: true }),
        field('color', 'Color', 'gray', {
          choices: ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple']
        }),
        primary('Save label')
      )
    ),
    heading('Keyboard shortcuts'),
    note('Press N to file an issue, / to search the list, or Escape to return.')
  )
  return content
}
