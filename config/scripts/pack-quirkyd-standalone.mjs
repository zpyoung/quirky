import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcessSync } from '@quirky/process-host'
import {
  QUIRKYD_STANDALONE_FILENAME,
  QUIRKYD_STANDALONE_HELPERS,
  QUIRKYD_PARCEL_WATCHER_NATIVE,
  QUIRKYD_VERSION_FILENAME,
  quirkydRipgrepArtifact
} from '../../src/shared/quirkyd-artifacts.ts'
import { assertNotDarkBuild } from '../dark-build-switches.cjs'
import { computeQuirkydFullVersion } from './quirkyd-artifact-version.mjs'
import { currentTarget } from './server-build-target.mjs'
import { describeProcessFailure } from './process-failure-message.mjs'

const root = resolve(import.meta.dirname, '../..')

export async function packStandaloneQuirkyd({ target, signBinary }) {
  if (target !== 'darwin-arm64' && target !== 'darwin-x64') {
    throw new Error(`Cannot package standalone quirkyd for ${target}`)
  }
  const slot = join(root, 'out', 'quirkyd-standalone', target, 'quirkyd')
  assertNotDarkBuild([slot])
  if (signBinary) {
    for (const filename of [
      QUIRKYD_STANDALONE_FILENAME,
      ...QUIRKYD_STANDALONE_HELPERS,
      QUIRKYD_PARCEL_WATCHER_NATIVE,
      quirkydRipgrepArtifact(target)
    ]) {
      await signBinary(join(slot, filename), filename === QUIRKYD_STANDALONE_FILENAME)
    }
    const version = computeQuirkydFullVersion(slot, { target, standalone: true })
    writeFileSync(join(slot, QUIRKYD_VERSION_FILENAME), `${version}\n`)
  }
  const archive = join(root, 'dist', `quirkyd-${target}.tar.gz`)
  mkdirSync(dirname(archive), { recursive: true })
  const result = runProcessSync({
    program: 'tar',
    args: ['-czf', archive, '-C', dirname(slot), 'quirkyd'],
    env: { ...process.env, COPYFILE_DISABLE: '1' },
    timeoutMs: null
  })
  if (result.code !== 0) {
    throw new Error(`Could not archive standalone quirkyd:\n${describeProcessFailure(result)}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await packStandaloneQuirkyd({ target: currentTarget() })
}
