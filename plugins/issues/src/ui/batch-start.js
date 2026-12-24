import { settleAgentStart } from './agent-start-request.js'
import { button, element, field, group, heading, note, t } from './controls.js'
import { closeModal, openModal } from './modal.js'

/** Starts a separate agent for each selected issue, keeping uncertain operations safe to retry. */
export function openBatchStart({ call, perform, render, drafts, project }, issues) {
  const body = group('stack', note(t('Loading start options…')))
  const label = t('Start {count} issues', { count: issues.length })
  const leave = () => {
    closeModal()
    perform(() => render('Issues'))
  }
  const dialog = openModal(label, group('bar', heading(label), button(t('Close'), leave)), body)
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    leave()
  })

  async function load() {
    const options = await Promise.all(issues.map(({ id }) => call('agent.options', { id })))
    if (!body.isConnected) {
      return
    }
    const unavailable = options.find((option) => option.unavailable)
    if (unavailable) {
      body.replaceChildren(element('p', { role: 'alert' }, unavailable.unavailable))
      return
    }
    const first = options[0]
    const agent = field(
      'agent',
      t('Agent'),
      (first.agents.find((item) => item.isDefault) ?? first.agents[0])?.id,
      { choices: first.agents.map((item) => [item.id, item.label]) }
    )
    const repository =
      !first.folder && first.repos.length > 1
        ? field('repoId', t('Repository'), first.repos[0].id, {
            choices: first.repos.map((repo) => [repo.id, repo.id])
          })
        : null
    const inputs = element('fieldset', { class: 'stack plain' }, agent, repository)
    const jobs = issues.map((issue, index) => {
      const key = JSON.stringify([project.key, 'Start', issue.uid])
      const draft = (drafts[key] ??= {})
      const status = element('p', { role: 'status' })
      return { issue, key, draft, options: options[index], status, finished: false }
    })
    const failure = element('p', { role: 'alert' })
    const start = button(
      t('Start'),
      () => {
        void run().catch((error) => {
          failure.textContent = error.message
          start.disabled = false
        })
      },
      'primary'
    )
    start.disabled = !first.agents.length
    const recovering = jobs.some((job) => job.draft.pending)
    if (recovering) {
      inputs.disabled = true
      start.textContent = t('Retry')
    }
    async function run() {
      start.disabled = true
      inputs.disabled = true
      await Promise.all(
        jobs.map(async (job) => {
          if (job.finished) {
            return
          }
          const { issue, draft, options, status } = job
          draft.pending ??= {
            uid: issue.uid,
            revision: issue.revision,
            operationId: crypto.randomUUID(),
            mode: options.folder ? 'folder' : 'worktree',
            agent: agent.querySelector('select').value,
            prompt: options.prompt,
            ...(!options.folder
              ? {
                  name: options.name,
                  ...(repository ? { repoId: repository.querySelector('select').value } : {})
                }
              : {})
          }
          status.textContent = t('Starting…')
          const result = await settleAgentStart(
            call,
            draft.pending,
            () => {
              status.textContent = t('Still starting. This can take a few minutes.')
            },
            () => body.isConnected
          )
          if (!result) {
            return
          }
          if (result.status === 'applied') {
            job.finished = true
            delete drafts[job.key]
            status.textContent = result.notice ? t(result.notice) : t('Working')
          } else if (result.status === 'uncertain') {
            status.setAttribute('role', 'alert')
            status.textContent = `${result.reason} ${t('The start may have happened. Retry checks it and never starts it twice.')}`
          } else {
            job.finished = true
            delete drafts[job.key]
            status.setAttribute('role', 'alert')
            status.textContent = t('Not started. {reason}', { reason: result.reason })
          }
        })
      )
      start.textContent = t('Retry')
      start.disabled = jobs.every((job) => job.finished)
    }
    body.replaceChildren(
      note(t('One new agent per issue. Each receives its issue details.')),
      inputs,
      ...jobs.map(({ issue, status, draft }) =>
        group(
          'stack',
          element('strong', {}, `${issue.id} · ${issue.title}`),
          draft.pending && note(t('The last start did not report back.')),
          status
        )
      ),
      failure,
      group('actions', start, button(t('Back to issues'), leave))
    )
  }
  void load().catch((error) => {
    body.replaceChildren(element('p', { role: 'alert' }, error.message))
  })
}
