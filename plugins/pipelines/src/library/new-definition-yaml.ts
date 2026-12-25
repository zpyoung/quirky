import {
  blankStarterYaml,
  BUG_FIX_STARTER_YAML,
  FEATURE_STARTER_YAML,
  type StarterKind
} from '../domain/pipeline-starters'
import {
  applyPipelinePatchToYaml,
  parsePipelineYaml,
  withPipelineFields
} from '../domain/pipeline-yaml'

export type NewDefinition = {
  id: string
  name?: string
  starter: StarterKind
  /** YAML of the saved pipeline to copy, used instead of the starter. */
  copyOf?: string
}

/** The YAML a new pipeline starts with. It is never a default, so it can't take one from another. */
export function newDefinitionYaml(input: NewDefinition): string {
  const name = input.name?.trim()
  if (input.copyOf !== undefined) {
    return withPipelineFields(input.copyOf, {
      id: input.id,
      ...(name ? { name } : {}),
      defaultFor: []
    })
  }
  const baseYaml =
    input.starter === 'feature'
      ? FEATURE_STARTER_YAML
      : input.starter === 'bug-fix'
        ? BUG_FIX_STARTER_YAML
        : blankStarterYaml(input.id, input.id)
  const { definition } = parsePipelineYaml(
    input.starter === 'blank' ? input.id : input.starter,
    baseYaml
  )
  return definition
    ? applyPipelinePatchToYaml(baseYaml, {
        ...definition,
        id: input.id,
        name: name || definition.name,
        defaultFor: []
      })
    : baseYaml
}
