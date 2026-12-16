import { createHash } from 'node:crypto'
import type * as NodeFs from 'node:fs'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pruneQuirkydArtifactCache } from './quirkyd-artifact-cache-retention'
import { z } from 'zod'
import {
  NODE_RUNTIME_ASSETS,
  NODE_RUNTIME_COMPAT_ASSETS,
  pinnedNodeRuntimeAsset,
  type NodeRuntimeTarget
} from '../../shared/node-runtime-pin'
import {
  QUIRKYD_BUILD_TARGET_FILENAME,
  QUIRKYD_MOBILE_WEB_MANIFEST,
  QUIRKYD_NODE_RUNTIME_MARKER_FILENAME,
  QUIRKYD_SERVER_TARGET_FILENAME,
  QUIRKYD_TEMPLATE_MANIFEST_FILENAME,
  QUIRKYD_TEMPLATE_TARGETS_DIR,
  QUIRKYD_VERSION_FILENAME,
  quirkydArtifactFilenames,
  quirkydRipgrepArtifact,
  quirkydTemplateCommonFilenames,
  quirkydTemplateTargetFilenames
} from '../../shared/quirkyd-artifacts'
import { readQuirkydArtifactIdentity } from './quirkyd-artifact-identity'
import { QUIRKYD_ARTIFACT_VERIFICATION_RECORD_FILENAME } from './quirkyd-artifact-verification-record'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-environment'
import {
  assembleQuirkydArtifact,
  getQuirkydTemplateCandidates,
  materializeQuirkydArtifact,
  resetQuirkydArtifactMaterializationsForTests
} from './quirkyd-artifact-materializer'

const TARGET = 'linux-x64-glibc' as const
const PAGE_ASSETS = ['out/mobile-web/index.html']
const fileReads = vi.hoisted(() => ({ count: 0 }))

// Counts whole-file hash reads without changing read behavior.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      fileReads.count += 1
      return actual.createReadStream(...args)
    }
  }
})
const temporaryDirs: string[] = []

afterEach(() => {
  resetQuirkydArtifactMaterializationsForTests()
  vi.clearAllMocks()
  for (const dir of temporaryDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function write(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, contents)
}

const ManifestSchema = z
  .object({
    targets: z.record(
      z.string(),
      z.object({ files: z.record(z.string(), z.string()) }).passthrough()
    ),
    commonSha256: z.record(z.string(), z.string())
  })
  .passthrough()

function targetContents(target: NodeRuntimeTarget, filename: string): string {
  if (filename === QUIRKYD_SERVER_TARGET_FILENAME) {
    return `${target}\n`
  }
  if (filename === QUIRKYD_NODE_RUNTIME_MARKER_FILENAME) {
    return `${pinnedNodeRuntimeAsset(target).executableSha256}\n`
  }
  return `${target}:${filename}`
}

function commonContents(filename: string): string {
  if (filename === QUIRKYD_MOBILE_WEB_MANIFEST) {
    return JSON.stringify({ assets: [{ path: 'index.html' }] })
  }
  return filename === 'quirkyd.js' ? 'quirkyd-entry' : filename
}

function createTemplate(target: NodeRuntimeTarget = TARGET): {
  templateDir: string
  cacheRoot: string
} {
  const root = mkdtempSync(join(tmpdir(), 'quirkyd-artifact-template-'))
  temporaryDirs.push(root)
  const templateDir = join(root, 'template')
  const cacheRoot = join(root, 'cache')
  const commonSha256: Record<string, string> = {}
  for (const filename of quirkydTemplateCommonFilenames(PAGE_ASSETS)) {
    write(join(templateDir, filename), commonContents(filename))
    commonSha256[filename] = sha256(join(templateDir, filename))
  }
  const targetDir = join(templateDir, QUIRKYD_TEMPLATE_TARGETS_DIR, target)
  const files: Record<string, string> = {}
  for (const filename of quirkydTemplateTargetFilenames(target)) {
    write(join(targetDir, filename), targetContents(target, filename))
    files[filename] = sha256(join(targetDir, filename))
  }
  write(join(targetDir, 'agent-browser-linux-x64'), 'browser')
  write(
    join(templateDir, QUIRKYD_TEMPLATE_MANIFEST_FILENAME),
    JSON.stringify({
      schemaVersion: 3,
      commonSha256,
      targets: {
        [target]: {
          files,
          browserName: 'agent-browser-linux-x64',
          browserSha256: sha256(join(targetDir, 'agent-browser-linux-x64'))
        }
      }
    })
  )
  return { templateDir, cacheRoot }
}

function rewriteManifest(
  templateDir: string,
  change: (manifest: z.infer<typeof ManifestSchema>) => void
): void {
  const manifestPath = join(templateDir, QUIRKYD_TEMPLATE_MANIFEST_FILENAME)
  const manifest = ManifestSchema.parse(JSON.parse(readFileSync(manifestPath, 'utf8')))
  change(manifest)
  write(manifestPath, JSON.stringify(manifest))
}

describe('assembleQuirkydArtifact', () => {
  it('materializes only the requested Apple silicon slot from a template that also has Intel', async () => {
    const target = 'darwin-arm64'
    const fixture = createTemplate(target)
    const legacyTarget = 'darwin-x64'
    const legacyDir = join(fixture.templateDir, QUIRKYD_TEMPLATE_TARGETS_DIR, legacyTarget)
    const legacyFiles: Record<string, string> = {}
    for (const filename of quirkydTemplateTargetFilenames(target)) {
      const legacyFilename = filename.replace(`ripgrep/${target}/`, `ripgrep/${legacyTarget}/`)
      const path = join(legacyDir, legacyFilename)
      const contents =
        filename === QUIRKYD_SERVER_TARGET_FILENAME
          ? `${legacyTarget}\n`
          : filename === QUIRKYD_NODE_RUNTIME_MARKER_FILENAME
            ? '7281c6e841c1528b6cb17b0af38f7dde3ebf28ea2f561c11237fb843ac6d7331\n'
            : `${legacyTarget}:${filename}`
      write(path, contents)
      legacyFiles[legacyFilename] = sha256(path)
    }
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.targets[legacyTarget] = { files: legacyFiles }
    })

    const artifactDir = await assembleQuirkydArtifact({ ...fixture, target })

    expect(readFileSync(join(artifactDir, QUIRKYD_SERVER_TARGET_FILENAME), 'utf8')).toBe(
      `${target}\n`
    )
    expect(readFileSync(join(artifactDir, QUIRKYD_NODE_RUNTIME_MARKER_FILENAME), 'utf8')).toBe(
      `${NODE_RUNTIME_ASSETS[target].executableSha256}\n`
    )
    const ripgrep = quirkydRipgrepArtifact(target)
    expect(readFileSync(join(artifactDir, ripgrep), 'utf8')).toBe(`${target}:${ripgrep}`)
    expect(existsSync(join(fixture.cacheRoot, legacyTarget))).toBe(false)
  })

  it('reuses the same version from cache after retention evicts other versions', async () => {
    const fixture = createTemplate()
    const first = await assembleQuirkydArtifact({ ...fixture, target: TARGET })
    const entry = statSync(join(first, 'quirkyd.js'))
    // Older versions of the same target, used before this one.
    const older = [1, 2, 3].map((age) => {
      const dir = join(fixture.cacheRoot, TARGET, `0.0.${age}+${String(age).padStart(12, '0')}`)
      write(join(dir, 'quirkyd.js'), 'old')
      const at = new Date(Date.now() - age * 60_000)
      utimesSync(dir, at, at)
      return dir
    })
    const removed = await pruneQuirkydArtifactCache(fixture.cacheRoot, {
      inUseVersions: new Set([basename(first)])
    })

    expect(removed).toEqual([older[2]])
    const second = await assembleQuirkydArtifact({ ...fixture, target: TARGET })
    expect(second).toBe(first)
    // A verified hit: the same files, not a re-copy.
    expect(statSync(join(second, 'quirkyd.js')).ino).toBe(entry.ino)
  })

  it.skipIf(process.platform === 'win32')(
    'restores executable modes from a template copied without them',
    async () => {
      const target = 'darwin-arm64' as const
      const fixture = createTemplate(target)
      const executables = [
        quirkydRipgrepArtifact(target),
        'node_modules/node-pty/build/Release/spawn-helper'
      ]
      for (const filename of executables) {
        chmodSync(join(fixture.templateDir, QUIRKYD_TEMPLATE_TARGETS_DIR, target, filename), 0o644)
      }
      const artifactDir = await assembleQuirkydArtifact({ ...fixture, target })
      for (const filename of executables) {
        expect(statSync(join(artifactDir, filename)).mode & 0o777).toBe(0o755)
      }
    }
  )

  it('assembles the rung B compat slot against the compat runtime', async () => {
    const target = 'linux-x64-glibc217' as const
    const fixture = createTemplate(target)
    const artifactDir = await assembleQuirkydArtifact({ ...fixture, target })

    expect(
      readFileSync(join(artifactDir, QUIRKYD_NODE_RUNTIME_MARKER_FILENAME), 'utf8').trim()
    ).toBe(NODE_RUNTIME_COMPAT_ASSETS[target].executableSha256)
    expect(
      readFileSync(join(artifactDir, 'node_modules/node-pty/build/Release/pty.node'), 'utf8')
    ).toBe(`${target}:node_modules/node-pty/build/Release/pty.node`)
    // The host-side preflight hashes it the same way, so managed quirkyd can run it.
    expect(await readQuirkydArtifactIdentity(artifactDir)).toBe(
      readFileSync(join(artifactDir, QUIRKYD_VERSION_FILENAME), 'utf8').trim()
    )
  })

  it('refuses a compat slot that names the default runtime', async () => {
    const target = 'linux-x64-glibc217' as const
    const fixture = createTemplate(target)
    const marker = join(
      fixture.templateDir,
      QUIRKYD_TEMPLATE_TARGETS_DIR,
      target,
      QUIRKYD_NODE_RUNTIME_MARKER_FILENAME
    )
    write(marker, `${NODE_RUNTIME_ASSETS['linux-x64-glibc'].executableSha256}\n`)
    rewriteManifest(fixture.templateDir, (manifest) => {
      const entry = manifest.targets[target]
      if (entry) {
        entry.files[QUIRKYD_NODE_RUNTIME_MARKER_FILENAME] = sha256(marker)
      }
    })
    await expect(assembleQuirkydArtifact({ ...fixture, target })).rejects.toThrow(
      'does not reference the pinned Node'
    )
  })

  it('assembles a complete content-addressed slot that references the pinned Node', async () => {
    const fixture = createTemplate()
    const artifactDir = await assembleQuirkydArtifact({ ...fixture, target: TARGET })

    const version = readFileSync(join(artifactDir, QUIRKYD_VERSION_FILENAME), 'utf8').trim()
    expect(version).toMatch(/^0\.1\.0\+[a-f0-9]{12}$/u)
    expect(await readQuirkydArtifactIdentity(artifactDir)).toBe(version)
    write(join(artifactDir, 'quirkyd.js'), 'changed-installed-bytes')
    expect(await readQuirkydArtifactIdentity(artifactDir)).not.toBe(version)
    expect(artifactDir).toBe(join(fixture.cacheRoot, TARGET, version))
    expect(readFileSync(join(artifactDir, QUIRKYD_SERVER_TARGET_FILENAME), 'utf8').trim()).toBe(
      TARGET
    )
    expect(
      readFileSync(join(artifactDir, QUIRKYD_NODE_RUNTIME_MARKER_FILENAME), 'utf8').trim()
    ).toBe(NODE_RUNTIME_ASSETS[TARGET].executableSha256)
    for (const filename of quirkydArtifactFilenames(TARGET, PAGE_ASSETS)) {
      expect(readFileSync(join(artifactDir, filename)).byteLength).toBeGreaterThan(0)
    }
    // A Bun-era client's selector would exit 78 on this file without a Bun runtime (R5).
    expect(() => readFileSync(join(artifactDir, QUIRKYD_BUILD_TARGET_FILENAME))).toThrow()
    expect(readFileSync(join(artifactDir, 'agent-browser-linux-x64'), 'utf8')).toBe('browser')
  })

  it('rejects a packaged native file that does not match its manifest', async () => {
    const fixture = createTemplate()
    write(
      join(
        fixture.templateDir,
        QUIRKYD_TEMPLATE_TARGETS_DIR,
        TARGET,
        'node_modules/node-pty/build/Release/pty.node'
      ),
      'corrupted'
    )

    await expect(assembleQuirkydArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'node_modules/node-pty/build/Release/pty.node checksum mismatch'
    )
  })

  it('copies the page phones load into the slot, verified like every other file', async () => {
    const fixture = createTemplate()
    const artifactDir = await assembleQuirkydArtifact({ ...fixture, target: TARGET })
    expect(readFileSync(join(artifactDir, 'out/mobile-web/index.html'), 'utf8')).toBe(
      'out/mobile-web/index.html'
    )
    expect(existsSync(join(artifactDir, QUIRKYD_MOBILE_WEB_MANIFEST))).toBe(true)

    const corrupted = createTemplate()
    write(join(corrupted.templateDir, 'out/mobile-web/index.html'), 'corrupted')
    await expect(assembleQuirkydArtifact({ ...corrupted, target: TARGET })).rejects.toThrow(
      'out/mobile-web/index.html checksum mismatch'
    )
  })

  it('refuses a template page asset name that escapes the slot', async () => {
    const fixture = createTemplate()
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.commonSha256['out/mobile-web/../../escape.js'] = sha256(
        join(fixture.templateDir, 'out/mobile-web/index.html')
      )
    })
    await expect(assembleQuirkydArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'unsafe page asset: out/mobile-web/../../escape.js'
    )
  })

  it('rejects a self-consistent target marker for a different native slot', async () => {
    const fixture = createTemplate()
    const targetPath = join(
      fixture.templateDir,
      QUIRKYD_TEMPLATE_TARGETS_DIR,
      TARGET,
      QUIRKYD_SERVER_TARGET_FILENAME
    )
    write(targetPath, 'linux-x64-musl\n')
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.targets[TARGET]!.files[QUIRKYD_SERVER_TARGET_FILENAME] = sha256(targetPath)
    })

    await expect(assembleQuirkydArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'target identity does not match'
    )
  })

  it('rejects a self-consistent runtime reference to another Node', async () => {
    const fixture = createTemplate()
    const markerPath = join(
      fixture.templateDir,
      QUIRKYD_TEMPLATE_TARGETS_DIR,
      TARGET,
      QUIRKYD_NODE_RUNTIME_MARKER_FILENAME
    )
    write(markerPath, `${'0'.repeat(64)}\n`)
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.targets[TARGET]!.files[QUIRKYD_NODE_RUNTIME_MARKER_FILENAME] = sha256(markerPath)
    })

    await expect(assembleQuirkydArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'does not reference the pinned Node'
    )
  })

  it('repairs corrupt artifacts beside the old entry and reuses the repair', async () => {
    const fixture = createTemplate()
    const first = await assembleQuirkydArtifact({ ...fixture, target: TARGET })
    write(join(first, 'quirkyd.js'), 'corrupted-cache-entry')

    const repaired = await assembleQuirkydArtifact({ ...fixture, target: TARGET })
    expect(repaired).not.toBe(first)
    expect(readFileSync(join(repaired, 'quirkyd.js'))).toEqual(
      readFileSync(join(fixture.templateDir, 'quirkyd.js'))
    )
    expect(await assembleQuirkydArtifact({ ...fixture, target: TARGET })).toBe(repaired)
    expect(readFileSync(join(first, 'quirkyd.js'), 'utf8')).toBe('corrupted-cache-entry')
  })

  it('rejects an optional browser without a matching manifest checksum', async () => {
    const fixture = createTemplate()
    rewriteManifest(fixture.templateDir, (manifest) => {
      delete manifest.targets[TARGET]?.browserSha256
    })

    await expect(assembleQuirkydArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'browserName and browserSha256'
    )
  })

  // Regression: a browser digest keyed like quirkyd.js must not replace the common digest.
  it('rejects a browser named like a required slot file', async () => {
    const fixture = createTemplate()
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.targets[TARGET]!.browserName = 'quirkyd.js'
    })

    await expect(assembleQuirkydArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'browser name collides with a slot file'
    )
  })

  it('rejects a manifest that omits a required common artifact checksum', async () => {
    const fixture = createTemplate()
    rewriteManifest(fixture.templateDir, (manifest) => {
      delete manifest.commonSha256['quirkyd.js']
    })

    await expect(assembleQuirkydArtifact({ ...fixture, target: TARGET })).rejects.toThrow(
      'manifest omits quirkyd.js'
    )
  })
})

describe('assembleQuirkydArtifact verification record', () => {
  // Every fixture file was written this instant; a later clock makes their signatures settled.
  const later = (): number => Date.now() + 60_000
  const recordPath = (cacheRoot: string): string =>
    join(cacheRoot, TARGET, QUIRKYD_ARTIFACT_VERIFICATION_RECORD_FILENAME)

  async function assembleUntilSlotRecorded(fixture: {
    templateDir: string
    cacheRoot: string
  }): Promise<string> {
    // The first call copies a fresh slot; the second hashes it once and records it.
    const first = await assembleQuirkydArtifact({
      ...fixture,
      target: TARGET,
      now: later,
      trustVerificationRecord: true
    })
    expect(
      await assembleQuirkydArtifact({
        ...fixture,
        target: TARGET,
        now: later,
        trustVerificationRecord: true
      })
    ).toBe(first)
    return first
  }

  // Regression: SSH and local serve keep hashing every launch; a forged record must not bypass it.
  it('neither reads nor writes a record unless the caller trusts it', async () => {
    const fixture = createTemplate()
    const slot = await assembleUntilSlotRecorded(fixture)
    const recorded = readFileSync(recordPath(fixture.cacheRoot), 'utf8')
    const before = fileReads.count
    expect(await assembleQuirkydArtifact({ ...fixture, target: TARGET, now: later })).toBe(slot)
    // Template pass plus the slot's own check, exactly as with no record at all.
    expect(fileReads.count - before).toBe(
      (quirkydArtifactFilenames(TARGET, PAGE_ASSETS).length + 1) * 2
    )
    rmSync(recordPath(fixture.cacheRoot))
    await assembleQuirkydArtifact({ ...fixture, target: TARGET, now: later })
    expect(existsSync(recordPath(fixture.cacheRoot))).toBe(false)
    expect(recorded.length).toBeGreaterThan(0)
  })

  it('records nothing while the files may still change under the same timestamps', async () => {
    const fixture = createTemplate()
    await assembleQuirkydArtifact({ ...fixture, target: TARGET, trustVerificationRecord: true })
    expect(existsSync(recordPath(fixture.cacheRoot))).toBe(false)
  })

  it('reuses recorded digests without reading the template or the slot again', async () => {
    const fixture = createTemplate()
    const slot = await assembleUntilSlotRecorded(fixture)
    const before = fileReads.count
    expect(
      await assembleQuirkydArtifact({
        ...fixture,
        target: TARGET,
        now: later,
        trustVerificationRecord: true
      })
    ).toBe(slot)
    expect(fileReads.count).toBe(before)
  })

  it('hashes the template once per launch when nothing is recorded', async () => {
    const fixture = createTemplate()
    const before = fileReads.count
    const slot = await assembleQuirkydArtifact({ ...fixture, target: TARGET })
    const sources = quirkydArtifactFilenames(TARGET, PAGE_ASSETS).length + 1
    // One template pass plus the copied slot's own check, where three template passes ran before.
    expect(fileReads.count - before).toBe(sources * 2)
    expect(slot).toContain(fixture.cacheRoot)
  })

  it('hashes again when a template file is rewritten in place at the same size', async () => {
    const fixture = createTemplate()
    await assembleUntilSlotRecorded(fixture)
    const templateEntry = join(fixture.templateDir, 'quirkyd.js')
    writeFileSync(templateEntry, 'quirkyd-ENTRY')

    await expect(
      assembleQuirkydArtifact({
        ...fixture,
        target: TARGET,
        now: later,
        trustVerificationRecord: true
      })
    ).rejects.toThrow('quirkyd template quirkyd.js checksum mismatch')
  })

  it('hashes again when the manifest no longer lists the recorded digest', async () => {
    const fixture = createTemplate()
    await assembleUntilSlotRecorded(fixture)
    rewriteManifest(fixture.templateDir, (manifest) => {
      manifest.commonSha256['quirkyd.js'] = 'f'.repeat(64)
    })

    await expect(
      assembleQuirkydArtifact({
        ...fixture,
        target: TARGET,
        now: later,
        trustVerificationRecord: true
      })
    ).rejects.toThrow('quirkyd template quirkyd.js checksum mismatch')
  })

  it('repairs a recorded slot whose file was rewritten in place at the same size', async () => {
    const fixture = createTemplate()
    const slot = await assembleUntilSlotRecorded(fixture)
    writeFileSync(join(slot, 'quirkyd.js'), 'quirkyd-ENTRY')

    const repaired = await assembleQuirkydArtifact({
      ...fixture,
      target: TARGET,
      now: later,
      trustVerificationRecord: true
    })
    expect(repaired).toBe(`${slot}.repair-1`)
    expect(readFileSync(join(repaired, 'quirkyd.js'), 'utf8')).toBe('quirkyd-entry')
  })

  it('ignores an unreadable record and hashes as before', async () => {
    const fixture = createTemplate()
    const slot = await assembleUntilSlotRecorded(fixture)
    writeFileSync(recordPath(fixture.cacheRoot), '{"version":1,')

    expect(
      await assembleQuirkydArtifact({
        ...fixture,
        target: TARGET,
        now: later,
        trustVerificationRecord: true
      })
    ).toBe(slot)
  })
})

describe('materializeQuirkydArtifact cancellation', () => {
  it('detaches a cancelled caller without cancelling the shared cache fill', async () => {
    const fixture = createTemplate()
    const first = new AbortController()
    const one = materializeQuirkydArtifact(TARGET, { ...fixture, signal: first.signal })
    const two = materializeQuirkydArtifact(TARGET, fixture)
    first.abort(new Error('first cancelled'))
    await expect(one).rejects.toThrow('first cancelled')
    const artifact = await two
    expect(readFileSync(join(artifact, 'quirkyd.js'), 'utf8')).toBe('quirkyd-entry')
  })

  it('refuses an already cancelled request before reading artifacts', async () => {
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(materializeQuirkydArtifact(TARGET, { signal: controller.signal })).rejects.toThrow(
      'cancelled'
    )
  })
})

describe('packaged template lookup', () => {
  const originalResourcesPath = process.resourcesPath
  const originalTemplatePath = process.env.QUIRKY_QUIRKYD_TEMPLATE_PATH
  let previousEnvironment: AppEnvironment | null = null

  afterEach(() => {
    Object.defineProperty(process, 'resourcesPath', {
      value: originalResourcesPath,
      configurable: true,
      writable: true
    })
    if (originalTemplatePath === undefined) {
      delete process.env.QUIRKY_QUIRKYD_TEMPLATE_PATH
    } else {
      process.env.QUIRKY_QUIRKYD_TEMPLATE_PATH = originalTemplatePath
    }
    if (previousEnvironment) {
      setAppEnvironment(previousEnvironment)
    }
  })

  /** An installed app: electron-builder copies out/quirkyd-template to Resources/quirkyd-template. */
  function installPackagedApp(): { resourcesDir: string; userData: string } {
    const fixture = createTemplate()
    const root = dirname(fixture.templateDir)
    const resourcesDir = join(root, 'Resources')
    mkdirSync(resourcesDir)
    renameSync(fixture.templateDir, join(resourcesDir, 'quirkyd-template'))
    const userData = join(root, 'userData')
    delete process.env.QUIRKY_QUIRKYD_TEMPLATE_PATH
    Object.defineProperty(process, 'resourcesPath', {
      value: resourcesDir,
      configurable: true,
      writable: true
    })
    previousEnvironment = hasAppEnvironment() ? getAppEnvironment() : null
    setAppEnvironment({
      getPath: () => userData,
      getAppPath: () => join(resourcesDir, 'app.asar'),
      getVersion: () => '0.0.0-test',
      isPackaged: () => true,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    return { resourcesDir, userData }
  }

  it('materializes from Resources/quirkyd-template into userData with no explicit paths', async () => {
    const { resourcesDir, userData } = installPackagedApp()

    expect(getQuirkydTemplateCandidates()[0]).toBe(join(resourcesDir, 'quirkyd-template'))
    const artifact = await materializeQuirkydArtifact(TARGET)
    expect(dirname(dirname(artifact))).toBe(join(userData, 'quirkyd-artifacts'))
    expect(readFileSync(join(artifact, 'quirkyd.js'), 'utf8')).toBe('quirkyd-entry')
  })

  it('reports a build that shipped no template, which relays treat as a legacy fallback', async () => {
    const { resourcesDir } = installPackagedApp()
    rmSync(join(resourcesDir, 'quirkyd-template'), { recursive: true })

    await expect(materializeQuirkydArtifact(TARGET)).rejects.toThrow(
      'The packaged quirkyd deployment template is missing'
    )
  })
})
