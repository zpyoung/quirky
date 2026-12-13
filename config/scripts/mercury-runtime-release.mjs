#!/usr/bin/env node
/**
 * CLI for the Mercury runtime release workflow. Each refusal exits 1 with a stable
 * `mercury-runtime: <code>:` line on stderr.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ArchiveError } from './mercury-runtime-archive.mjs'
import {
  DEFAULT_PIN_PATH,
  MANIFEST,
  MercuryRuntimeError,
  check,
  checkSigned,
  fail,
  packageSigned,
  parseJson,
  readPin
} from './mercury-runtime-artifact.mjs'
import {
  SIGNING_REQUEST_PATH,
  assertProtectedEnvironment,
  assertRollbackRetained,
  assertRollbackState,
  assertTrustedRun,
  authorizeArtifact,
  parseSigningRequest,
  requestFor
} from './mercury-runtime-authorization.mjs'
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

function readRequest(pin) {
  check(existsSync(SIGNING_REQUEST_PATH), 'request-missing', `${SIGNING_REQUEST_PATH} is missing`)
  return parseSigningRequest(readFileSync(SIGNING_REQUEST_PATH, 'utf8'), pin)
}

function readJsonFile(path, what) {
  return parseJson(readFileSync(path, 'utf8'), what)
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
        team_id: pin.teamId,
        rollback_kind: pin.rollback.kind,
        rollback_tag: pin.rollback.tag ?? ''
      }
      for (const [key, value] of Object.entries(lines)) {
        process.stdout.write(`${key}=${value}\n`)
      }
      return
    }
    case 'authorize-run': {
      const changed = readFileSync(args[0], 'utf8').split('\n').filter(Boolean)
      assertTrustedRun(process.env, changed)
      readRequest(pin)
      return
    }
    case 'assert-protected-environment':
      assertProtectedEnvironment(
        readJsonFile(args[0], 'environment'),
        readJsonFile(args[1], 'branch policies')
      )
      return
    case 'authorize-artifact': {
      const { build } = authorizeArtifact(resolve(args[0]), pin, readRequest(pin))
      process.stdout.write(`authorized ${build.version} from ${build.fork.sha}\n`)
      return
    }
    case 'request-for':
      process.stdout.write(`${JSON.stringify(requestFor(resolve(args[0]), pin), null, 2)}\n`)
      return
    case 'package': {
      const [unsignedDir, signedBinaryPath, notarizationPath, outDir] = args
      const unsigned = authorizeArtifact(resolve(unsignedDir), pin, readRequest(pin))
      const env = process.env
      const { archive, manifest } = packageSigned({
        unsigned,
        signedBinary: readFileSync(signedBinaryPath),
        notarization: readJsonFile(notarizationPath, 'notarization result'),
        pin,
        provenance: {
          repository: env.GITHUB_REPOSITORY,
          sha: env.GITHUB_SHA,
          ref: env.GITHUB_REF,
          event: env.GITHUB_EVENT_NAME,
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
      writeFileSync(destination, entry.data, {
        mode: entry.executable ? 0o755 : 0o644,
        flag: 'wx'
      })
      return
    }
    case 'rollback-state': {
      const target = assertRollbackState(pin.rollback, readJsonFile(args[0], 'fork releases'))
      process.stdout.write(target ? `rollback ${target.tag_name}\n` : 'first qualification\n')
      return
    }
    case 'check-rollback':
      check(pin.rollback.kind === 'release', 'usage', 'the pin names no rollback release')
      assertRollbackRetained(resolve(args[0]), pin.rollback)
      return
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
