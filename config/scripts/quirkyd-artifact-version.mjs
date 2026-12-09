import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  QUIRKYD_VERSION,
  quirkydArtifactFilenames,
  quirkydStandaloneArtifactFilenames
} from '../../src/shared/quirkyd-artifacts.ts'
import { readQuirkydMobileWebAssetFilenames } from './quirkyd-mobile-web-bundle.mjs'

export function computeQuirkydFullVersion(
  artifactDir,
  { target, agentBrowserFilename, standalone = false }
) {
  const hash = createHash('sha256')
  const artifactFilenames = standalone
    ? quirkydStandaloneArtifactFilenames
    : quirkydArtifactFilenames
  for (const filename of artifactFilenames(
    target,
    readQuirkydMobileWebAssetFilenames(artifactDir)
  )) {
    const artifactPath = join(artifactDir, filename)
    if (!existsSync(artifactPath)) {
      throw new Error(
        `quirkyd declares ${filename} in QUIRKYD_ARTIFACTS but never emitted it. Add the build ` +
          'step, or drop it from src/shared/quirkyd-artifacts.ts.'
      )
    }
    hash.update(readFileSync(artifactPath))
  }
  if (agentBrowserFilename && existsSync(join(artifactDir, agentBrowserFilename))) {
    hash.update(readFileSync(join(artifactDir, agentBrowserFilename)))
  }
  return `${QUIRKYD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}
