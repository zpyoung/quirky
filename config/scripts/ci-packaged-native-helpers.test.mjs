import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { cleanHelpers, sealHelpers, verifyHelpers } from './ci-packaged-native-helpers.mjs'

const app = 'native/computer-use-macos/.build/release/Quirky Computer Use.app'
const appExecutable = `${app}/Contents/MacOS/quirky-computer-use-macos`
const keyboard = 'native/keyboard-layout-macos/.build/release/quirky-keyboard-layout'
const sidecar = 'native/quirky-sidecar/.build/darwin-arm64/quirky-sidecar'
const terminalHost = 'native/quirky-terminal-host/.build/darwin-arm64/quirky-terminal-host'
const required = [
  appExecutable,
  keyboard,
  'native/notification-status-macos/.build/release/quirky-notification-status',
  'native/socket-owner-macos/.build/release/quirky-socket-owner',
  terminalHost
]

let root
let options

const at = (path) => join(root, path)

function write(path, content, mode = 0o755) {
  mkdirSync(dirname(at(path)), { recursive: true })
  writeFileSync(at(path), content)
  chmodSync(at(path), mode)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ci-native-helpers-'))
  options = {
    root,
    manifest: join(root, 'manifest.json'),
    // stands in for lipo and codesign, which only exist on macOS
    binaryProblem: (binary) =>
      readFileSync(binary, 'utf8').startsWith('arm64') ? null : `${binary} is not arm64`,
    signatureProblem: () => null
  }
  for (const path of required) {
    write(path, 'arm64 helper')
  }
  write(`${app}/Contents/Info.plist`, 'plist', 0o644)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('packaged native helper manifest', () => {
  it('accepts sealed helpers without the optional sidecar', () => {
    sealHelpers(options)

    expect(() => verifyHelpers(options)).not.toThrow()
  })

  it.each(required)('refuses to seal without %s', (path) => {
    rmSync(at(path))

    expect(() => sealHelpers(options)).toThrow('is missing')
    expect(existsSync(options.manifest)).toBe(false)
  })

  it('checks a sidecar that is present, and misses one that was sealed', () => {
    write(sidecar, 'x86_64 helper')
    expect(() => sealHelpers(options)).toThrow('is not arm64')

    write(sidecar, 'arm64 helper')
    sealHelpers(options)
    rmSync(at(sidecar))

    expect(() => verifyHelpers(options)).toThrow('differ from the manifest')
  })

  it.each([
    ['changed bundle content', () => write(`${app}/Contents/Info.plist`, 'edited', 0o644)],
    ['an added bundle file', () => write(`${app}/Contents/extra`, 'extra', 0o644)],
    ['changed binary content', () => write(keyboard, 'arm64 tampered')],
    ['a changed mode', () => chmodSync(at(keyboard), 0o700)],
    ['a missing manifest', () => rmSync(options.manifest)],
    ['a truncated manifest', () => writeFileSync(options.manifest, '{')]
  ])('rejects restored helpers with %s', (_label, corrupt) => {
    sealHelpers(options)
    corrupt()

    expect(() => verifyHelpers(options)).toThrow()
  })

  it('rejects a wrong architecture, a non-executable and a bad signature', () => {
    write(terminalHost, 'x86_64 helper')
    expect(() => sealHelpers(options)).toThrow('is not arm64')

    write(terminalHost, 'arm64 helper', 0o644)
    expect(() => sealHelpers(options)).toThrow('is not an executable file')

    write(terminalHost, 'arm64 helper')
    expect(() => sealHelpers({ ...options, signatureProblem: () => 'bad signature' })).toThrow(
      'bad signature'
    )
  })

  it('verifies a restore that replaced the SwiftPM release symlink with a directory', () => {
    const release = at('native/computer-use-macos/.build/release')
    const archRelease = at('native/computer-use-macos/.build/arm64-apple-macosx/release')
    mkdirSync(dirname(archRelease), { recursive: true })
    renameSync(release, archRelease)
    symlinkSync('arm64-apple-macosx/release', release)
    sealHelpers(options)

    unlinkSync(release)
    renameSync(archRelease, release)

    expect(() => verifyHelpers(options)).not.toThrow()
  })

  it.each([
    ['the release directory', 'native/computer-use-macos/.build/release'],
    ['the cached output', app],
    ['a directory inside the bundle', `${app}/Contents`]
  ])('neither inspects nor cleans outside through a link as %s', (_label, path) => {
    const outside = at('outside')
    renameSync(at(path), outside)
    symlinkSync(outside, at(path))
    const kept = join(outside, appExecutable.slice(path.length + 1))
    const inspected = []
    const binaryProblem = (binary) => {
      inspected.push(binary)
      return null
    }

    expect(() => sealHelpers({ ...options, binaryProblem })).toThrow('is a link')
    expect(inspected).toEqual([])

    cleanHelpers(options)

    expect(existsSync(kept)).toBe(true)
    expect(existsSync(at(path))).toBe(false)
  })

  it('cleans the cached outputs and nothing beside them', () => {
    const neighbor = 'native/quirky-terminal-host/.build/keep'
    write(neighbor, 'keep')
    sealHelpers(options)

    cleanHelpers(options)

    for (const path of [app, ...required]) {
      expect(existsSync(at(path))).toBe(false)
    }
    expect(existsSync(options.manifest)).toBe(false)
    expect(existsSync(at(neighbor))).toBe(true)
  })
})

it('saves exactly the paths the restore action asks for, so the cache can match', () => {
  const action = parse(
    readFileSync('.github/actions/restore-packaged-native-helpers/action.yml', 'utf8')
  )
  const workflow = parse(readFileSync('.github/workflows/macos-packaged-startup.yml', 'utf8'))
  const cacheStep = (steps, use) => steps.find((step) => step.uses?.startsWith(use))
  const restore = cacheStep(action.runs.steps, 'actions/cache/restore@')
  const save = cacheStep(workflow.jobs['packaged-startup'].steps, 'actions/cache/save@')
  expect(save.with.path).toBe(restore.with.path)
})
