import { manifestDigest, type OutputManifest } from './loop-output-files'

const TREE_INPUT = 'tree:'
const OUTPUTS_MARK = '+outputs:'

/** Names saved files the way evidence of a workspace that holds them does. */
export function savedFilesInput({
  tree,
  outputs
}: {
  tree: string
  outputs: string | null
}): string {
  return `${TREE_INPUT}${tree}${outputs === null ? '' : `${OUTPUTS_MARK}${outputs}`}`
}

/** Names a workspace state for the evidence taken of it: its tree or session, and any outputs. */
export function workspaceInput(
  state: { tree: string } | { session: string },
  outputs: OutputManifest | null
): string {
  const base = 'tree' in state ? `${TREE_INPUT}${state.tree}` : state.session
  return outputs ? `${base}${OUTPUTS_MARK}${manifestDigest(outputs)}` : base
}

export function parseWorkspaceInput(input: string): {
  tree: string | null
  outputs: string | null
} {
  const [base = '', outputs = null] = input.split(OUTPUTS_MARK)
  return { tree: base.startsWith(TREE_INPUT) ? base.slice(TREE_INPUT.length) : null, outputs }
}
