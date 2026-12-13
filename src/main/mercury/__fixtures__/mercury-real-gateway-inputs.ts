// The inputs a real-gateway run is held to: the pin file CI names for the fetched build, its build
// record, the M01 scale baseline, and a stand-in for the signed manifest it lacks.

import { readFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import type { MercuryManifest } from '../mercury-runtime-release'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const PIN_FOLDER = join(REPO, 'tests/tools/mercury-real-owner')
const BUILD_PIN = z.object({
  generation: z.string(),
  repository: z.string(),
  forkSha: z.string(),
  archive: z.object({ name: z.string(), sha256: z.string() }),
  binary: z.object({ name: z.string(), sha256: z.string() })
})
export type MercuryGatewayBuildPin = z.infer<typeof BUILD_PIN>
export const PIN = BUILD_PIN.extend({
  // what Quirky must conclude about this build: which refusals it lacks, what readiness offers
  expect: z.object({
    missingRefusals: z.array(z.string()),
    // declared, so a build meant to prove the manager lifecycle can't silently skip it
    managerLifecycle: z.boolean(),
    runtimeCapabilities: z.array(z.string()),
    mcpSessionBinding: z.boolean(),
    spendBudgetMode: z.enum(['off', 'hard']).nullable()
  })
}).parse(pinFile(process.env.MERCURY_REAL_GATEWAY_PIN ?? 'qualified-unsigned-gateway.json'))

/** Another pin in the folder, for an older build a suite runs beside the one CI names. */
export function readGatewayBuildPin(name: string): MercuryGatewayBuildPin {
  return BUILD_PIN.parse(pinFile(name))
}

function pinFile(name: string): unknown {
  return JSON.parse(readFileSync(join(PIN_FOLDER, name), 'utf8'))
}

// the build record the fetch script unpacked beside the binary and held to the pin's digest
const BUILD_RECORD = z.object({
  version: z.string(),
  wireContract: z.object({ name: z.string(), version: z.string() }),
  unsupportedCapabilities: z.array(z.string())
})
export const BASELINE = z
  .object({
    modes: z.object({
      lazy_per_profile_owners: z.object({
        cold_start_ms_median: z.number(),
        rss_mib_per_process: z.array(z.number()).min(1),
        idle: z.object({ cpu_percent_of_one_core: z.number(), process_count_max: z.number() })
      })
    })
  })
  .parse(
    JSON.parse(
      readFileSync(
        join(REPO, 'tests/tools/mercury-qualification/evidence/scale/results.json'),
        'utf8'
      )
    )
  ).modes.lazy_per_profile_owners

export async function buildRecord(binary: string): Promise<z.infer<typeof BUILD_RECORD>> {
  return BUILD_RECORD.parse(
    JSON.parse(await readFile(join(dirname(binary), 'mercury-build.json'), 'utf8'))
  )
}

/** Stands in for the signed manifest, with the refusals the build record declares and nothing
 *  added. This build pins no release, so production never sees it. */
export async function testManifest(
  binary: string,
  pin: MercuryGatewayBuildPin = PIN
): Promise<MercuryManifest> {
  const record = await buildRecord(binary)
  const binarySize = (await stat(binary)).size
  return {
    schemaVersion: 1,
    kind: 'quirky-mercury-runtime',
    version: record.version,
    target: 'aarch64-apple-darwin',
    fork: { repository: pin.repository, sha: pin.forkSha },
    wireContract: record.wireContract,
    runtimeAuthorization: {
      contract: 'execution-policy-v1',
      required: true,
      supportedVersions: [1]
    },
    unsupportedCapabilities: record.unsupportedCapabilities,
    minimumQuirkyBuild: '2026.1212.0',
    profileSchema: { min: 1, max: 1 },
    archive: { name: pin.archive.name, sha256: pin.archive.sha256, size: 1 },
    binary: {
      path: pin.binary.name,
      sha256: pin.binary.sha256,
      size: binarySize,
      identifier: 'unsigned-ci-only',
      teamId: 'UNSIGNED00',
      hardenedRuntime: true
    },
    files: [{ path: pin.binary.name, sha256: pin.binary.sha256, size: binarySize }]
  }
}
