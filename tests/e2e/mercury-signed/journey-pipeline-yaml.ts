/**
 * A complete two-stage pipeline small enough that reading it back through quirky_pipeline_get
 * arrives whole; Mercury shortens a long tool result before the model sees it.
 */
export function smallPipelineYaml(id: string, name: string): string {
  return [
    `id: ${id}`,
    `name: ${name}`,
    'description: Reproduce a bug with a failing test, then review the fix.',
    'defaultFor: []',
    'stages:',
    '  - id: reproduce',
    '    name: Reproduce',
    '    prompt: Write a failing test.',
    '    skill: null',
    '    gate:',
    '      kind: evidence',
    '      check: test-fails-now',
    '      attempts: 3',
    '      timeoutSeconds: 600',
    '    rounds: null',
    '    required: true',
    '  - id: review',
    '    name: Review',
    '    prompt: Review the fix.',
    '    skill: null',
    '    gate:',
    '      kind: reviewer',
    '    rounds: null',
    '    required: true',
    ''
  ].join('\n')
}
