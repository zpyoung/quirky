import { issueAutomation } from './issue-automation.js'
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
        return details(t('Pipeline run · {id}', { id: ref.runId }), code(ref))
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
    heading(t('Activity')),
    items
      .toReversed()
      .map((item) =>
        element(
          'article',
          {},
          meta(actor(item.actor), words(item.type), time(item.at)),
          item.body && prose(item.body),
          item.to && details(t('Changes'), code({ from: item.from, to: item.to })),
          undo &&
            ['status', 'edit', 'claim'].includes(item.type) &&
            button(t('Undo'), () => ctx.save('undo', { activityId: item.id }))
        )
      )
  )
}

export async function editIssue(ctx) {
  const { id, call, go, render, perform, clear } = ctx
  const issue = id ? (await call('show', { id })).issue : null
  const warnings = group('stack')
  const cancel = field('cancelReason', t('Cancellation reason'), issue?.cancelReason ?? '', {
    choices: [['', t('Select reason')], ...reasons]
  })
  const status = field('status', t('Status'), issue?.status ?? 'backlog', {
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
        throw new Error(t('Enter an issue title.'))
      }
      if (!input.location) {
        delete input.location
      }
      if (values.status !== 'canceled') {
        delete input.cancelReason
      } else if (!values.cancelReason) {
        throw new Error(t('Select a cancellation reason.'))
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
          heading(t('Possible duplicates')),
          group(
            'list',
            result.matches.map((match) =>
              issueRow(
                match.issue,
                ctx.open,
                match.possibleRegression ? t('Possible regression') : ''
              )
            )
          ),
          button(t('File as a distinct issue'), () => submit(values, true))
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
    field('title', t('Title'), issue?.title, {
      required: true,
      maxlength: 300,
      'data-autofocus': true
    }),
    field('description', t('Description'), issue?.description, { lines: 6 }),
    group(
      'fields',
      field('kind', t('Kind'), issue?.kind ?? 'task', { choices: kinds }),
      status,
      field('priority', t('Priority'), issue?.priority ?? 'none', { choices: priorities }),
      cancel
    ),
    group(
      'fields',
      field('labels', t('Labels'), comma(issue?.labels.map((l) => l.name)), {
        placeholder: t('Separate with commas')
      }),
      field('location', t('Location'), locationText(issue?.location), {
        placeholder: t('path or path:line')
      })
    ),
    group(
      'actions',
      primary(id ? t('Save changes') : t('File issue')),
      button(t('Cancel'), () => {
        clear()
        go(id ? 'Detail' : 'Issues', id)
      })
    )
  )
  markDraft(editor, issue?.uid, issue?.revision)
  editor.addEventListener('input', () => warnings.replaceChildren())
  return [title(id ? t('Edit {id}', { id }) : t('New issue')), editor, warnings]
}

export async function issueDetail(ctx) {
  const { id, call, go, save, project } = ctx
  const { issue, activity } = await call('show', { id })
  const comment = form(
    ({ body }) => save('comment', { id, body }),
    field('body', t('Comment'), '', { lines: 3, required: true, maxlength: 20000 }),
    group('actions', primary(t('Add comment')))
  )
  markDraft(comment, issue.uid)
  const actions = group(
    'actions',
    button(t('Back to issues'), () => go('Issues')),
    button(t('Edit'), () => go('Edit', id))
  )
  if (issue.status === 'triage') {
    actions.append(
      button(t('Accept into backlog'), () =>
        save('update', { id, ifRevision: issue.revision, status: 'backlog' })
      )
    )
  }
  if (!['done', 'canceled'].includes(issue.status)) {
    actions.append(
      button(t('Mark done'), () =>
        save('update', { id, ifRevision: issue.revision, status: 'done' })
      )
    )
  }
  const links = details(
    t('Relationships and linked work'),
    issue.relations.map((r) =>
      group(
        'actions',
        meta(words(r.direction), words(r.kind)),
        button(r.otherId, () => ctx.open(r.otherId)),
        button(t('Remove'), () =>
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
        field('relation', t('Relation'), 'related', {
          choices: ['related', 'blocks', 'duplicate_of']
        }),
        field('otherId', t('Other issue ID'), '', { required: true }),
        primary(t('Link issue'))
      )
    ),
    issue.linkedWork.map((work) =>
      group(
        'bar',
        linkTitle(work),
        button(t('Unlink'), () => save('link', { id, work, remove: true }))
      )
    ),
    form(
      (values) => save('link', { id, work: { kind: 'external', ...values } }),
      group(
        'fields',
        field('provider', t('Provider'), '', { required: true }),
        field('reference', t('Work reference'), '', { required: true }),
        primary(t('Link work'))
      )
    )
  )
  const { region, refresh } = issueAutomation(ctx)
  ctx.onShown = refresh
  const content = [
    actions,
    title(`${id} · ${issue.title}`),
    meta(
      words(issue.status),
      words(issue.kind),
      words(issue.priority),
      words(issue.cancelReason ?? ''),
      locationText(issue.location),
      comma(issue.labels.map((l) => l.name)),
      t('Filed by {actor}', { actor: actor(issue.filedBy) }),
      time(issue.createdAt),
      t('Revision {rev}', { rev: issue.revision })
    ),
    region,
    issue.description ? prose(issue.description) : note(t('No description.')),
    links
  ]
  if (ctx.owner && ['todo', 'backlog', 'triage'].includes(issue.status)) {
    content.push(
      project.workspaces.length
        ? startWork(ctx, issue)
        : note(t('Start work requires an attached workspace.'))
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
        not_enabled: t('Enable the provider on this host.'),
        incompatible: t('Install a compatible provider.'),
        unavailable: t('Check project access and connection.')
      }
      const available = pipelines
        ? { available: false, reason: pipelines }
        : await call('pipeline.list').catch(() => ({ available: false, reason: 'unavailable' }))
      const choices = new Map()
      const options = workstreams ? [] : [['', t('New workstream')]]
      const label = (item) => `${item.title} · ${item.id}`
      for (const item of available.items ?? []) {
        choices.set(item.id, item)
        options.push([item.id, label(item)])
      }
      const notices = []
      if (workstreams) {
        notices.push(note(t('Workstreams unavailable. {reason}', { reason: reasons[workstreams] })))
      }
      if (available.available === false) {
        notices.push(
          note(t('Pipelines unavailable. {reason}', { reason: reasons[available.reason] }))
        )
      } else if (!available.items.length) {
        notices.push(note(t('No pipelines are defined for this project.')))
      }
      if (!options.length) {
        body.replaceChildren(...notices)
        return
      }
      const picker = field('provider', t('Start with'), options[0][0], { choices: options })
      let cursor = available.cursor
      const seen = new Set()
      const more = button(t('More pipelines'), () =>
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
              throw new Error(t('Choose a work provider.'))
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
              heading(t('Review start')),
              code(intent.request),
              note(t('Expires {time}', { time: time(intent.expiresAt) })),
              group(
                'actions',
                button(
                  t('Approve start'),
                  () =>
                    perform(async () => {
                      const outcome = await call('start.approve', { digest: intent.digest })
                      if (outcome.status === 'applied') {
                        await render('Detail', id)
                      } else {
                        body.replaceChildren(
                          note(
                            Object.hasOwn(reasons, outcome.reason)
                              ? reasons[outcome.reason]
                              : (outcome.reason ?? words(outcome.status))
                          ),
                          ...(outcome.status === 'uncertain'
                            ? [note(t('Open Reviews to check for an uncertain outcome.'))]
                            : [])
                        )
                      }
                    }),
                  'primary'
                ),
                button(t('Cancel start'), () =>
                  perform(async () => {
                    await call('start.cancel', { digest: intent.digest })
                    body.replaceChildren(note(t('Start canceled.')))
                  })
                )
              )
            )
          }),
        group(
          'fields',
          field('workspace', t('Workspace'), project.workspaces[0], {
            choices: project.workspaces.map((key) => [key, key])
          }),
          picker,
          cursor && more,
          primary(t('Review start'))
        )
      )
      body.replaceChildren(plan, ...notices)
    })
  return group('stack', group('actions', button(t('Start work…'), show)), body)
}

export async function decisions({ call, go }, previous) {
  const { items, cursor } = await call('decisions', { cursor: previous.at(-1) })
  return [
    group(
      'bar',
      title(t('Decisions')),
      button(t('New decision'), () => go('Decision'))
    ),
    items.length
      ? group(
          'list',
          items.map((item) =>
            issueRow(
              item,
              (id) => go('Decision', id),
              item.supersededBy ? t('Superseded by {id}', { id: item.supersededBy }) : ''
            )
          )
        )
      : empty(t('No decisions recorded.')),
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
    field('title', t('Title'), item?.title, {
      required: true,
      maxlength: 300,
      'data-autofocus': true
    }),
    field('context', t('Context'), item?.context, { lines: 3 }),
    field('decision', t('Decision'), item?.decision, { lines: 4 }),
    field('consequences', t('Consequences'), item?.consequences, { lines: 3 }),
    group(
      'fields',
      field('status', t('Status'), item?.status ?? 'proposed', {
        choices: ['proposed', 'accepted', 'rejected', 'superseded']
      }),
      field('supersededBy', t('Superseded by'), item?.supersededBy, {
        placeholder: t('Decision ID')
      }),
      field('relatedIssueIds', t('Related issues'), comma(item?.relatedIssueIds), {
        placeholder: t('Comma-separated IDs')
      })
    ),
    group(
      'actions',
      primary(t('Save decision')),
      button(t('Cancel'), () => {
        clear()
        go('Decisions')
      })
    )
  )
  markDraft(editor, item?.uid, item?.revision)
  return [
    title(id || t('New decision')),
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
    title(t('Project settings')),
    meta(
      project.key,
      project.detached ? t('Detached') : '',
      settings.triageSeenAt ? t('Last seen {time}', { time: time(settings.triageSeenAt) }) : ''
    )
  ]
  if (owner) {
    content.push(
      form(
        (values) =>
          save('configure', { prefix: values.prefix, staleDays: Number(values.staleDays) }),
        group(
          'fields',
          field('prefix', t('Issue prefix'), settings.prefix, {
            required: true,
            pattern: '[A-Z][A-Z0-9]{1,5}'
          }),
          field('staleDays', t('Days before stale'), settings.staleDays, {
            type: 'number',
            required: true,
            min: 1,
            max: 3650
          }),
          primary(t('Save settings'))
        )
      )
    )
  } else {
    content.push(
      note(
        `${settings.prefix} · ${t('Stale after {days} days. Change settings on the owning desktop.', { days: settings.staleDays })}`
      )
    )
  }
  content.push(
    heading(t('Labels')),
    group(
      'actions',
      labels.map((l) => element('span', { class: 'badge' }, `${l.name} · ${l.color}`))
    ),
    form(
      (values) => save('label.set', values),
      group(
        'fields',
        field('name', t('Name'), '', { required: true }),
        field('color', t('Color'), 'gray', {
          choices: ['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple']
        }),
        primary(t('Save label'))
      )
    ),
    heading(t('Keyboard shortcuts')),
    note(t('Press N to file an issue, / to search the list, or Escape to return.'))
  )
  return content
}
