import { setup } from './import/setup.mjs'
const [profile, action = 'preview', approval, ...extra] = process.argv.slice(2)
let phase = 'preflight'
try {
  if (!profile || extra.length || (action === 'apply' ? !approval : approval !== undefined)) {
    throw new Error('Invalid arguments')
  }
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
} catch (error) {
  const code = ['ENOENT', 'EACCES', 'ENOSPC', 'EPERM'].includes(error.code)
    ? error.code
    : error.errcode === 5
      ? 'busy'
      : 'refused'
  console.error(JSON.stringify({ phase, code }))
  process.exitCode = 1
}
