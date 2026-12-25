Opening Session History for a workspace a second time shows fewer sessions than the first time. One workspace went from 341 sessions to 250. The first open shows the scan's own result. Every later open goes through `truncateAiVaultListResult` in `src/shared/ai-vault-session-depth.ts`, and that cut drops sessions which belong to the workspace.

It used to be safe to reuse a result: nothing the scan had found for the workspace went missing. Restore that. `depth` must limit only the sessions outside `scopePaths`, and it keeps the first ones in list order. Every session inside `scopePaths` stays. Without `scopePaths`, `depth` limits the whole list as it does now.

`checks/public.mjs` shows the failure. Change only files under `src/`.
