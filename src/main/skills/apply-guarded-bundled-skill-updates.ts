import { createHash } from 'node:crypto'
import { lstat, opendir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type {
  GuardedSkillUpdateOffer,
  GuardedSkillUpdateResult,
  SkillCurrentBundleEntry,
  SkillFreshnessInstallation,
  SkillFreshnessInventory
} from '../../shared/skill-freshness'
import {
  replaceRegularFilePreservingEdits,
  snapshotSingleLinkFile
} from '../ipc/filesystem/replace-regular-file-preserving-edits'
import { bundledSkillUpdateRoot, loadSkillBundleManifest } from './skill-bundle-artifacts'
import {
  isOsMetadataSkillEntryName,
  SKILL_PACKAGE_OBSERVATION_LIMITS
} from './skill-package-identity'
import { skillPhysicalIdentity } from './skill-installation-topology'
import { acquireSkillInstallLock, skillInstallLockPath } from './skill-install-lock'

const MAX_BYTES = SKILL_PACKAGE_OBSERVATION_LIMITS.maximumSingleFileBytes
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** Called after SKILL.md moved aside: neither another package file nor a different root may take its place. */
async function skillDirectoryStillMatches(
  path: string,
  expectedIdentity: string
): Promise<boolean> {
  const before = await lstat(path)
  if (!before.isDirectory() || skillPhysicalIdentity(path, before) !== expectedIdentity) {
    return false
  }
  const directory = await opendir(path)
  try {
    for (let seen = 0; seen < SKILL_PACKAGE_OBSERVATION_LIMITS.maximumEntries; seen++) {
      const entry = await directory.read()
      if (!entry) {
        const current = await lstat(path)
        return current.isDirectory() && skillPhysicalIdentity(path, current) === expectedIdentity
      }
      if (!entry.isFile() || !isOsMetadataSkillEntryName(entry.name)) {
        return false
      }
    }
    return false
  } finally {
    await directory.close()
  }
}

async function applyOne(
  placement: SkillFreshnessInstallation,
  bundle: SkillCurrentBundleEntry,
  root: string,
  stateDirectory: string
): Promise<GuardedSkillUpdateResult> {
  const { name, resolvedPath, physicalIdentity, guardedFileSha256 } = placement
  const [manifestFile] = bundle.files
  if (
    !resolvedPath ||
    !physicalIdentity ||
    !guardedFileSha256 ||
    bundle.files.length !== 1 ||
    manifestFile.path !== 'SKILL.md' ||
    manifestFile.executable ||
    manifestFile.classification !== 'text'
  ) {
    return { name, status: 'unavailable' }
  }
  const file = join(resolvedPath, 'SKILL.md')
  const release = await acquireSkillInstallLock({
    path: skillInstallLockPath(stateDirectory, placement.unresolvedPath)
  })
  try {
    const supplied = await snapshotSingleLinkFile(join(root, name, 'SKILL.md'), MAX_BYTES)
    if (
      digest(supplied.bytes) !== manifestFile.exactSha256 ||
      supplied.bytes.length !== manifestFile.size
    ) {
      return { name, status: 'unavailable' }
    }
    const old = await snapshotSingleLinkFile(file, MAX_BYTES)
    if (
      digest(old.bytes) !== guardedFileSha256 ||
      (old.mode & 0o200) === 0 ||
      (old.mode & 0o111) !== 0
    ) {
      return { name, status: 'changed' }
    }
    const result = await replaceRegularFilePreservingEdits({
      path: file,
      expected: old,
      contents: supplied.bytes,
      maximumBytes: MAX_BYTES,
      recoveryParent: dirname(resolvedPath),
      recoveryPrefix: `.quirky-skill-recovery-${name}-`,
      beforePublish: () => skillDirectoryStillMatches(resolvedPath, physicalIdentity)
    })
    return {
      name,
      status: result.published ? 'updated' : 'changed',
      ...(result.recoveryDirectory ? { recoveryDirectory: result.recoveryDirectory } : {})
    }
  } finally {
    await release()
  }
}

export async function applyGuardedBundledSkillUpdates(input: {
  requested: readonly GuardedSkillUpdateOffer[]
  inventory: SkillFreshnessInventory
  stateDirectory: string
  sourceRoot?: string
  resourceRoot?: string
}): Promise<GuardedSkillUpdateResult[]> {
  const offers = new Map(input.inventory.guardedUpdates?.map(({ name, state }) => [name, state]))
  const manifest = await loadSkillBundleManifest(input.resourceRoot)
  const root = input.sourceRoot ?? bundledSkillUpdateRoot()
  const results: GuardedSkillUpdateResult[] = []
  for (const { name, state } of input.requested) {
    const placement = input.inventory.installations.find(
      (row) => row.name === name && row.topology === 'canonical-copy'
    )
    const bundle = manifest.skills.find((row) => row.name === name)
    if (
      !placement ||
      !bundle ||
      placement.currentPackageDigest !== bundle.packageDigest ||
      offers.get(name) !== state
    ) {
      results.push({ name, status: 'changed' })
      continue
    }
    try {
      results.push(await applyOne(placement, bundle, root, input.stateDirectory))
    } catch {
      results.push({ name, status: 'unavailable' })
    }
  }
  return results
}
