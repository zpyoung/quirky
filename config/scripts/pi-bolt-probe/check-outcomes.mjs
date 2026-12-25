export const works = () => ({ status: 'works' })
export const doesNotWork = (expected, actual) => ({ status: 'does-not-work', expected, actual })
export const unsupported = (reason) => ({ status: 'unsupported', reason })
export const skipped = (reason) => ({ status: 'skipped', reason })
export const couldNotCheck = (reason) => ({ status: 'could-not-check', reason })

/**
 * Why a check that needs `hooks` cannot pass, or null when the extension's log shows each one ran.
 * Only a hook the build's own docs leave out counts as unsupported.
 */
export function hookGap(log, hooks) {
  const missing = hooks.find(
    (name) => !log.some((entry) => entry.type === 'hook' && entry.name === name)
  )
  if (!missing) {
    return null
  }
  const loaded = log.find((entry) => entry.type === 'loaded')
  if (!loaded) {
    return doesNotWork('the test extension loads', 'it did not load')
  }
  if (!loaded.documentedNames) {
    return couldNotCheck(`${missing} never ran, and this build ships no guide to its hooks`)
  }
  return loaded.documentedNames.includes(missing)
    ? doesNotWork(`pi-bolt runs the ${missing} hook`, 'it never ran')
    : unsupported(`this build has no ${missing} hook`)
}
