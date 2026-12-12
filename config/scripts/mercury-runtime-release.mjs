#!/usr/bin/env node
/**
 * CLI for the Mercury runtime release workflow. Each refusal exits 1 with a stable
 * `mercury-runtime: <code>:` line on stderr.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ArchiveError } from './mercury-runtime-archive.mjs'
import {
  DEFAULT_PIN_PATH,
  MANIFEST,
  MercuryRuntimeError,
  assertTrustedRun,
  check,
  checkSigned,
  fail,
  packageSigned,
  parseJson,
  planStage,
  readPin,
  validateUnsigned
} from './mercury-runtime-artifact.mjs'
import { verifySigned } from './mercury-runtime-signature.mjs'

function option(args, name, fallback) {
  const index = args.indexOf(name)
  if (index === -1) {
    return fallback
  }
  const value = args[index + 1]
  args.splice(index, 2)
  return value
}

function runCli(argv) {
  const args = [...argv]
  const command = args.shift()
  const pin = readPin(option(args, '--pin', DEFAULT_PIN_PATH))
  switch (command) {
    case 'pin': {
      const lines = {
        fork_repository: pin.fork.repository,
        fork_sha: pin.fork.sha,
        reviewed_branches: pin.fork.reviewedBranches.join(' '),
        entrypoint: pin.entrypoint,
        binary: pin.binary,
        identifier: pin.identifier,
        team_id: pin.teamId
      }
      for (const [key, value] of Object.entries(lines)) {
        process.stdout.write(`${key}=${value}\n`)
      }
      return
    }
    case 'assert-trusted-run':
      assertTrustedRun(process.env)
      return
    case 'validate-unsigned': {
      const { build } = validateUnsigned(resolve(args[0]), pin)
      process.stdout.write(
        `${JSON.stringify({ version: build.version, fork: build.fork, binary: build.binary })}\n`
      )
      return
    }
    case 'package': {
      const [unsignedDir, signedBinaryPath, notarizationPath, outDir] = args
      const unsigned = validateUnsigned(resolve(unsignedDir), pin)
      const env = process.env
      const { archive, manifest } = packageSigned({
        unsigned,
        signedBinary: readFileSync(signedBinaryPath),
        notarization: parseJson(readFileSync(notarizationPath, 'utf8'), 'notarization result'),
        pin,
        provenance: {
          repository: env.GITHUB_REPOSITORY,
          sha: env.GITHUB_SHA,
          ref: env.GITHUB_REF,
          workflow: env.GITHUB_WORKFLOW_REF,
          runId: env.GITHUB_RUN_ID,
          runAttempt: env.GITHUB_RUN_ATTEMPT,
          unsignedArtifactDigest: env.MERCURY_UNSIGNED_ARTIFACT_DIGEST || null
        }
      })
      writeFileSync(join(outDir, manifest.archive.name), archive)
      writeFileSync(join(outDir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
      process.stdout.write(`${manifest.archive.name} sha256=${manifest.archive.sha256}\n`)
      return
    }
    case 'check':
      checkSigned(resolve(args[0]), pin)
      return
    case 'verify': {
      const manifest = verifySigned(resolve(args[0]), pin)
      process.stdout.write(`verified ${manifest.archive.name} binary=${manifest.binary.sha256}\n`)
      return
    }
    case 'extract': {
      const [dir, member, destination] = args
      const entry = checkSigned(resolve(dir), pin).members.get(member)
      check(entry !== undefined, 'missing-file', `${member} is not in the archive`)
      writeFileSync(destination, entry.data, { mode: entry.executable ? 0o755 : 0o644, flag: 'wx' })
      return
    }
    case 'stage-plan': {
      const plan = planStage(
        resolve(args[0]),
        pin,
        parseJson(readFileSync(args[1], 'utf8'), 'release list')
      )
      process.stdout.write(
        `tag=${plan.tag}\nstate=${plan.state}\nassets=${[...plan.assets.keys()].join(' ')}\n`
      )
      return
    }
    default:
      fail('usage', `unknown command ${command}`)
  }
}

try {
  runCli(process.argv.slice(2))
} catch (error) {
  if (error instanceof MercuryRuntimeError || error instanceof ArchiveError) {
    process.stderr.write(`mercury-runtime: ${error.code}: ${error.message}\n`)
    process.exit(1)
  }
  throw error
}
