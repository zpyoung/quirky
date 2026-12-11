import { spawn } from 'node:child_process'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'

/** Wait for every claimant to sample the same existing directory before resuming any of them. */
export async function contendForPosixInstallLock(
  lock: string,
  commands: string[]
): Promise<string[]> {
  const barrier = [
    'stat() {',
    `if [ "$3" = ${quotePosixShell(lock)} ] && sample=$(command stat "$@"); then`,
    'if mkdir "$arrival" 2>/dev/null; then printf x >&3; IFS= read -r start || return 1; fi;',
    'printf "%s\\n" "$sample"; else command stat "$@"; fi; };'
  ].join(' ')
  const children = commands.map((command, index) => {
    const arrival = quotePosixShell(`${lock}.arrival.${index}`)
    const child = spawn('/bin/sh', ['-c', `arrival=${arrival}; ${barrier} ${command}`], {
      stdio: ['pipe', 'pipe', 'pipe', 'pipe']
    })
    const ready = Promise.withResolvers<void>()
    const pipe = child.stdio[3]
    if (!pipe) {
      throw new Error('Missing contender arrival pipe')
    }
    pipe.once('data', () => ready.resolve())
    const output = Promise.withResolvers<string>()
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (data: string) => (stdout += data))
    child.stderr.setEncoding('utf8').on('data', (data: string) => (stderr += data))
    child.stdin.on('error', ready.reject)
    child.on('error', (error) => {
      ready.reject(error)
      output.reject(error)
    })
    child.on('close', (code) => {
      const error = new Error(`Contender ${index} exited ${code}: ${stderr}`)
      ready.reject(error)
      if (code === 0) {
        output.resolve(stdout.trim())
      } else {
        output.reject(error)
      }
    })
    return { child, ready: ready.promise, output: output.promise }
  })
  const outputs = Promise.allSettled(children.map(({ output }) => output))
  let allReady = false
  try {
    await Promise.all(children.map(({ ready }) => ready))
    allReady = true
  } finally {
    for (const { child } of children) {
      child.stdin.end(allReady ? '\n' : undefined)
    }
    await outputs
  }
  return (await outputs).map((result) => {
    if (result.status === 'rejected') {
      throw result.reason
    }
    return result.value
  })
}
