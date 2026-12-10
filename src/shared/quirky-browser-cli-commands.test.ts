import { describe, expect, it } from 'vitest'
import { parseQuirkyBrowserCommand } from './quirky-browser-cli-commands'

describe('parseQuirkyBrowserCommand', () => {
  it.each([
    ['quirky click --element e3', null],
    ['quirky snapshot --page p1', 'p1'],
    ['quirky-dev fill --element e2 --text hi --page=p2', 'p2'],
    ["quirky goto --url https://example.com --page='p3'", 'p3'],
    ['/Users/me/.local/bin/quirky screenshot', null],
    ['cd app && quirky click --element e3 --page p4', 'p4'],
    ['git status; QUIRKY_DEBUG=1 quirky tab list', null],
    ['quirky snapshot | head -20', null],
    ['quirky browser identity get', null]
  ])('matches %s', (command, pageId) => {
    expect(parseQuirkyBrowserCommand(command)).toEqual({ pageId })
  })

  it.each([
    'quirky worktree ls',
    'quirky terminal send --text "quirky click"',
    'quirkyx click',
    'quirky',
    'echo quirky click',
    'echo "docs; quirky snapshot --page p1; text"',
    "git commit -m 'run quirky click | quirky snapshot'",
    'git log --oneline'
  ])('does not match %s', (command) => {
    expect(parseQuirkyBrowserCommand(command)).toBeNull()
  })
})
