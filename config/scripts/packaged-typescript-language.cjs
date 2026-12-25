const { readdirSync } = require('node:fs')
const { join } = require('node:path')

// Mirrors TYPESCRIPT_LANGUAGE_DIRECTORY in src/shared/quirkyd-artifacts.ts, which a test pins.
const DIRECTORY = 'typescript-language'
const LICENSES = ['LICENSE.txt', 'ThirdPartyNoticeText.txt']

// Why outside Resources/node_modules: packaging removes every .d.ts there, and the compiler needs its own.
const typescriptLanguageExtraResources = [
  {
    from: 'node_modules/typescript-api/lib',
    to: DIRECTORY,
    filter: ['typescript.js', 'lib*.d.ts']
  },
  { from: 'node_modules/typescript-api', to: DIRECTORY, filter: LICENSES }
]

/** Without these, language navigation answers `server_missing` in the shipped app only. */
function assertPackagedTypescriptLanguage(resourcesDir) {
  const shipped = readdirSync(join(resourcesDir, DIRECTORY))
  const missing = [
    'typescript.js',
    'lib.d.ts',
    'lib.esnext.d.ts',
    'lib.dom.d.ts',
    ...LICENSES
  ].filter((name) => !shipped.includes(name))
  if (missing.length > 0) {
    throw new Error(`[packaged-typescript-language] missing ${missing.join(', ')}`)
  }
}

module.exports = { assertPackagedTypescriptLanguage, typescriptLanguageExtraResources }
