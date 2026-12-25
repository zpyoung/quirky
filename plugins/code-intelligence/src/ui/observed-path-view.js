import { textOf } from './item-wording.js'
import {
  attemptText,
  coverageLines,
  evidenceText,
  failureText,
  runName,
  spanWords,
  stepWords,
  unusedFiles
} from './observation-wording.js'
import { element } from './panel-element.js'

const DIRECTIONS = { upstream: 'Used by', downstream: 'Leads to' }

const list = (rows) => element('ul', {}, ...rows)
const line = (text) => element('li', {}, text)

/** The recorded path as text: everything the marks on the tree say, and what they can't. */
export function createObservedPathView(root, { t, evidence, more, close }) {
  const button = (text, click, label = null) =>
    element('button', { type: 'button', class: 'quiet', 'aria-label': label, click }, text)

  const part = (title, rows) => (rows.length > 0 ? [element('h3', {}, t(title)), list(rows)] : [])

  function row(name, words, ...rest) {
    return element(
      'li',
      {},
      element('span', { class: 'name' }, name),
      element('span', { class: 'about' }, words.join(' · ')),
      ...rest
    )
  }

  function stepRow(step, path) {
    const { direction, observation } = step
    const site = direction === 'upstream' ? step.from : step.to
    const { name } = textOf(
      { kind: 'step', step: { effects: [], candidates: [], ...step, site } },
      t
    )
    const spans = element('div', { class: 'about', role: 'status' })
    const words = [
      ...(site ? [site.path] : []),
      ...(direction in DIRECTIONS ? [t(DIRECTIONS[direction])] : []),
      ...stepWords(step, path, t)
    ]
    const show = async () => {
      const read = await evidence(observation.spans)
      spans.replaceChildren(
        ...(read ?? []).map((one) => element('p', {}, evidenceText(one, path, t)))
      )
    }
    const rest =
      observation.spans.length > 0
        ? [
            button(t('Show evidence'), () => void show(), t('Show evidence for {name}', { name })),
            spans
          ]
        : []
    const node = row(name, words, ...rest)
    node.dataset.observed = observation.status
    return node
  }

  function spanRow(span, path) {
    const { symbol, path: file } = span.match.place ?? {}
    const name = path.nameOf(span.id)
    return row(file ? `${name}: ${symbol ?? file}` : name, spanWords(span, path, t))
  }

  function provenance({ run }, { generationId }) {
    const { binding, pipelineAttempt } = run
    const { build, environment } = binding
    return [
      t('Run {run} in {environment}, build {build}.', {
        run: runName(binding),
        environment,
        build: build.digest.slice(0, 7)
      }),
      t('It was imported and describes only that build, not what runs now.'),
      ...(pipelineAttempt
        ? [t('Said to be attempt {attempt} of {stageId} in Pipeline run {runId}.', pipelineAttempt)]
        : []),
      ...(generationId
        ? [
            build.kind === 'commit'
              ? t('Drawn from the index of commit {commit}.', { commit: build.digest.slice(0, 7) })
              : t('Drawn from the index of the files that the run names.')
          ]
        : [])
    ].join(' ')
  }

  return {
    clear() {
      root.hidden = true
      root.removeAttribute('aria-busy')
      root.replaceChildren()
    },
    busy(is) {
      if (is) {
        root.setAttribute('aria-busy', 'true')
      } else {
        root.removeAttribute('aria-busy')
      }
    },
    render(path) {
      const { asked, answer, steps, spans, files, name } = path
      root.hidden = false
      root.replaceChildren(
        element('h2', { tabindex: '-1' }, t('Recorded path from {name}', { name })),
        element('p', { class: 'hint' }, provenance(answer, asked)),
        element(
          'p',
          {},
          t(
            'A step without a span may still have run. A recorded step says that its function ran, not which call started it.'
          )
        ),
        list([...coverageLines(answer, t), ...unusedFiles(answer.files, files, t)].map(line)),
        ...part(
          'Steps',
          [...steps.values()].map((step) => stepRow(step, path))
        ),
        ...part(
          'Spans',
          [...spans.values()].map((span) => spanRow(span, path))
        ),
        ...part(
          'Attempts',
          answer.attempts.map((one) => line(attemptText(one, path, t)))
        ),
        ...part(
          'Failures',
          answer.failures.map((one) => line(failureText(one, path, t)))
        ),
        element(
          'div',
          { class: 'actions' },
          path.cursor ? button(t('Load more spans'), more) : null,
          button(t('Close recorded path'), close)
        )
      )
    }
  }
}
