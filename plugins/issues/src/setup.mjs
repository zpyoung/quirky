import { createInterface } from 'node:readline/promises'
import { describeFailure } from './import/refusal.mjs'
import { reviewSetup } from './import/review.mjs'
import { setup } from './import/setup.mjs'
const [profile, action = 'preview', approval, ...extra] = process.argv.slice(2)
let phase = 'preflight'
try {
  if (!profile || extra.length || (action === 'apply' ? !approval : approval !== undefined)) {
    throw new Error('Invalid arguments')
  }
  if (action === 'review') {
    if (!process.stdin.isTTY || !process.stderr.isTTY) {
      throw new Error('Local terminal required')
    }
    const terminal = createInterface({ input: process.stdin, output: process.stderr })
    try {
      const result = await reviewSetup(
        profile,
        (question) => terminal.question(question),
        (report) => console.error(JSON.stringify(report, null, 2))
      )
      console.log(JSON.stringify(result))
    } finally {
      terminal.close()
    }
  } else {
    console.log(
      JSON.stringify(
        await setup({
          profile,
          action,
          approval,
          progress: (event) => {
            phase = event.phase
          }
        })
      )
    )
  }
} catch (error) {
  const code = ['ENOENT', 'EACCES', 'ENOSPC', 'EPERM'].includes(error.code)
    ? error.code
    : error.errcode === 5
      ? 'busy'
      : 'refused'
  console.error(JSON.stringify({ phase, code, ...describeFailure(error) }))
  process.exitCode = 1
}
