import { describe, expect, it } from 'vitest'
import { AVATAR_CLI_PARITY } from '../shared/avatar/avatar-cli-parity'
import { findAvatarVerb } from '../shared/avatar/avatar-verbs'
import { buildAgentContext } from './agent-context'
import { COMMAND_SPECS } from './specs'

const COMMAND_PATHS = buildAgentContext(COMMAND_SPECS).commands.map((command) => command.command)

function parityEntryFor(path: string) {
  const top = path.split(' ')[0]
  return AVATAR_CLI_PARITY[path] ?? AVATAR_CLI_PARITY[`${top} *`]
}

describe('AVATAR_CLI_PARITY', () => {
  it('has an entry for every command a CLI user can discover', () => {
    expect(COMMAND_PATHS.filter((path) => parityEntryFor(path) === undefined)).toEqual([])
  })

  it('names only catalog verbs', () => {
    const unknown = Object.entries(AVATAR_CLI_PARITY).flatMap(([path, entry]) =>
      'verb' in entry && findAvatarVerb(entry.verb) === undefined ? [`${path}: ${entry.verb}`] : []
    )

    expect(unknown).toEqual([])
  })

  it('uses a wildcard key only for an exclusion, and only where it covers a command', () => {
    const wildcards = Object.entries(AVATAR_CLI_PARITY).filter(([path]) => path.endsWith(' *'))

    expect(wildcards.filter(([, entry]) => 'verb' in entry)).toEqual([])
    expect(
      wildcards
        .map(([path]) => path.slice(0, -2))
        .filter(
          (top) =>
            !COMMAND_PATHS.some(
              (path) => path.split(' ')[0] === top && !(path in AVATAR_CLI_PARITY)
            )
        )
    ).toEqual([])
  })

  it('has no exact key for a command the CLI no longer has', () => {
    const known = new Set(COMMAND_PATHS)

    expect(
      Object.keys(AVATAR_CLI_PARITY).filter((path) => !path.endsWith(' *') && !known.has(path))
    ).toEqual([])
  })
})
