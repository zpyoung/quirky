import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { forkProcess } from '@quirky/process-host/fork-process'
import {
  BUN_STANDALONE_INTERPRETER_ARGS,
  isBunCompiledExecutable
} from '../../shared/bun-compiled-executable'
import {
  QUIRKYD_LANGUAGE_SERVER_ENTRY,
  TYPESCRIPT_LANGUAGE_COMPILER,
  TYPESCRIPT_LANGUAGE_DIRECTORY
} from '../../shared/quirkyd-artifacts'
import { pickAllowedEnv, RUNTIME_ENV_ALLOWLIST } from '../ai-vault/session-scanner-service-env'
import { getForkedChildEntryPath } from '../forked-child-entry-path'
import type { LanguageServerReply, LanguageServerStart } from './language-question'
import type { LanguageServerChannel } from './language-server-process'

const HEAP_MEGABYTES = 3072

/** Where this install keeps its compiler, or null when it ships none. */
export function typescriptDirectory(
  entryPath: string,
  resourcesPath: string | undefined,
  exists: (path: string) => boolean = existsSync
): string | null {
  const holdsCompiler = (directory: string) => exists(join(directory, TYPESCRIPT_LANGUAGE_COMPILER))
  const shipped = [resourcesPath, dirname(entryPath)]
    .filter((folder) => folder !== undefined)
    .map((folder) => join(folder, TYPESCRIPT_LANGUAGE_DIRECTORY))
    .find(holdsCompiler)
  if (shipped) {
    return shipped
  }
  // A development build runs inside its checkout, which has the compiler installed.
  for (let folder = dirname(entryPath); folder !== dirname(folder); folder = dirname(folder)) {
    const installed = join(folder, 'node_modules', 'typescript-api', 'lib')
    if (holdsCompiler(installed)) {
      return installed
    }
  }
  return null
}

function installation(): { modulePath: string; compilerDirectory: string } | null {
  const modulePath = getForkedChildEntryPath(QUIRKYD_LANGUAGE_SERVER_ENTRY)
  const compilerDirectory = existsSync(modulePath)
    ? typescriptDirectory(modulePath, process.resourcesPath)
    : null
  return compilerDirectory ? { modulePath, compilerDirectory } : null
}

export function languageServerInstalled(): boolean {
  return installation() !== null
}

/** Starts a server process, or returns null when this install has no compiler to run. */
export function forkLanguageServer(
  start: Pick<LanguageServerStart, 'root' | 'configuration'>
): LanguageServerChannel | null {
  const installed = installation()
  if (!installed) {
    return null
  }
  const { modulePath, compilerDirectory } = installed
  const standalone = isBunCompiledExecutable()
  const child = forkProcess({
    modulePath,
    cwd: dirname(modulePath),
    execArgv: standalone
      ? [...BUN_STANDALONE_INTERPRETER_ARGS]
      : [`--max-old-space-size=${HEAP_MEGABYTES}`],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      ...pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env),
      ...(standalone ? { BUN_BE_BUN: '1' } : { ELECTRON_RUN_AS_NODE: '1' })
    }
  })
  child.unref()
  const kill = (): void => {
    child.kill('SIGKILL')
  }
  // A server deep in a type check cannot hear the disconnect, so this host's exit takes it down.
  process.once('exit', kill)
  let exited = false
  const onExit = Promise.withResolvers<void>()
  const finish = (): void => {
    if (!exited) {
      exited = true
      process.off('exit', kill)
      onExit.resolve()
    }
  }
  child.on('error', finish)
  child.on('exit', finish)
  // The callback swallows a send that races the exit, which reports the failure.
  child.send({ type: 'start', compilerDirectory, ...start }, () => undefined)
  return {
    send: (question) => {
      child.send(question, () => undefined)
    },
    onReply: (listener) => {
      child.on('message', (reply: LanguageServerReply) => listener(reply))
    },
    exited: onExit.promise,
    kill
  }
}
