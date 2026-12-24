import { describe, expect, it } from 'vitest'

import { ASK_COMMAND_SPECS } from './specs'
import { effectiveAllowedFlags } from '../args'
import { formatCommandHelp } from '../help'
import { validateAskSpec } from '../../shared/fork-ask-question-tool/ask-question-schema'

function spec(path: string): (typeof ASK_COMMAND_SPECS)[number] {
  const found = ASK_COMMAND_SPECS.find((entry) => entry.path.join(' ') === path)
  if (!found) {
    throw new Error(`Missing ask spec: ${path}`)
  }
  return found
}

describe('ask command specs', () => {
  it('does not accept or advertise browser page targeting', () => {
    for (const entry of ASK_COMMAND_SPECS) {
      expect(effectiveAllowedFlags(entry)).not.toContain('page')
      expect(formatCommandHelp(entry)).not.toContain('--page')
    }
  })

  it('renders --json and --help in its Options block', () => {
    for (const entry of ASK_COMMAND_SPECS) {
      const help = formatCommandHelp(entry)
      expect(help).toContain('--json')
      expect(help).toContain('--help')
    }
  })

  it('requires --spec on the bare ask command', () => {
    const help = formatCommandHelp(spec('ask'))
    expect(effectiveAllowedFlags(spec('ask'))).toContain('spec')
    expect(help).toContain('--spec')
  })

  it('requires --id on ask wait and ask cancel', () => {
    for (const path of ['ask wait', 'ask cancel']) {
      expect(effectiveAllowedFlags(spec(path))).toContain('id')
      expect(formatCommandHelp(spec(path))).toContain('--id')
    }
  })

  // agents learn `quirky ask` from --help alone, as WRK4-39's Claude did before asking about PR #55
  it('shows a merge question that names its pull request', () => {
    const help = formatCommandHelp(spec('ask'))
    const example = help
      .split('\n')
      .find((line) => line.includes('What should happen with PR #55 now?'))
    const quoted = example?.match(/--spec '(.+)'$/)?.[1]
    if (quoted === undefined) {
      throw new Error('ask --help has no merge-question example')
    }
    const validated = validateAskSpec(JSON.parse(quoted))
    expect(validated.ok && validated.spec.about).toEqual({ pullRequest: 55, decision: 'merge' })
    expect(help).toContain('"about":{"pullRequest":<number>,"decision":"merge"}')
  })
})
