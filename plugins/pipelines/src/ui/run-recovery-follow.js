import { pickRecoveryLocale } from './run-recovery-locales.js'
import { recoveryOutcomeText, renderRunRecovery } from './run-recovery-view.js'

const RECOVERY_FOLLOW_MS = 10_000

const sameRecovery = (one, other) =>
  JSON.stringify([one?.revision, one?.status, one?.items]) ===
  JSON.stringify([other?.revision, other?.status, other?.items])

/** A denied read means the project was taken away, so nothing about its run may stay on screen. */
export function isAccessLost(error) {
  return String(error instanceof Error ? error.message : error).includes('scope_denied')
}

/**
 * Keeps the open run's recovery state current while someone can see it. What was last read stays
 * up when a read fails, marked as out of date and with nothing to press.
 */
export function followRunRecovery(panel) {
  const { el, lang, root, invoke, isOpen, isBusy, reload, onLost } = panel
  const text = pickRecoveryLocale(lang)
  let open = null
  let timer
  let pass

  function sections() {
    return renderRunRecovery(
      {
        el,
        lang,
        stageName: open.stageName,
        workspaceName: panel.workspaceName,
        isBusy: isBusy(),
        onAct: (...args) => void act(...args)
      },
      open
    )
  }

  /** Redraws around the button someone is on. One that has gone leaves them at the outcome. */
  function keepFocus(draw) {
    const focused = document.activeElement?.closest?.('[data-recovery]')?.dataset.recovery
    const wanted = focused ?? open?.pressed
    draw()
    if (!wanted || (document.activeElement && document.activeElement !== document.body)) {
      return
    }
    const same = [...root.querySelectorAll('[data-recovery]')].find(
      (node) => node.dataset.recovery === wanted && !node.disabled
    )
    ;(same ?? root.querySelector('.run-recovery-notice'))?.focus()
  }

  /** Redraws the controls outside this section too, which wait on the same state. */
  function redrawPanel() {
    if (isOpen()) {
      keepFocus(panel.render)
    }
  }

  /** Leaves an unchanged section alone, so nothing is read out again. */
  function redraw() {
    const slot = root.querySelector('.run-recovery')
    const next = sections()
    if (slot && slot.textContent !== next.map(({ textContent }) => textContent).join('')) {
      keepFocus(() => slot.replaceChildren(...next))
    }
  }

  function schedule() {
    clearTimeout(timer)
    if (open?.recovery) {
      timer = setTimeout(() => void follow(), RECOVERY_FOLLOW_MS)
    }
  }

  function clear() {
    clearTimeout(timer)
    pass = null
    open = null
  }

  /** Takes the state that came with the run's own detail. */
  function accept({ projectKey, runId, recovery, stageName, stopBlock }) {
    const isSame = open?.runId === runId && open.projectKey === projectKey
    pass = null
    open = {
      notice: '',
      isActing: false,
      pressed: null,
      ...(isSame ? open : {}),
      projectKey,
      runId,
      recovery: recovery ?? null,
      stageName,
      stopBlock,
      readAt: Date.now(),
      staleSince: null
    }
    schedule()
  }

  function markStale() {
    if (open?.recovery) {
      open.staleSince = open.readAt
      schedule()
    }
  }

  async function follow() {
    clearTimeout(timer)
    if (!open?.recovery || document.hidden || !root.isConnected) {
      return
    }
    if (!isOpen() || open.isActing || isBusy()) {
      schedule()
      return
    }
    const current = (pass = Symbol('pass'))
    const { projectKey, runId, recovery, staleSince } = open
    try {
      const read = await invoke('panel.read', { projectKey, view: 'run-recovery', runId })
      if (current !== pass) {
        return
      }
      if (!read.recovery || !sameRecovery(read.recovery, recovery)) {
        await reload(runId)
        return
      }
      Object.assign(open, { recovery: read.recovery, readAt: Date.now(), staleSince: null })
      if (staleSince === null) {
        redraw()
      } else {
        redrawPanel()
      }
    } catch (error) {
      if (current !== pass) {
        return
      }
      if (isAccessLost(error)) {
        onLost(text.noAccess)
        return
      }
      markStale()
      if (staleSince === null) {
        redrawPanel()
      }
    }
    schedule()
  }

  async function act(item, action) {
    if (!open || open.isActing || isBusy()) {
      return
    }
    const acting = open
    const { projectKey, runId } = acting
    pass = null
    Object.assign(acting, { isActing: true, notice: '', pressed: `${action} ${item.id}` })
    redrawPanel()
    let outcome = null
    try {
      outcome = await invoke('panel.action', {
        projectKey,
        action: 'run.recover',
        payload: { runId, itemId: item.id, version: item.version, action }
      })
    } catch {
      // Whether it ran is unknown, so only a new read can say what is true.
    }
    if (open?.runId !== runId || open.projectKey !== projectKey) {
      return
    }
    open.isActing = false
    open.notice = outcome ? recoveryOutcomeText(lang, action, outcome) : text.unheard
    if (outcome && !outcome.recovery) {
      onLost(open.notice)
      return
    }
    await reload(runId)
    if (open) {
      open.pressed = null
    }
  }

  document.addEventListener('visibilitychange', () => void follow())

  return {
    accept,
    clear,
    follow,
    keepFocus,
    markStale,
    changedText: text.changed,
    noAccessText: text.noAccess,
    /** The controls that act on what is shown, and are only as good as it is. */
    blocksControls: () => Boolean(open && (open.staleSince !== null || open.isActing)),
    /** Lets the host refuse a stop that was pressed on an older state. */
    seenRevision: () => (open?.recovery ? { expectedRevision: open.recovery.revision } : {}),
    /** Whether an item already says how a stage's launch stands, as this worker knows it. */
    explainsLaunch: () =>
      Boolean(open?.recovery?.items.some(({ subject }) => subject.kind === 'stage-launch')),
    /** What a device reads in place of Stop, when only the computer that runs the work may stop it. */
    stopElsewhere: (status) =>
      status === 'running' && open?.stopBlock ? text.stopElsewhere : null,
    render: (status) =>
      !open
        ? null
        : open.recovery
          ? el('div', { className: 'run-recovery' }, sections())
          : status === 'running'
            ? el('p', { className: 'run-wait-id', text: text.missing })
            : null
  }
}
