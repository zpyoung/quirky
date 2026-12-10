const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins')

module.exports = function withAndroidKeyboardNavigation(config) {
  return withAndroidManifest(config, (cfg) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults)
    const changes = (activity.$['android:configChanges'] ?? '').split('|').filter(Boolean)
    // Keyboards with arrow keys also change Android's navigation configuration.
    if (!changes.includes('navigation')) {
      activity.$['android:configChanges'] = [...changes, 'navigation'].join('|')
    }
    return cfg
  })
}
