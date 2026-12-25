import { captureButton } from './capture-button.js'
import { markDraft } from './drafts.js'
import { duplicatePreview } from './duplicate-preview.js'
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
/** Splits on commas, but keeps an existing name that itself holds commas whole. */
function splitLabels(text, existing) {
  const names = split(text)
  const longestFirst = existing
    .map((name) => ({ name, parts: split(name) }))
    .filter(({ parts }) => parts.length > 1)
    .sort((a, b) => b.parts.length - a.parts.length)
  for (const { name, parts } of longestFirst) {
    const at = names.findIndex((_, start) => parts.every((part, i) => names[start + i] === part))
    if (at !== -1) {
      names.splice(at, parts.length, name)
    }
  }
  return names
}
const locationText = (location) =>
  location ? [location.path, location.line].filter(Boolean).join(':') : ''
export const actor = (who) => who?.tool ?? words(who?.kind ?? 'unknown')
const prStates = {
  merged: 'PR #{number} merged',
  open: 'PR #{number} open',
  closed: 'PR #{number} closed',
  draft: 'PR #{number} draft'
}
export function pullRequestLabel(link) {
  const state = t(prStates[link.state] ?? prStates.open, { number: link.number })
  return `${state} · ${link.title}`
}
function linkTitle(link) {
  if (link.kind === 'pr') {
    return pullRequestLabel(link)
  }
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
export function history(ctx, items, undo) {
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
  const preview = duplicatePreview({
    call,
    candidate: () => ({
      projectKey: ctx.project.key,
      title: editor.querySelector('[name="title"]').value,
      location: editor.querySelector('[name="location"]').value
    }),
    open: (_, id) => ctx.open(id)
  })
  const warnings = preview.node
  const labelNames = issue?.labels.map((l) => l.name) ?? []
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
      const input = {
        ...values,
        title: values.title.trim(),
        labels: splitLabels(values.labels, labelNames)
      }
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
      } else if (values.labels === shownLabels) {
        delete input.labels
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
    !issue && warnings,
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
      field('labels', t('Labels'), comma(labelNames), {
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
  const shownLabels = editor.querySelector('[name="labels"]').value
  markDraft(editor, issue?.uid, issue?.revision)
  if (!issue) {
    editor.addEventListener('input', (event) => {
      if (event.target.name === 'title' || event.target.name === 'location') {
        preview.refresh()
      }
    })
    ctx.onShown = () => preview.refresh()
  }
  return [title(id ? t('Edit {id}', { id }) : t('New issue')), editor]
}

export function linkedWork(ctx, issue, act) {
  const { id } = ctx
  return details(
    t('Relationships and linked work'),
    issue.relations.map((r) =>
      group(
        'actions',
        meta(words(r.direction), words(r.kind)),
        button(r.otherId, () => ctx.open(r.otherId)),
        button(t('Remove'), () =>
          act('relate', () => ({
            id: r.direction === 'in' ? r.otherId : id,
            otherId: r.direction === 'in' ? id : r.otherId,
            relation: r.kind,
            remove: true
          }))
        )
      )
    ),
    form(
      (values) => act('relate', () => ({ ...values, id })),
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
        button(t('Unlink'), () => act('link', () => ({ id, work, remove: true })))
      )
    ),
    form(
      (values) => act('link', () => ({ id, work: { kind: 'external', ...values } })),
      group(
        'fields',
        field('provider', t('Provider'), '', { required: true }),
        field('reference', t('Work reference'), '', { required: true }),
        primary(t('Link work'))
      )
    )
  )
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
            item.relatedIssueIds.map((ref) => button(ref, () => ctx.open(ref))),
            captureButton(ctx, { type: 'decision', id, title: item.title })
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
