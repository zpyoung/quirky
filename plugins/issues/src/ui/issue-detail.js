import { captureButton } from './capture-button.js'
import {
  button,
  element,
  field,
  form,
  group,
  meta,
  note,
  primary,
  t,
  time,
  words
} from './controls.js'
import { markDraft } from './drafts.js'
import { inlineText } from './inline-text.js'
import { issueAutomation } from './issue-automation.js'
import { issueModel } from './issue-fields.js'
import { liveMarker } from './live-marker.js'
import { propertiesRail } from './properties-rail.js'
import { actor, history, linkedWork, pullRequestLabel } from './records.js'
import { openStartWork } from './start-work.js'

export async function issueDetail(ctx) {
  const { id, call, go, save, drafts, project } = ctx
  const [shown, catalog] = await Promise.all([call('show', { id }), call('labels')])
  let { activity } = shown
  const model = issueModel(shown.issue, call)
  const { uid } = model.issue
  const draftFor = (name) => {
    const key = JSON.stringify([project.key, 'Inline', `${uid}:${name}`])
    return {
      get: () => drafts[key],
      set: (value) => {
        drafts[key] = value
      },
      clear: () => {
        delete drafts[key]
      }
    }
  }
  const editable = (name, label, options) =>
    inlineText({
      label,
      ...options,
      read: () => model.issue[name],
      draft: draftFor(name),
      commit: (text, base) =>
        name === 'title' && !text.trim()
          ? { kind: 'error', message: t('Enter an issue title.') }
          : model.save({ [name]: text }, { [name]: base })
    })
  const heading = editable('title', t('Title'), { maxlength: 300 })
  const description = editable('description', t('Description'), {
    multiline: true,
    placeholder: t('No description.')
  })
  const rail = propertiesRail({ model, catalog, draftFor })

  // An action waits for any field still saving, so it never races its own revision.
  const act = async (name, input) => {
    await model.settled()
    return save(name, input())
  }
  const move = (label, status) =>
    button(label, () => act('update', () => ({ id, ifRevision: model.issue.revision, status })))
  const actions = element('div', { class: 'actions' })
  const facts = element('div', {})
  const live = element('div', {})
  const start = element('div', { class: 'actions' })
  let actionStatus
  function summarize() {
    const { issue } = model
    if (actionStatus !== issue.status) {
      actionStatus = issue.status
      actions.replaceChildren(
        ...[
          button(t('Back to issues'), () => go('Issues')),
          button(t('Edit'), () => go('Edit', id)),
          issue.status === 'triage' && move(t('Accept into backlog'), 'backlog'),
          !['done', 'canceled'].includes(issue.status) && move(t('Mark done'), 'done'),
          captureButton(ctx, { type: 'issue', id, title: issue.title })
        ].filter(Boolean)
      )
      const open = !['done', 'canceled'].includes(issue.status)
      start.replaceChildren(
        ...[
          open &&
            (ctx.owner
              ? button(t('Start work…'), () => openStartWork(ctx, model))
              : note(t('Start work from the owning desktop.')))
        ].filter(Boolean)
      )
    }
    const pr = issue.linkedWork.findLast((work) => work.kind === 'pr')
    facts.replaceChildren(
      meta(
        words(issue.status),
        pr && pullRequestLabel(pr),
        t('Filed by {actor}', { actor: actor(issue.filedBy) }),
        time(issue.createdAt),
        t('Revision {rev}', { rev: issue.revision })
      )
    )
    live.replaceChildren(...[liveMarker(issue.live)].filter(Boolean))
  }
  model.changed = () => {
    summarize()
    heading.sync()
    description.sync()
    rail.sync()
  }
  summarize()

  const comment = form(
    ({ body }) => act('comment', () => ({ id, body })),
    field('body', t('Comment'), '', { lines: 3, required: true, maxlength: 20000 }),
    group('actions', primary(t('Add comment')))
  )
  markDraft(comment, uid)
  const links = element('div', {})
  const feed = element('div', {})
  let drawn
  function drawRecords() {
    const key = JSON.stringify([model.issue.relations, model.issue.linkedWork, activity])
    const typing = [...links.querySelectorAll('input')].some((input) => input.value)
    if (
      key === drawn ||
      typing ||
      links.contains(document.activeElement) ||
      feed.contains(document.activeElement)
    ) {
      return
    }
    drawn = key
    const open = links.querySelector('details')?.open
    links.replaceChildren(linkedWork(ctx, model.issue, act))
    links.querySelector('details').open = !!open
    feed.replaceChildren(history(ctx, activity, true))
  }
  drawRecords()

  const { region, refresh } = issueAutomation(ctx)
  ctx.onShown = refresh
  return {
    content: [
      actions,
      element('h1', {}, element('span', { class: 'mono muted' }, `${id} · `), heading.node),
      live,
      facts,
      start,
      region,
      group('detail-body', description.node, rail.node),
      links,
      comment,
      feed
    ],
    async refresh(isCurrent) {
      const next = await call('show', { id })
      if (!isCurrent()) {
        return
      }
      activity = next.activity
      const changed =
        next.issue.revision !== model.issue.revision ||
        JSON.stringify(next.issue.live) !== JSON.stringify(model.issue.live)
      if (changed && next.issue.revision >= model.issue.revision) {
        model.issue = next.issue
        model.changed()
      }
      drawRecords()
    },
    dispose() {
      heading.dispose()
      description.dispose()
      rail.dispose()
    }
  }
}
