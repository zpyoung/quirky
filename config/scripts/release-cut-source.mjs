import { execFileSync } from 'node:child_process'

export function isTagBuiltFromCurrentRef(tag, { cwd = process.cwd() } = {}) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  try {
    const tagged = git('rev-parse', '--verify', `${tag}^{commit}`)
    const current = git('rev-parse', 'HEAD')
    return tagged === current || git('rev-parse', `${tagged}^1`) === current
  } catch {
    return false
  }
}
