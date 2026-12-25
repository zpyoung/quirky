import { spawn } from 'node:child_process'
import { cp, mkdir, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { confinedCommand, programFolder } from './worker-confinement.mjs'

const CHECK_TIME_LIMIT_MS = 60_000
const REPORTER = 'check-event-reporter.mjs'
const LOADER = 'typescript-source-loader.mjs'
const NOT_LOADED = /\.(?:[cm]?ts|map)$/

/** Thrown when a check could not run, which says nothing about the worker. */
export class CheckError extends Error {}

/** Copies what a check loads, so that the work it runs learns no path of this repository. */
async function copyCheckTools(folder) {
  const zod = path.dirname(createRequire(import.meta.url).resolve('zod/package.json'))
  await Promise.all([
    ...[REPORTER, LOADER].map((name) =>
      cp(path.join(import.meta.dirname, name), path.join(folder, name))
    ),
    cp(await realpath(zod), path.join(folder, 'node_modules', 'zod'), {
      recursive: true,
      filter: (source) => path.basename(source) !== 'src' && !NOT_LOADED.test(source)
    })
  ])
}

function killGroup(child) {
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // already gone
  }
}

function readResults(text) {
  try {
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  } catch {
    throw new CheckError('the check printed something other than results')
  }
}

function runNodeTest([command, ...args], folder) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: folder,
      // The work under test runs here, so it gets no key and no path of the person running this
      env: { HOME: folder, TMPDIR: folder },
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    let printed = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      printed += chunk
    })
    const timer = setTimeout(() => killGroup(child), CHECK_TIME_LIMIT_MS)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(new CheckError(`the check could not start (${error.code})`))
    })
    child.once('close', () => {
      clearTimeout(timer)
      killGroup(child)
      resolve(printed)
    })
  })
}

/**
 * Prepares the place where finished work is judged. A check runs the worker's own code, so it is
 * confined like the worker: it reads and writes only its copy of the work, and has no network.
 *
 * @param {object} options
 * @param {string} options.root The runner's own folder.
 * @param {'sandbox-exec' | 'none'} options.confinement
 * @param {string[]} options.hidden
 */
export async function prepareScoring({ root, confinement, hidden }) {
  const folder = path.join(root, 'scoring')
  const tools = path.join(root, 'check-tools')
  await mkdir(folder)
  await copyCheckTools(tools)
  const node = await realpath(process.execPath)
  return {
    folder,
    /** Runs test files of `copy`, which must be a folder that nothing else uses. */
    async runTestFiles(copy, files) {
      const command = [
        node,
        '--import',
        pathToFileURL(path.join(tools, LOADER)).href,
        '--test',
        `--test-reporter=${path.join(tools, REPORTER)}`,
        '--test-reporter-destination=stdout',
        ...files
      ]
      const rules = {
        hidden,
        readable: [tools, programFolder(node)],
        writable: [copy],
        onlyProgram: node
      }
      return readResults(
        await runNodeTest(confinement === 'none' ? command : confinedCommand(command, rules), copy)
      )
    }
  }
}
