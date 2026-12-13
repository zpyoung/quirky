// Stands in for a Quirky main process that launches one owner and then dies without cleanup.
// argv[2] is JSON {binary, args, env, cwd}; prints {"pid": <owner pid>} once the owner printed its
// startup record, then idles with the owner's stdin held open until it is killed.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'

const { binary, args, env, cwd } = JSON.parse(process.argv[2])
const owner = spawn(binary, args, { env, cwd, stdio: ['pipe', 'pipe', 'inherit'] })
owner.stdin.write(`${randomBytes(32).toString('base64url')}\n`)
owner.on('exit', (code, signal) => {
  process.stdout.write(`${JSON.stringify({ exited: { code, signal } })}\n`)
  process.exit(1)
})
const lines = createInterface({ input: owner.stdout })
lines.on('line', (line) => {
  if (line.trim().startsWith('{')) {
    lines.close()
    owner.stdout.resume()
    process.stdout.write(`${JSON.stringify({ pid: owner.pid })}\n`)
  }
})
setInterval(() => {}, 60_000)
