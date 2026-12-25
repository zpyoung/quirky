import type { PipelineDefinition, PipelineStage } from './pipeline-schema'

function checkCommand(stage: PipelineStage): string | null {
  if (stage.gate.kind !== 'evidence') {
    return null
  }
  const { check, command } = stage.gate
  switch (check) {
    case 'draft-pr-open':
      return null
    case 'test-fails-now':
      return 'the failing test the agent declares'
    case 'fails-at-base-passes-now':
      return 'the locked failing test, on the base commit and now'
    case 'tests-pass':
    case 'shell':
      return command?.trim() ? JSON.stringify(command) : "each repository's own test command"
  }
}

/** Every command a pipeline makes Quirky run, by where it runs. */
export function pipelineCommands(definition: PipelineDefinition | null): Map<string, string> {
  const commands = new Map<string, string>()
  for (const stage of definition?.stages ?? []) {
    const check = checkCommand(stage)
    if (check !== null) {
      commands.set(`stage "${stage.id}" check`, check)
    }
    for (const [index, condition] of stage.skipConditions.entries()) {
      if (condition.kind === 'shell') {
        commands.set(
          `stage "${stage.id}" skip condition ${index + 1}`,
          JSON.stringify(condition.command)
        )
      }
    }
  }
  return commands
}
