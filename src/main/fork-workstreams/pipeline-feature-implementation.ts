import { isDeepStrictEqual } from 'node:util'
import {
  FEATURE_STARTER_YAML,
  LEGACY_FEATURE_STARTER_YAML
} from '../../shared/fork-workstreams/pipeline-starters'
import { parsePipelineYaml } from '../../shared/fork-workstreams/pipeline-yaml'
import type {
  PipelineDefinition,
  PipelineStage
} from '../../shared/fork-workstreams/workstream-pipeline-types'

const IMPLEMENT_STAGE_ID = 'implement'
let legacyDefinition: PipelineDefinition | undefined
let reviewStage: PipelineStage | undefined

function featureDefinition(yaml: string): PipelineDefinition {
  const { definition } = parsePipelineYaml('feature', yaml)
  if (!definition) {
    throw new Error('Invalid built-in Feature pipeline definition.')
  }
  return definition
}

function stockReviewStage(): PipelineStage {
  if (!reviewStage) {
    reviewStage = featureDefinition(FEATURE_STARTER_YAML).stages.find(
      (stage) => stage.id === IMPLEMENT_STAGE_ID
    )
    if (!reviewStage) {
      throw new Error('Built-in Feature pipeline has no Implement stage.')
    }
  }
  return reviewStage
}

function isLegacyStockFeature(definition: PipelineDefinition, implement: PipelineStage): boolean {
  const { gate } = implement
  if (gate.kind !== 'evidence' || gate.check !== 'tests-pass' || gate.command !== 'pnpm test') {
    return false
  }
  const legacy = (legacyDefinition ??= featureDefinition(LEGACY_FEATURE_STARTER_YAML))
  // Starter copies change only id, name and (for non-default copies) defaultFor.
  return isDeepStrictEqual(definition, {
    ...legacy,
    id: definition.id,
    name: definition.name,
    defaultFor: definition.id === legacy.id ? legacy.defaultFor : []
  })
}

export function upgradeLegacyFeatureImplementation(
  definition: PipelineDefinition
): PipelineDefinition {
  const implement = definition.stages.find((stage) => stage.id === IMPLEMENT_STAGE_ID)
  if (!implement || !isLegacyStockFeature(definition, implement)) {
    return definition
  }
  return {
    ...definition,
    stages: definition.stages.map((stage) =>
      stage === implement ? structuredClone(stockReviewStage()) : stage
    )
  }
}

export function needsFeatureImplementationReview(
  definition: PipelineDefinition,
  stage: PipelineStage
): boolean {
  return (
    stage.id === IMPLEMENT_STAGE_ID &&
    (stage.gate.kind === 'approval'
      ? isDeepStrictEqual(stage, stockReviewStage())
      : isLegacyStockFeature(definition, stage))
  )
}
