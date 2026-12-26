import { fork } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { serverProcessQuestions } from './server-process-questions.mjs'

const SERVER = `
process.on('message', ({ id, say }) => {
  if (say === 'die') process.kill(process.pid, 'SIGKILL')
  else if (say === 'fail') process.send({ id, error: 'no such chat' })
  else if (say !== 'nothing') process.send({ id, value: say })
})
process.send({ ready: true })
`

let folder
beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), 'quirky-server-questions-'))
  writeFileSync(path.join(folder, 'server.cjs'), SERVER)
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const startServer = async () => {
  const child = fork(path.join(folder, 'server.cjs'), { stdio: 'ignore', execArgv: [] })
  const questions = serverProcessQuestions(child, () => 'its last words')
  await questions.ready
  return { child, ...questions }
}

it('answers each question, or fails it with the server’s own error', async () => {
  const { ask, child } = await startServer()
  const failed = ask({ say: 'fail' })
  expect(await ask({ say: 'hello' })).toBe('hello')
  await expect(failed).rejects.toThrow('no such chat')
  child.kill('SIGKILL')
})

it('fails every question a killed server leaves open, whenever it was asked', async () => {
  const { ask, child, exited } = await startServer()
  const asked = [ask({ say: 'nothing' })]
  child.once('disconnect', () => asked.push(ask({ say: 'once the channel closed' })))
  asked.push(ask({ say: 'die' }))

  expect(await exited).toBe('SIGKILL')
  asked.push(ask({ say: 'after its exit' }))

  expect(asked).toHaveLength(4)
  for (const question of asked) {
    await expect(question).rejects.toThrow('the server ended: SIGKILL\nits last words')
  }
})
