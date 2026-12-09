import { describe, expect, it } from 'vitest'
import { BUNDLED_SKILL_GUIDES } from '../bundled-skill-guides'
import { validateCommandAndFlags, type CommandSpec } from '../args'
import { COMMAND_SPECS } from './index'

type GuideInvocation = {
  guide: string
  command: string
  flag: string
  snippet: string
}

// Why: guides write examples as `quirky ...`, `quirky-dev ...`, or the `QUIRKY` placeholder.
const CLI_INVOCATION = /(?:^|[\s`(])(?:quirky|quirky-dev|quirky-ide|QUIRKY)\s+([^\n`]*)/g

// Longest path first so `orchestration worker-start` never resolves as `orchestration worker`.
const SPECS_BY_DEPTH: CommandSpec[] = [...COMMAND_SPECS].sort(
  (a, b) => b.path.length - a.path.length
)

function findSpecForInvocation(invocation: string): CommandSpec | undefined {
  return SPECS_BY_DEPTH.find((spec) => {
    const prefix = `${spec.path.join(' ')} `
    return invocation === spec.path.join(' ') || invocation.startsWith(prefix)
  })
}

function collectGuideInvocations(): GuideInvocation[] {
  const found: GuideInvocation[] = []
  for (const guide of BUNDLED_SKILL_GUIDES) {
    for (const match of guide.fullMarkdown.matchAll(CLI_INVOCATION)) {
      const invocation = match[1].trim()
      const spec = findSpecForInvocation(invocation)
      if (!spec) {
        continue
      }
      // Why: a quoted flag value belongs to the nested program (`--command 'codex --model ...'`), not to quirky.
      const quirkyArgs = invocation.replace(/'[^']*'|"[^"]*"/g, ' ')
      const flags = [...quirkyArgs.matchAll(/(?:^|[\s[(])--([a-z][a-z0-9-]*)/g)].map(
        (flag) => flag[1]
      )
      for (const flag of flags) {
        found.push({
          guide: guide.name,
          command: spec.path.join(' '),
          flag,
          snippet: invocation.slice(0, 120)
        })
      }
    }
  }
  return found
}

describe('bundled skill guides', () => {
  const invocations = collectGuideInvocations()

  // Why: the guides ship inside the binary, so an example the parser rejects is a shipped defect.
  it('only documents flags the CLI parser accepts', () => {
    expect(invocations.length).toBeGreaterThan(0)
    // A switch refuses a string value and a value flag needs one, so a flag passes in either form.
    const accepts = (invocation: GuideInvocation, value: string | boolean): boolean => {
      try {
        validateCommandAndFlags(COMMAND_SPECS, {
          commandPath: invocation.command.split(' '),
          flags: new Map([[invocation.flag, value]])
        })
        return true
      } catch {
        return false
      }
    }
    const rejected = invocations.filter(
      (invocation) => !accepts(invocation, 'placeholder') && !accepts(invocation, true)
    )
    expect(
      rejected.map((entry) => `${entry.guide}: ${entry.command} --${entry.flag} (${entry.snippet})`)
    ).toEqual([])
  })
})
