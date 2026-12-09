import { describe, expect, it } from 'vitest'
import { normalizeServeModeArgv } from '../main/startup/serve-mode-argv'
import { getServeOptions } from '../main/startup/serve-options'
import { BOOLEAN_FLAGS } from './args'
import { SERVE_COMMAND_SPECS } from './specs/serve'

// Why this test lives under src/cli: the Electron rewrite duplicates the CLI's serve flag list because
// the main tsconfig cannot import the CLI project, so the parity check has to run from the CLI side.
// It fails when `quirky serve` grows a flag that a direct `<binary> serve …` launch would silently drop (#12677).

// CLI flags with no `--serve-*` counterpart:
// - help: a help launch is refused outright, not translated (see serve-mode-argv's HELP_FLAGS).
// - pairing-code / environment: nothing in src/main reads them, so they ride through untouched.
// - force: overrides the CLI's own pre-exec check; a direct `<binary> serve` launch has none to override.
// - supervise: the CLI is the supervisor; a direct `<binary> serve` launch has no parent to restart it.
// - bind: only quirkyd accepts it; Electron must refuse to start rather than ignore it.
const UNTRANSLATED_FLAGS = new Set([
  'help',
  'pairing-code',
  'environment',
  'force',
  'supervise',
  'bind'
])

const serveSpec = SERVE_COMMAND_SPECS.find((spec) => spec.path.join(' ') === 'serve')
const translatedFlags = [...new Set(serveSpec?.allowedFlags ?? [])].filter(
  (flag) => !UNTRANSLATED_FLAGS.has(flag)
)

describe('serve flag parity between the CLI spec and the Electron argv rewrite', () => {
  it('has a serve spec to compare against', () => {
    expect(translatedFlags.length).toBeGreaterThan(0)
  })

  it.each([
    { args: ['serve', '--bind', '127.0.0.1'] },
    { args: ['--bind', '127.0.0.1', 'serve'] },
    { args: ['--serve', '--serve-bind=127.0.0.1'] }
  ])('rejects $args instead of starting Electron on its default bind', ({ args }) => {
    const argv = normalizeServeModeArgv(['/AppRun', ...args])
    expect(argv).toContain('--serve')
    expect(() => getServeOptions(argv)).toThrow('--bind requires quirkyd')
  })

  it.each(translatedFlags)('rewrites CLI-form --%s into the --serve-* form', (flag) => {
    const takesValue = !BOOLEAN_FLAGS.has(flag)
    const argv = takesValue
      ? ['/AppRun', 'serve', `--${flag}`, 'value']
      : ['/AppRun', 'serve', `--${flag}`]
    const expected = takesValue
      ? ['/AppRun', '--serve', `--serve-${flag}`, 'value']
      : ['/AppRun', '--serve', `--serve-${flag}`]

    expect(normalizeServeModeArgv(argv)).toEqual(expected)
    if (takesValue) {
      // The equals form is the other shape `quirky serve` accepts; normalize it to the internal shape.
      expect(normalizeServeModeArgv(['/AppRun', 'serve', `--${flag}=value`])).toEqual(expected)
    } else {
      // A boolean with an attached value is not a truthy assertion: the CLI reads these as
      // `flags.get(name) === true`, so `--no-pairing=false` must not disable pairing here either.
      // (`--json` is the one flag the CLI reads with `.has()`; erring toward the literal value is
      // the safe direction and only changes output format.)
      expect(normalizeServeModeArgv(['/AppRun', 'serve', `--${flag}=false`])).toEqual([
        '/AppRun',
        '--serve',
        `--${flag}=false`
      ])
    }
    // Idempotent: `quirky serve` spawns the app already in this shape, and the rewrite runs over it too.
    expect(normalizeServeModeArgv(expected)).toEqual(expected)
  })
})
