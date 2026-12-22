import { describe, expect, it } from 'vitest'
import { titleShowsNoAgent } from './shell-process-detection'

describe('titleShowsNoAgent', () => {
  it('still reads shell names and the default title as the shell', () => {
    expect(titleShowsNoAgent('zsh')).toBe(true)
    expect(titleShowsNoAgent('bash')).toBe(true)
    expect(titleShowsNoAgent('Terminal 2', 'Terminal 2')).toBe(true)
  })

  it.each(['demo-repo', 'Codex', ''])('does not read %j as the shell', (title) => {
    expect(titleShowsNoAgent(title)).toBe(false)
  })
})
