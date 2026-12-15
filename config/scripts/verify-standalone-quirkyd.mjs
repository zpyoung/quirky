import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  QUIRKYD_STANDALONE_FILENAME,
  quirkydStandaloneMachOs
} from '../../src/shared/quirkyd-artifacts.ts'
import { QUIRKYD_PROFILE_PREFLIGHT_FLAG } from '../../src/shared/quirkyd-profile-preflight.ts'
import { standaloneServerTarget } from './server-build-target.mjs'

const target = standaloneServerTarget()
const isolated = mkdtempSync(join(tmpdir(), 'quirkyd-quarantine-'))
const slot = join(isolated, 'quirkyd')
const run = (command, args, options) =>
  execFileSync(command, args, { stdio: 'inherit', ...options })

try {
  run('tar', ['-xzf', `dist/quirkyd-${target}.tar.gz`, '-C', isolated])
  const timestamp = Math.floor(Date.now() / 1000).toString(16)
  run('xattr', ['-r', '-w', 'com.apple.quarantine', `0083;${timestamp};Safari;`, slot])
  for (const filename of quirkydStandaloneMachOs(target)) {
    const path = join(slot, filename)
    run('codesign', ['-dvv', '--entitlements', '-', path])
    run('codesign', ['--verify', '--strict', '--check-notarization', path])
    // spctl's exec assessment expects an app bundle, not a bare Mach-O or a loadable .node.
    // Keep its output alongside strict signature + ticket validation and the actual quarantined exec.
    const assessment = assessQuarantinedMachO(path)
    if (assessment) {
      console.log(assessment)
    }
  }
  run(join(slot, QUIRKYD_STANDALONE_FILENAME), [QUIRKYD_PROFILE_PREFLIGHT_FLAG, randomUUID()], {
    cwd: isolated,
    env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
  })
  run(
    process.execPath,
    [
      'config/scripts/runtime-serve-terminal-smoke.mjs',
      '--target',
      'quirkyd-standalone',
      '--standalone-cli-launch'
    ],
    {
      env: { ...process.env, QUIRKY_SMOKE_STANDALONE_DIR: slot }
    }
  )
} finally {
  rmSync(isolated, { recursive: true, force: true })
}

function assessQuarantinedMachO(path) {
  try {
    return execFileSync('spctl', ['-a', '-t', 'exec', '-vv', path], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } catch (error) {
    const detail = String(error.stderr ?? '')
    if (!/does not seem to be an app/i.test(detail)) {
      throw error
    }
    return detail.trim()
  }
}
