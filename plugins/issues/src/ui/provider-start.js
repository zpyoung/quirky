import {
  button,
  code,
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

/** Starting through a workstream or pipeline, which the owner reviews before approving. */
export function providerStart({ call, perform, project, render, id }, issue) {
  const body = group('stack')
  const load = async () => {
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
    const review = (intent) =>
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
            workspace,
            provider: 'quirky.workstreams'
          }
          if (definition) {
            request.provider = 'quirky.pipelines'
            request.definition = {
              id: definition.id,
              revision: definition.revision,
              digest: definition.digest
            }
          }
          review(await call('start.plan', request))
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
  }
  return { node: body, load }
}
