import { setup } from './setup.mjs'

// Keep the prompt outside the worker. No client request or plugin event can
// choose a source, accept an import or publish an empty profile.
export async function reviewSetup(profile, ask, show) {
  const status = await setup({ profile, action: 'status' })
  if (status.migration) {
    return status
  }
  show(status)
  const choice = await ask(
    'Quit Quirky and stop the owning server and all writers. Type preview to inspect the old tracker, empty to start without it, or press Enter to cancel. '
  )
  if (choice === 'empty') {
    if (
      (await ask(
        'An empty start prevents later import into this profile. Type start empty to confirm. '
      )) === 'start empty'
    ) {
      return setup({ profile, action: 'empty' })
    }
  } else if (choice === 'preview') {
    const preview = await setup({ profile, action: 'preview' })
    show(preview)
    const confirm = await ask(
      'Check the counts, repairs, YAML conflicts and records held for review. Type the first 12 characters of the snapshot fingerprint to import. '
    )
    if (confirm === preview.fingerprint.slice(0, 12)) {
      return setup({ profile, action: 'apply', approval: preview.approval })
    }
  }
  return { ...status, cancelled: true }
}
