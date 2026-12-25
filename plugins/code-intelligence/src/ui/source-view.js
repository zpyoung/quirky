import { element } from './panel-element.js'

const STATES = {
  changed: 'This source changed after it was indexed. Update the index to see it again.',
  missing: 'This source is no longer in the workspace.',
  offline: "Couldn't read this source. Try again.",
  unsupported: 'This source is on another computer, so it opens there and not here.',
  paired: 'Open this on the computer that has the workspace.',
  generation_unavailable: 'This index was replaced. Search again to use the current one.'
}

/** The cited lines, and the buttons that open them. The host checks each reference when it is used. */
export function createSourceView(root, { t, ask, say, back }) {
  let reads = 0
  let shown = null
  /** Puts the keyboard back where a source was opened from, or says that it can't. */
  let returnFocus = null

  const button = (text, click) => element('button', { type: 'button', click }, text)
  const explain = (reason) => t(STATES[reason] ?? STATES.offline)

  function close() {
    reads += 1
    shown = null
    returnFocus = null
    root.hidden = true
    root.replaceChildren()
  }

  async function open(reference) {
    const turn = reads
    const answer = await ask('explorer.open', { reference })
    if (turn !== reads) {
      return
    }
    say(answer?.opened ? '' : explain(answer?.reason ?? answer?.state), !answer?.opened)
  }

  function lineOf(text, at, [from, , to]) {
    const cited = at >= from && at <= to
    return element(
      'div',
      { class: cited ? 'code cited' : 'code' },
      element('span', { class: 'number', 'aria-hidden': 'true' }, String(at)),
      text === '' ? ' ' : text
    )
  }

  function render(citation, answer) {
    const { path, range } = citation
    const { excerpt, state, open: file, diff, diffSide } = answer
    root.replaceChildren(
      element('h2', {}, `${path}:${range[0]}`),
      ...(state === 'available' && !answer.reason
        ? []
        : [
            element(
              'p',
              { class: 'state' },
              explain(answer.reason in STATES ? answer.reason : state)
            )
          ]),
      ...(excerpt
        ? [
            element(
              'pre',
              { tabindex: '0', 'aria-label': t('Cited lines') },
              ...excerpt.lines.map((text, at) => lineOf(text, excerpt.firstLine + at, range))
            )
          ]
        : []),
      element(
        'div',
        { class: 'actions' },
        file ? button(t('Open file'), () => void open(file)) : null,
        diff
          ? button(
              t(diffSide === 'original' ? 'Open before' : 'Open changes'),
              () => void open(diff)
            )
          : null,
        button(t('Close source'), () => {
          const returned = returnFocus
          close()
          if (!returned?.()) {
            back()
          }
        })
      )
    )
  }

  async function show(citation, returnTo = null) {
    const turn = ++reads
    shown = citation
    returnFocus = returnTo
    const { path, contentDigest, range, generationId } = citation
    const answer = await ask('explorer.source', {
      path,
      contentDigest,
      startLine: range[0],
      endLine: Math.max(range[0], range[2]),
      // A comparison cites two versions, and only one of them is the index being explored.
      ...(generationId ? { generationId } : {})
    })
    // A click on another source answers faster than a slow read of this one.
    if (turn !== reads) {
      return
    }
    root.hidden = false
    render(
      citation,
      answer?.status === 'ok' ? answer : { state: 'offline', reason: answer?.reason ?? null }
    )
    say(
      answer?.state === 'available'
        ? t('Showing {place}', { place: `${path}:${range[0]}` })
        : (root.querySelector('.state')?.textContent ?? '')
    )
  }

  return { show, close, shown: () => shown }
}
