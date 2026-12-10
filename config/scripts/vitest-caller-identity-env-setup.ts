/**
 * Why: a structured chat exports its own orchestration caller identity to every child, including a
 * test runner it launches. Inherited, it would decide which CLI identity branch a test exercises
 * depending on who ran the suite; suites that need one set it themselves.
 */
for (const name of [
  'QUIRKY_AGENT_SESSION_ID',
  'QUIRKY_STRUCTURED_SESSION',
  'QUIRKY_WORKTREE_ID',
  'QUIRKY_WORKSPACE_ID',
  'QUIRKY_RUNTIME_SOURCE_ID',
  'QUIRKY_RUNTIME_SOURCE_INCARNATION',
  'QUIRKY_RUNTIME_SOURCE_PROFILE_PATH'
]) {
  delete process.env[name]
}
