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
import { pipelineChoice } from './pipeline-choice.js'
import { startReason, startReview, workspaceLabel } from './start-review.js'

/** Starting a workstream or a pipeline, which the owner reviews before approving. */
export function providerStart(ctx, issue) {
  const { call, perform, project, render, message, id } = ctx
  const body = group('stack')
  const load = async () => {
    const options = await call('start.options')
    // null is the host saying yes; a reply without the field offers no pipeline.
    const offered = options.pipelines === null
    const unavailableNote = (provider, text, reason) =>
      reason && note(t(text, { reason: startReason(provider, reason) }))
    const unavailable = [
      unavailableNote(
        'quirky.workstreams',
        'Workstreams unavailable. {reason}',
        options.workstreams
      ),
      unavailableNote('quirky.pipelines', 'Pipelines unavailable. {reason}', options.pipelines)
    ].filter(Boolean)
    const providers = [
      !options.workstreams && ['quirky.workstreams', t('Workstream')],
      offered && ['quirky.pipelines', t('Pipeline')]
    ].filter(Boolean)
    if (!providers.length) {
      body.replaceChildren(...unavailable)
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
                const reason =
                  outcome.reason && startReason(intent.request.provider, outcome.reason)
                if (outcome.status === 'applied') {
                  await render('Detail', id)
                  // the run exists but its agent was refused, and the reason comes only once.
                  if (reason) {
                    message(reason, true)
                  }
                  return
                }
                body.replaceChildren(
                  note(reason ?? words(outcome.status)),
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
    let provider = providers[0][0]
    const choice = offered && pipelineChoice(ctx, () => ready(), withoutPipelines)
    const target = group('stack')
    const ready = () => {
      submit.disabled =
        !select.options.length || (provider === 'quirky.pipelines' && !choice.selected())
    }
    // moved only when the choice changes, so the pipeline list keeps the focus it has.
    const showChoice = () => {
      target.replaceChildren(...(provider === 'quirky.pipelines' ? [choice.node] : []))
      ready()
    }
    const startWith =
      providers.length > 1
        ? field('provider', t('Start with'), provider, { choices: providers })
        : null
    if (startWith) {
      startWith.querySelector('select').addEventListener('change', (event) => {
        provider = event.target.value
        showChoice()
      })
    }
    const unrunnable = note('')
    unrunnable.hidden = true
    /** Stops offering Pipeline, with the reason, until a workspace can run one. */
    function withoutPipelines(reason) {
      unrunnable.hidden = !reason
      unrunnable.textContent = reason ? t('Pipelines unavailable. {reason}', { reason }) : ''
      const option = startWith?.querySelector('option[value="quirky.pipelines"]')
      if (option) {
        option.disabled = !!reason
        if (reason && provider === 'quirky.pipelines') {
          provider = startWith.querySelector('select').value = 'quirky.workstreams'
          showChoice()
        }
      }
      ready()
    }
    const loadPipelines = () => choice && choice.load(select.value)
    select.addEventListener('change', () => void loadPipelines())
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
      ready()
      if (select.value && select.value !== selected) {
        void loadPipelines()
      }
    })
    const plan = form(
      ({ workspace }) =>
        perform(async () => {
          const definition = provider === 'quirky.pipelines' && choice.selected()
          let intent
          try {
            intent = await call('start.plan', {
              uid: issue.uid,
              revision: issue.revision,
              operationId: crypto.randomUUID(),
              workspace,
              provider,
              ...definition
            })
          } catch (error) {
            const reason = startReason(provider, error.reason)
            if (provider !== 'quirky.pipelines' || reason === error.reason) {
              throw error
            }
            // the list is what the owner chooses again from.
            if (['definition_mismatch', 'definition_missing'].includes(error.reason)) {
              await choice.load(workspace)
            }
            throw new Error(reason)
          }
          review(intent)
        }),
      startWith,
      target,
      project.workspaces.length > 8 && search,
      workspace,
      group('actions', submit)
    )
    showChoice()
    body.replaceChildren(plan, unrunnable, ...unavailable)
    // not awaited: a slow Pipelines must not hold back the form.
    void loadPipelines()
  }
  return { node: body, load }
}
