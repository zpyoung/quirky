import { t, button, element, group, heading, meta, note, words } from './controls.js'

// Refresh just the actions. Replacing the entire detail view would discard focus,
// draft text and the open work-start confirmation while a job runs.
export function issueAutomation({ call, id, reviewer, go, save }) {
  const region = element('div', { 'aria-live': 'polite' })
  let last = ''
  function show(run) {
    const offer = run.offer?.status === 'open' ? run.offer : null
    const wait = reviewer && offer?.kind === 'wait'
    return element(
      'article',
      {},
      heading(run.workflowName),
      meta(words(run.state), run.cursorStepId, offer && t('Needs review')),
      offer?.plan && note(offer.plan.summary),
      group(
        'actions',
        button(t('Inspect run'), () => go('Run', run.id)),
        wait &&
          button(
            t('Approve'),
            () => save('workflow.runs.approve', { offerId: offer.id }),
            'primary'
          ),
        wait &&
          button(t('Dismiss'), () =>
            save('workflow.runs.dismiss', { runId: run.id, offerId: offer.id })
          )
      )
    )
  }
  async function refresh() {
    if (!region.isConnected) {
      return
    }
    try {
      const { runs, beforeRunId } = await call('workflow.runs.list', {
        issue: id,
        states: ['held', 'advancing', 'pending', 'queued', 'launching', 'active', 'waiting'],
        limit: 5
      })
      const key = JSON.stringify(runs)
      if (region.isConnected && key !== last) {
        region.replaceChildren(...runs.map(show))
        if (beforeRunId) {
          region.append(button(t('Automation history'), () => go('Runs')))
        }
        last = key
      }
    } catch {
      // Do not keep an approval control from a failed or revoked request.
      last = ''
      region.replaceChildren(note(t('Could not refresh workflow status.')))
    }
    if (region.isConnected) {
      setTimeout(refresh, 5000)
    }
  }
  return { region, refresh }
}
