import { invoke } from '@quirky/plugin-sdk/panel'
import { ORIGIN_PROBLEMS } from './capture-description.js'
import { inAnyCheckout, pickFile } from './file-choosing.js'
import { isFile } from './file-description.js'
import { healthProblem } from './health-description.js'
import { refusalMessage } from './refusal-messages.js'

const MAX_CHECKED = 50

/** Only the owning host knows about a file, and only its plugin about a record. */
const isChecked = ({ entry }) => isFile(entry) || entry.source.kind === 'record'

/** What was found out about the sources in the rows, and what can be done with them. */
export function createSourceChecks(panel, { render, ask }) {
  const { t, state, say, change } = panel
  /** The answers since the panel was opened or refreshed. A paired device only gets the state. */
  const states = new Map()
  /** The rows that don't have to be asked about again until then. */
  let asked = new Set()
  /** One at a time, so a check of the whole project and one of these rows never compete. */
  let running = Promise.resolve()

  function take(found) {
    const row = state.rows.find(({ entry }) => entry.id === found.id)
    // A row that isn't loaded yet is asked about when it is.
    if (!row) {
      return
    }
    asked.add(found.id)
    row.entry = found.entry ?? row.entry
    states.set(found.id, {
      health: found.health ?? { state: found.state, checkedAt: found.checkedAt },
      repairs: found.repairs ?? [],
      checkouts: found.checkouts ?? [],
      movedTo: found.movedTo ?? null,
      binding: row.entry.binding.revision,
      checkout: states.get(found.id)?.checkout
    })
  }

  /** Runs beside the list, which never waits for a slow disk. */
  function check(ids, more = {}) {
    const { key } = state
    const turn = asked
    const isShown = () => key === state.key && turn === asked
    ids.forEach((id) => asked.add(id))
    running = running.then(async () => {
      for (let index = 0; index < ids.length && isShown(); index += MAX_CHECKED) {
        const result = await invoke('resources.check', {
          projectKey: key,
          ids: ids.slice(index, index + MAX_CHECKED),
          ...more
        }).catch(() => null)
        if (!result?.ok || !isShown()) {
          return
        }
        result.value.states.forEach(take)
        render()
      }
    })
    return running
  }

  /** What is known about a row: the last answer, or else what an earlier check stored. */
  function stateOf({ entry, health }) {
    const known = states.get(entry.id)
    return known && known.binding === entry.binding.revision
      ? known
      : { health, repairs: [], checkouts: [], movedTo: null }
  }

  const checkoutOf = ({ checkouts, checkout }) =>
    checkouts.some(({ workspaceKey }) => workspaceKey === checkout)
      ? checkout
      : checkouts[0]?.workspaceKey

  async function open(row) {
    const { entry } = row
    const known = stateOf(row)
    const result = await change('resources.open', {
      id: entry.id,
      ...(known.health?.state === 'ambiguous' && known.checkouts.length > 0
        ? { workspaceKey: checkoutOf(known) }
        : {})
    })
    if (!result) {
      return
    }
    if (!result.ok) {
      say(refusalMessage(result.code), true)
      return
    }
    const { opened, state: found, reason } = result.value
    if (!isFile(entry)) {
      say(opened ? '' : ORIGIN_PROBLEMS[found], !opened)
      return
    }
    if (!opened || found !== 'current') {
      void check([entry.id])
    }
    const problem = opened ? '' : healthProblem({ state: found, reason }, t)
    say(problem ?? "Couldn't open this. Try again.", !opened)
  }

  /** Where the entry would point then, or null when the user chose nothing. */
  async function replacementFor({ source }, repair, { health, movedTo }) {
    if (repair === 'accept') {
      return { target: { kind: 'current', observed: health.observedRevision }, place: null }
    }
    if (repair === 'follow') {
      return { target: { kind: 'moved', path: movedTo }, place: movedTo }
    }
    if (repair === 'successor') {
      const { id, name } = health.successor
      return { target: { kind: 'successor', id }, place: name }
    }
    if (repair === 'any_checkout') {
      const { identity: _identity, name: _name, ...target } = source
      return { target: inAnyCheckout(target), place: null }
    }
    const picked = await pickFile(panel, source.item ?? 'file')
    if (!picked) {
      return null
    }
    const { target } = picked
    return {
      target: source.kind === 'project-path' ? inAnyCheckout(target) : target,
      place: target.name ?? target.path
    }
  }

  async function repair(row, chosen) {
    const { entry } = row
    if (panel.isBusy()) {
      return
    }
    say('')
    if (chosen === 'retry') {
      await check([entry.id], { retry: true })
      return
    }
    const replacement = await replacementFor(entry, chosen, stateOf(row))
    if (replacement) {
      const { reason } = stateOf(row).health
      ask(row, { ...replacement, repair: chosen, reason })
    }
  }

  return {
    /** Checks the shown rows that weren't checked since the panel was opened or refreshed. */
    refresh: () => {
      const ids = state.rows
        .filter((row) => isChecked(row) && !asked.has(row.entry.id))
        .map(({ entry }) => entry.id)
      if (ids.length > 0) {
        void check(ids)
      }
    },
    /** What is shown stays until there is a new answer. */
    forgetAll() {
      asked = new Set()
    },
    forget(id) {
      asked.delete(id)
      states.delete(id)
    },
    /** Runs `work` once nothing else is being checked. */
    afterChecks(work) {
      running = running.then(work)
      return running
    },
    take,
    actions: {
      stateOf,
      checkoutOf,
      chooseCheckout(known, workspaceKey) {
        known.checkout = workspaceKey
      },
      openSource: (row) => void open(row),
      repairSource: (row, chosen) => void repair(row, chosen)
    }
  }
}
