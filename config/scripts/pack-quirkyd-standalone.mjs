import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  QUIRKYD_STANDALONE_FILENAME,
  QUIRKYD_VERSION_FILENAME,
  quirkydStandaloneMachOs
} from '../../src/shared/quirkyd-artifacts.ts'
import { assertNotDarkBuild } from '../dark-build-switches.cjs'
import { computeQuirkydFullVersion } from './quirkyd-artifact-version.mjs'
import { currentTarget } from './server-build-target.mjs'

const root = resolve(import.meta.dirname, '../..')
const entitlements = join(root, 'resources/build/entitlements.quirkyd.mac.plist')

function packStandaloneQuirkyd(target, notarize) {
  if (target !== 'darwin-arm64' && target !== 'darwin-x64') {
    throw new Error(`Cannot package standalone quirkyd for ${target}`)
  }
  const slot = join(root, 'out', 'quirkyd-standalone', target, 'quirkyd')
  assertNotDarkBuild([slot])
  if (notarize) {
    signStandaloneQuirkyd(slot, target)
    const version = computeQuirkydFullVersion(slot, { target, standalone: true })
    writeFileSync(join(slot, QUIRKYD_VERSION_FILENAME), `${version}\n`)
    notarizeStandaloneQuirkyd(slot)
  }
  const archive = join(root, 'dist', `quirkyd-${target}.tar.gz`)
  mkdirSync(dirname(archive), { recursive: true })
  execFileSync('tar', ['-czf', archive, '-C', dirname(slot), 'quirkyd'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    stdio: 'inherit'
  })
}

function signStandaloneQuirkyd(slot, target) {
  const identity = process.env.QUIRKYD_SIGN_IDENTITY
  const keychain = process.env.QUIRKYD_SIGN_KEYCHAIN
  if (!identity || !keychain) {
    throw new Error('Standalone quirkyd signing requires a Developer ID identity and keychain')
  }
  for (const filename of quirkydStandaloneMachOs(target)) {
    const path = join(slot, filename)
    execFileSync(
      'codesign',
      [
        '--force',
        '--sign',
        identity,
        '--keychain',
        keychain,
        '--options',
        'runtime',
        '--timestamp',
        ...(filename === QUIRKYD_STANDALONE_FILENAME ? ['--entitlements', entitlements] : []),
        path
      ],
      { stdio: 'inherit' }
    )
    execFileSync('codesign', ['--verify', '--strict', path], { stdio: 'inherit' })
  }
}

function notarizeStandaloneQuirkyd(slot) {
  const temporary = mkdtempSync(join(tmpdir(), 'quirkyd-notary-'))
  try {
    const archive = join(temporary, 'quirkyd.zip')
    execFileSync('ditto', ['-c', '-k', '--keepParent', slot, archive], { stdio: 'inherit' })
    const credentials = [
      '--keychain',
      process.env.QUIRKYD_SIGN_KEYCHAIN,
      '--keychain-profile',
      'quirkyd'
    ]
    // The notary publishes online tickets for these bare executables; tarballs cannot be stapled.
    const result = JSON.parse(
      execFileSync(
        'xcrun',
        [
          'notarytool',
          'submit',
          archive,
          ...credentials,
          '--wait',
          '--timeout',
          '75m',
          '--output-format',
          'json'
        ],
        { encoding: 'utf8' }
      )
    )
    console.log(`Standalone quirkyd notarization ${result.id}: ${result.status}`)
    if (result.status !== 'Accepted') {
      execFileSync('xcrun', ['notarytool', 'log', result.id, ...credentials], { stdio: 'inherit' })
      throw new Error(`Standalone quirkyd notarization ${result.status}`)
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

packStandaloneQuirkyd(currentTarget(), process.argv.includes('--notarize'))
