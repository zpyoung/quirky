import {
  button,
  element,
  field,
  form,
  group,
  heading,
  note,
  primary,
  t,
  time,
  words
} from './controls.js'
import { startReview, workspaceLabel } from './start-review.js'

/** Starting a workstream, which the owner reviews before approving. */
export function providerStart({ call, perform, project, render, id }, issue) {
  const body = group('stack')
  const load = async () => {
    const { workstreams } = await call('start.options')
    const reasons = {
      not_enabled: t('Enable the provider on this host.'),
      incompatible: t('Update Workstreams to start with the full issue instructions.'),
      unavailable: t('Check project access and connection.')
    }
    if (workstreams) {
      body.replaceChildren(
        note(
          t('Workstreams unavailable. {reason}', { reason: reasons[workstreams] ?? workstreams })
        )
      )
      return
    }
    const review = (intent) =>
      body.replaceChildren(
        heading(t('Review start')),
        startReview(project, intent.request),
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
                  return
                }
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
    const labels = project.workspaces.map((key) => [key, workspaceLabel(project, key)])
    const choices = labels.map(([key, label]) => [
      key,
      labels.some(([other, name]) => other !== key && name === label)
        ? `${label} · ${key.split('::').at(-1)}`
        : label
    ])
    const workspace = field('workspace', t('Workspace'), project.workspaces[0], {
      choices,
      required: true
    })
    const select = workspace.querySelector('select')
    const search = field('workspaceSearch', t('Find workspace'), '', { type: 'search' })
    const submit = primary(t('Review start'))
    search.querySelector('input').addEventListener('input', (event) => {
      const query = event.target.value.trim().toLocaleLowerCase()
      const selected = select.value
      const matches = choices.filter(([key, label]) =>
        `${label} ${key}`.toLocaleLowerCase().includes(query)
      )
      select.replaceChildren(
        ...matches.map(([value, label]) => element('option', { value }, label))
      )
      if (matches.some(([key]) => key === selected)) {
        select.value = selected
      }
      submit.disabled = !matches.length
    })
    const plan = form(
      ({ workspace }) =>
        perform(async () => {
          review(
            await call('start.plan', {
              uid: issue.uid,
              revision: issue.revision,
              operationId: crypto.randomUUID(),
              workspace,
              provider: 'quirky.workstreams'
            })
          )
        }),
      project.workspaces.length > 8 && search,
      workspace,
      group('actions', submit)
    )
    body.replaceChildren(
      plan,
      note(t('Pipelines are not offered here yet: only their first stage starts an agent.'))
    )
  }
  return { node: body, load }
}
