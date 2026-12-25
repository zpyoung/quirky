/** Race settings stay out of `config_json`, because older builds parse it strictly. */
export const LOOP_RACE_SCHEMA_SQL = `
ALTER TABLE loops ADD COLUMN race_json TEXT;
`
