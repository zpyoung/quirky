import { button, element, field, group, heading, note, t, words } from './controls.js'
import { closeModal, openModal } from './modal.js'
import { providerStart } from './provider-start.js'

// These refusals prove nothing started, so a later attempt may use a new operation.
const definitive = new Set(['conflict', 'not_found', 'invalid_argument', 'ambiguous'])
// Creating a worktree and booting an agent outlasts one panel call, so the dialog asks again.
const CHECK_EVERY_MS = 3000
const CHECKS = 60
const sessionStates = { active: 'Working', idle: 'Idle', waiting: 'Waiting for input' }

/** Offers every way to start on an issue. An unsettled attempt replays with the same operation. */
export function openStartWork(ctx, model) {
  const { call, render, drafts, project, id } = ctx
  const { issue } = model
  const key = JSON.stringify([project.key, 'Start', issue.uid])
  const agentStart = group('stack', note(t('Loading start options…')))
  const provider = group('stack')
  openModal(
    t('Start work on {id}', { id }),
    group('bar', heading(t('Start work on {id}', { id })), button(t('Close'), closeModal)),
    agentStart,
    provider
  )

  async function loadProvider() {
    if (!['todo', 'backlog', 'triage'].includes(issue.status)) {
      return
    }
    if (!project.workspaces.length) {
      provider.replaceChildren(note(t('Start work requires an attached workspace.')))
      return
    }
    const flow = providerStart(ctx, issue)
    provider.replaceChildren(heading(t('Workstream or pipeline')), flow.node)
    try {
      await flow.load()
    } catch (error) {
      flow.node.replaceChildren(note(error.message))
    }
  }

  async function loadAgents() {
    let options
    try {
      options = await call('agent.options', { id })
    } catch (error) {
      agentStart.replaceChildren(element('p', { role: 'alert' }, error.message))
      return
    }
    draw(options)
  }

  function draw({ agents, sessions, repos, folder, unavailable, name, prompt }) {
    if (unavailable) {
      agentStart.replaceChildren(note(unavailable))
      return
    }
    const local = folder ? 'folder' : 'worktree'
    // Only what the user changed is kept, so untouched fields follow the issue.
    const saved = (drafts[key] ??= {})
    const draft = {
      mode: local,
      name,
      prompt,
      agent: (agents.find((agent) => agent.isDefault) ?? agents[0])?.id,
      repoId: repos[0]?.id,
      sessionId: sessions.find((session) => !session.unavailable)?.sessionId,
      ...saved
    }
    const keep = (name, value) => {
      draft[name] = saved[name] = value
    }

    const modes = element(
      'fieldset',
      { class: 'stack' },
      element('legend', {}, t('Where to start')),
      [
        [local, folder ? t('Start in this folder') : t('New worktree')],
        ['session', t('Send to open session')]
      ].map(([value, label]) => {
        const radio = element('input', {
          type: 'radio',
          name: 'mode',
          value,
          checked: draft.mode === value
        })
        radio.addEventListener('change', () => {
          keep('mode', value)
          drawTarget()
        })
        return element('label', { class: 'check' }, radio, label)
      })
    )
    const target = group('stack')
    const outcome = element('div', { 'aria-live': 'polite' })
    const submit = button('', () => void start(), 'primary')
    const inputs = element('fieldset', { class: 'stack plain' }, modes, target)

    const bind = (node, name) => {
      const control = node.querySelector('input, select, textarea')
      control.addEventListener('input', () => {
        keep(name, control.value)
        ready()
      })
      return node
    }
    const agentPicker = () =>
      bind(
        field('agent', t('Agent'), draft.agent, {
          choices: agents.length
            ? agents.map((agent) => [agent.id, agent.label])
            : [['', t('No agent detected')]]
        }),
        'agent'
      )
    const sessionChoice = (session) => {
      const radio = element('input', {
        type: 'radio',
        name: 'session',
        checked: draft.sessionId === session.sessionId,
        disabled: !!session.unavailable
      })
      radio.addEventListener('change', () => {
        keep('sessionId', session.sessionId)
        ready()
      })
      const state = Object.hasOwn(sessionStates, session.state)
        ? t(sessionStates[session.state])
        : words(session.state)
      return element(
        'label',
        { class: 'check' },
        radio,
        element(
          'span',
          {},
          [session.title, session.workspaceName, session.agent].filter(Boolean).join(' · '),
          element(
            'span',
            { class: 'muted' },
            ` · ${state}${session.unavailable ? ` · ${session.unavailable}` : ''}`
          )
        )
      )
    }
    const selected = () =>
      sessions.find((session) => session.sessionId === draft.sessionId && !session.unavailable)
    function ready() {
      submit.disabled =
        !draft.pending &&
        (!draft.prompt.trim() ||
          (draft.mode === 'session' ? !selected() : !draft.agent) ||
          (draft.mode === 'worktree' && !draft.name.trim()))
    }
    function drawTarget() {
      const prompt = bind(field('prompt', t('Prompt'), draft.prompt, { lines: 6 }), 'prompt')
      const parts =
        draft.mode === 'session'
          ? [
              sessions.length
                ? element(
                    'fieldset',
                    { class: 'stack' },
                    element('legend', {}, t('Open sessions')),
                    sessions.map(sessionChoice)
                  )
                : note(t('No agent is open in this project.'))
            ]
          : [
              draft.mode === 'worktree' && bind(field('name', t('Worktree'), draft.name), 'name'),
              draft.mode === 'worktree' &&
                repos.length > 1 &&
                bind(
                  field('repoId', t('Repository'), draft.repoId, {
                    choices: repos.map((repo) => [repo.id, repo.id])
                  }),
                  'repoId'
                ),
              agentPicker()
            ]
      target.replaceChildren(...[...parts, prompt].filter(Boolean))
      submit.textContent = draft.pending
        ? t('Retry')
        : draft.mode === 'session'
          ? t('Send')
          : draft.mode === 'folder'
            ? t('Start agent')
            : t('Start')
      ready()
    }

    function request() {
      const base = {
        uid: issue.uid,
        revision: model.issue.revision,
        operationId: crypto.randomUUID(),
        mode: draft.mode,
        prompt: draft.prompt
      }
      if (draft.mode === 'session') {
        return { ...base, sessionId: draft.sessionId }
      }
      if (draft.mode === 'folder') {
        return { ...base, agent: draft.agent }
      }
      return {
        ...base,
        agent: draft.agent,
        name: draft.name.trim(),
        ...(draft.repoId ? { repoId: draft.repoId } : {})
      }
    }

    function uncertain(reason) {
      // Only the identical request is safe to send again.
      inputs.disabled = true
      submit.textContent = t('Retry')
      outcome.replaceChildren(
        element('p', { role: 'alert' }, reason),
        note(t('The start may have happened. Retry checks it and never starts it twice.'))
      )
    }

    async function attempt(pending) {
      try {
        return await call('agent.start', pending)
      } catch (error) {
        return definitive.has(error.code)
          ? { status: 'refused', reason: error.message, code: error.code }
          : { status: 'uncertain', reason: error.message, running: /timed out/.test(error.message) }
      }
    }

    async function start() {
      submit.disabled = true
      outcome.replaceChildren(note(t('Starting…')))
      await model.settled()
      if (!draft.pending) {
        keep('pending', request())
      }
      let result = await attempt(draft.pending)
      for (let check = 0; result.running && check < CHECKS; check++) {
        outcome.replaceChildren(note(t('Still starting. This can take a few minutes.')))
        await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS))
        if (!agentStart.isConnected) {
          // Closed by the user. The saved request picks this up when they come back.
          return
        }
        result = await attempt(draft.pending)
      }
      submit.disabled = false
      if (result.status === 'applied') {
        delete drafts[key]
        closeModal()
        await render('Detail', id)
        if (result.notice) {
          ctx.message(t(result.notice), true)
        }
      } else if (result.status === 'uncertain') {
        uncertain(result.reason)
      } else {
        delete draft.pending
        delete saved.pending
        inputs.disabled = false
        drawTarget()
        outcome.replaceChildren(
          element('p', { role: 'alert' }, t('Not started. {reason}', { reason: result.reason }))
        )
        if (result.code === 'conflict') {
          try {
            model.issue = (await call('show', { id })).issue
            model.changed?.()
          } catch {
            // The next refresh picks up the newer revision.
          }
        }
      }
    }

    agentStart.replaceChildren(inputs, outcome, group('actions', submit))
    drawTarget()
    if (draft.pending) {
      uncertain(t('The last start did not report back.'))
    }
  }

  void loadAgents()
  void loadProvider()
}
