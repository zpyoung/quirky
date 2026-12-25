/** Kept out of `config_json`, because older builds parse it strictly. */
export const LOOP_RESET_APPROVAL_SCHEMA_SQL = `
ALTER TABLE loops ADD COLUMN reset_approval_json TEXT;
`
