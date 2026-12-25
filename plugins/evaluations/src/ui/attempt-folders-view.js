import { button } from './datasets-view.js'
import { el, facts, table } from './element.js'
import { confirmed, heading, identifier, muted, prose } from './experiment-view.js'

const MINUTE_MS = 60_000
export const DOLLAR_MICROS = 1_000_000
const MOST_FAILED_CHECKS = 100

/** What a person has typed about each folder. Redrawing the page must not lose it. */
export function emptyStatement() {
  return {
    isDone: false,
    ended: 'answered',
    isNewSession: '',
    minutes: '',
    cost: '',
    hasEnvironment: false,
    hasProviders: false,
    failedChecks: '',
    resetSteps: ''
  }
}

/** Undefined when it isn't an amount, and null when nothing was entered. */
export function amountOf(typed, scale) {
  // "1,250" is more than a thousand to some people and little more than one to others.
  const text = /^[1-9]\d{0,2},\d{3}$/.test(typed.trim()) ? typed : typed.trim().replace(',', '.')
  if (text === '') {
    return null
  }
  return /^\d+(?:\.\d+)?$/.test(text) ? Math.round(Number(text) * scale) : undefined
}

function repairOf({ failedChecks, resetSteps }) {
  const failed = failedChecks.trim()
  const steps = resetSteps.split(/[\s,;、]+/).filter(Boolean)
  const count = Number(failed)
  if (!/^\d{0,3}$/.test(failed) || count > MOST_FAILED_CHECKS) {
    return { problem: 'experiments.amountWrong' }
  }
  if (
    !steps.every((step) => /^\d{1,3}$/.test(step) && Number(step) >= 1 && Number(step) <= count)
  ) {
    return { problem: 'experiments.resetWrong' }
  }
  return { repair: failed === '' ? null : { failedChecks: count, resetSteps: steps.map(Number) } }
}

/** Null with a problem to show, because a wrong amount must not be saved as an unknown one. */
export function statementOf(workspaceId, draft, { environment, providers }) {
  const durationMs = amountOf(draft.minutes, MINUTE_MS)
  const micros = amountOf(draft.cost, DOLLAR_MICROS)
  const { repair, problem } = repairOf(draft)
  if (draft.isNewSession === '') {
    return { problem: 'experiments.sessionNeeded' }
  }
  if (durationMs === undefined || micros === undefined) {
    return { problem: 'experiments.amountWrong' }
  }
  if (problem) {
    return { problem }
  }
  return {
    statement: {
      workspaceId,
      ended: draft.ended,
      durationMs,
      spend: micros === null ? null : { currency: 'USD', micros },
      isNewSession: draft.isNewSession === 'yes',
      environment: draft.hasEnvironment ? environment : null,
      providers: draft.hasProviders ? providers : null,
      repair
    }
  }
}

function statementFields({ workspaceId }, draft, { data, t }) {
  const id = (name) => `${name}-${workspaceId}`
  const field = (name, label, control) =>
    el('div', {}, el('label', { for: id(name) }, label), control)
  const input = (name, label) => {
    const control = el('input', {
      id: id(name),
      'data-focus': id(name),
      inputmode: 'decimal',
      onchange: () => (draft[name] = control.value)
    })
    control.value = draft[name]
    return field(name, label, control)
  }
  const select = (name, label, options) => {
    const control = el(
      'select',
      { id: id(name), 'data-focus': id(name), onchange: () => (draft[name] = control.value) },
      options.map(([value, text]) => el('option', { value }, text))
    )
    control.value = draft[name]
    return field(name, label, control)
  }
  const check = (name, label) => {
    const control = el('input', {
      type: 'checkbox',
      id: id(name),
      'data-focus': id(name),
      onchange: () => (draft[name] = control.checked)
    })
    control.checked = draft[name]
    return el('label', { class: 'choice', for: id(name) }, control, label)
  }
  return [
    check('isDone', t('experiments.isDone')),
    el(
      'div',
      { class: 'fields' },
      select('isNewSession', t('experiments.newSession'), [
        ['', t('experiments.choose')],
        ['yes', t('yes')],
        ['no', t('experiments.noSession')]
      ]),
      select('ended', t('experiments.ended'), [
        ['answered', t('experiments.answered')],
        ['timed-out', t('experiments.timedOut')]
      ]),
      input('minutes', t('experiments.minutes')),
      input('cost', t('experiments.cost')),
      data.asksForRepairs
        ? [
            input('failedChecks', t('experiments.failedChecks')),
            input('resetSteps', t('experiments.resetSteps'))
          ]
        : null
    ),
    check('hasEnvironment', t('experiments.sameEnvironment', { name: data.environment })),
    check('hasProviders', t('experiments.sameProviders', { name: data.providers }))
  ]
}

/** Work without a result can have cost money too, so nobody closes a folder without being asked. */
function closing({ workspaceId, path, number }, context) {
  const { t, draftOf, closeFolder } = context
  const id = `closing-cost-${workspaceId}`
  let cost = null
  const ask = () => {
    cost = el('input', { id, 'data-focus': id, inputmode: 'decimal' })
    cost.value = draftOf(workspaceId).cost
    return [
      path === null ? null : el('span', {}, t('experiments.closeQuestion')),
      el(
        'div',
        { class: 'fields wide' },
        el('div', {}, el('label', { for: id }, t('experiments.closeCost')), cost)
      )
    ].filter(Boolean)
  }
  const close = () => closeFolder({ workspaceId, number, cost: cost.value })
  return confirmed(`close:${workspaceId}`, t('experiments.closeFolder'), ask, close, context)
}

function folderSection(folder, context) {
  const { t, data, draftOf, wholeTask, showTask } = context
  const { workspaceId, path, arm, number } = folder
  const setup = data.arms.find(({ id }) => id === arm)?.name ?? arm
  const name = t('experiments.attempt', { number, setup })
  const whole = wholeTask(workspaceId)
  return el(
    'section',
    { class: 'stage', 'aria-label': name },
    el('h2', {}, name),
    path === null
      ? el('p', {}, t('experiments.folderGone'))
      : [
          facts([
            [t('experiments.folder'), identifier(path)],
            [
              t('experiments.task'),
              prose(whole ?? (folder.isWholeTask ? folder.task : `${folder.task}…`))
            ]
          ]),
          folder.isWholeTask || whole
            ? null
            : button(`task:${workspaceId}`, t('experiments.showTask'), () => showTask(workspaceId)),
          ...statementFields(folder, draftOf(workspaceId), context)
        ],
    closing(folder, context)
  )
}

/** The folders someone works in now, and what they say about each when they are done. */
export function foldersPage(data, shared) {
  const context = { ...shared, data }
  const { t, back, backText, openFolders, copyList, take } = context
  const { experiment, folders, arms } = data
  const { attempts, done, isUnreplayable } = experiment
  const used = arms.filter(({ id }) => folders.some(({ arm }) => arm === id))
  const canOpen =
    experiment.state === 'attempts' && !isUnreplayable && done + folders.length < attempts
  return [
    el('div', { class: 'actions' }, button('back', backText, back)),
    heading(t('experiments.foldersOf', { name: experiment.name })),
    attempts > 0 ? el('p', {}, t('experiments.progress', { done, total: attempts })) : null,
    folders.length === 0
      ? muted(t('experiments.noFolders'))
      : el(
          'section',
          { 'aria-label': t('experiments.howToWork') },
          el('p', {}, t('experiments.workNote')),
          el(
            'p',
            {},
            `${t('experiments.openCount', { count: folders.length })} ${t('experiments.foldersBlock')}`
          ),
          muted(t('experiments.where')),
          table(
            t('experiments.setups'),
            [t('experiments.setup'), t('experiments.howTo')],
            used.map(({ name, setup }) => [name, prose(setup)])
          ),
          muted(t('experiments.runtimeNote')),
          muted(t('experiments.amountNote'))
        ),
    el(
      'div',
      { class: 'actions' },
      folders.length > 0 ? button('copy-list', t('experiments.copyList'), copyList) : null,
      canOpen ? button('open-folders', t('experiments.openFolders'), openFolders) : null
    ),
    folders.map((folder) => folderSection(folder, context)),
    folders.some(({ path }) => path !== null)
      ? el(
          'section',
          { class: 'stage', 'aria-label': t('experiments.takeResults') },
          muted(t('experiments.takeNote')),
          button('take-results', t('experiments.takeResults'), take)
        )
      : null
  ]
    .flat()
    .filter(Boolean)
}

/** Says nothing about the case but its task, so it can go to the agent as it is. */
export function folderList({ folders, arms }, { t, wholeTask }) {
  return folders
    .filter(({ path }) => path !== null)
    .map(({ workspaceId, path, arm, number, task }) => {
      const setup = arms.find(({ id }) => id === arm)
      return [
        t('experiments.attempt', { number, setup: setup?.name ?? arm }),
        `${t('experiments.folder')}: ${path}`,
        `${t('experiments.howTo')}: ${setup?.setup ?? ''}`,
        `${t('experiments.task')}: ${wholeTask(workspaceId) ?? task}`
      ].join('\n')
    })
    .join('\n\n---\n\n')
}
