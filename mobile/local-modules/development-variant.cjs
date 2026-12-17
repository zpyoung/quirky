const VARIANT_ENV = 'QUIRKY_MOBILE_VARIANT'
const LOCAL_DEV_VARIANT = 'local-dev'
const LOCAL_DEV_SUFFIX = '.localdev'

function isLocalDevVariant(env = process.env) {
  return env[VARIANT_ENV] === LOCAL_DEV_VARIANT
}

/**
 * Turns the production Expo config into a side-by-side development client: its own app identity,
 * its own runtime version, and no update channel, so a local bundle can never reach production
 * and a production update can never reach this binary.
 */
function applyLocalDevVariant(config) {
  const next = {
    ...config,
    name: 'Quirky Local Dev',
    scheme: `${config.scheme ?? 'quirky'}-localdev`,
    runtimeVersion: LOCAL_DEV_VARIANT,
    updates: { enabled: false, checkAutomatically: 'NEVER', fallbackToCacheTimeout: 0 },
    ios: {
      ...config.ios,
      bundleIdentifier: `${config.ios?.bundleIdentifier}${LOCAL_DEV_SUFFIX}`
    },
    android: {
      ...config.android,
      package: `${config.android?.package}${LOCAL_DEV_SUFFIX}`
    }
  }
  // the production google-services.json is bound to the production package name
  delete next.android.googleServicesFile
  return next
}

module.exports = {
  VARIANT_ENV,
  LOCAL_DEV_VARIANT,
  LOCAL_DEV_SUFFIX,
  isLocalDevVariant,
  applyLocalDevVariant
}
