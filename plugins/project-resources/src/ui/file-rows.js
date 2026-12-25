import { invoke } from '@quirky/plugin-sdk/panel'
import { ORIGIN_PROBLEMS } from './capture-description.js'
import { inAnyCheckout, pickFile } from './file-choosing.js'
import { fileProblem, isFile } from './file-description.js'
import { refusalMessage } from './refusal-messages.js'

const MAX_CHECKED = 50

/** What the owning host says about the saved files in the rows, and what can be done with them. */
export function createFileRows(panel, render) {
  const { state, say, change, read } = panel
  const states = new Map()
  let turn = 0

  /** Runs beside the list, which never waits for a slow disk. */
  async function check(ids) {
    const at = turn
    const { key } = state
    for (let index = 0; index < ids.length; index += MAX_CHECKED) {
      const result = await invoke('resources.check', {
        projectKey: key,
        ids: ids.slice(index, index + MAX_CHECKED)
      }).catch(() => null)
      if (!result?.ok || at !== turn || key !== state.key) {
        return
      }
      for (const found of result.value.states) {
        states.set(found.id, { ...found, checkout: states.get(found.id)?.checkout })
      }
      render()
    }
  }

  async function open({ entry }) {
    const known = states.get(entry.id)
    const result = await change('resources.open', {
      id: entry.id,
      ...(known?.state === 'ambiguous' ? { workspaceKey: checkoutOf(known) } : {})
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
    if (!opened || found !== 'available') {
      void check([entry.id])
    }
    const problem = opened ? '' : fileProblem({ state: found, reason })
    say(problem ?? "Couldn't open this. Try again.", !opened)
  }

  const checkoutOf = ({ checkouts, checkout }) =>
    checkouts.some(({ workspaceKey }) => workspaceKey === checkout)
      ? checkout
      : checkouts[0]?.workspaceKey

  /** Where the entry should point now, or null when the user chose nothing. */
  async function replacementFor({ source }, { repair, lines }) {
    if (repair === 'choose') {
      const picked = await pickFile(panel, source.item ?? 'file')
      return (
        picked && (source.kind === 'project-path' ? inAnyCheckout(picked.target) : picked.target)
      )
    }
    const { identity: _identity, name: _name, lines: saved, ...target } = source
    if (repair === 'any_checkout') {
      return inAnyCheckout({ ...target, ...(saved ? { lines: saved } : {}) })
    }
    return { ...target, ...(lines ? { lines } : {}) }
  }

  async function repair({ entry }) {
    const known = states.get(entry.id)
    if (panel.isBusy() || !known?.repair) {
      return
    }
    say('')
    if (known.repair === 'retry') {
      await check([entry.id])
      return
    }
    const target = await replacementFor(entry, known)
    const result =
      target &&
      (await change('resources.relink', {
        operationId: crypto.randomUUID(),
        id: entry.id,
        expectedRevision: entry.revision,
        target
      }))
    if (!result) {
      return
    }
    if (result.ok) {
      states.delete(entry.id)
    }
    if (!(await read())) {
      return
    }
    if (result.ok) {
      say('Updated.')
    } else if (result.code === 'revision_conflict') {
      say('This changed somewhere else. Check it and try again.', true)
    } else {
      say(refusalMessage(result.code), true)
    }
  }

  return {
    /** Checks the shown files. A longer list only checks the rows it added. */
    refresh({ append }) {
      if (!append) {
        turn += 1
      }
      const ids = state.rows
        .filter(({ entry }) => isFile(entry) && !(append && states.has(entry.id)))
        .map(({ entry }) => entry.id)
      void check(ids)
    },
    actions: {
      stateOf: ({ entry }) => states.get(entry.id) ?? null,
      checkoutOf,
      chooseCheckout(known, workspaceKey) {
        known.checkout = workspaceKey
      },
      openSource: (row) => void open(row),
      repairFile: (row) => void repair(row)
    }
  }
}
