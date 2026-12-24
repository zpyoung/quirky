import { element, group, heading, issueRow, note, t } from './controls.js'

/** Shows filing matches while typing; stale host replies cannot replace the current draft's hints. */
export function duplicatePreview({ call, candidate, open }) {
  const node = element('div', { class: 'stack matches', 'aria-live': 'polite' })
  let generation = 0
  let timer

  function clear() {
    generation++
    clearTimeout(timer)
    node.replaceChildren()
  }

  function refresh() {
    clear()
    const { projectKey, title, location } = candidate()
    if (!projectKey || !title?.trim()) {
      return
    }
    const current = generation
    timer = setTimeout(async () => {
      try {
        const { matches } = await call(
          'similar',
          { title: title.trim(), ...(location ? { location } : {}) },
          projectKey
        )
        if (current !== generation || !node.isConnected || !matches.length) {
          return
        }
        node.replaceChildren(
          heading(t('Possible duplicates')),
          group(
            'list',
            matches.map((match) => issueRow(match.issue, (id) => open(projectKey, id)))
          )
        )
      } catch {
        if (current === generation && node.isConnected) {
          node.replaceChildren(note(t('Could not check for duplicates.')))
        }
      }
    }, 250)
  }

  return { node, refresh, clear }
}
