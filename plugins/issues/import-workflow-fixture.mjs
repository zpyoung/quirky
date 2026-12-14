import { digest } from './src/profile.mjs'

export function seedHistory(db) {
  // Use a different object key order in storage than in the native canonical digest.
  const pipelineHash = digest('{"id":"p","stages":[]}')
  const fields = {
    action: 'new_workstream',
    baseRef: 'main',
    botId: null,
    orchestratorAgent: 'claude',
    orchestratorModel: null,
    pipelineHash,
    pipelineId: 'p',
    pipelineName: 'Plan',
    pipelineRev: 1,
    repoId: 'repo',
    workspaceKey: null,
    workstreamId: null
  }
  const hash = digest(JSON.stringify(fields))
  const plan = JSON.stringify({ summary: 'New workstream', ...fields, hash })
  db.exec(`
    INSERT INTO workflows(uid,project_key,slug,position,enabled,live_rev,armed_at,created_at,updated_at)
      VALUES ('w','project:p','flow',0,1,1,10,10,10);
    INSERT INTO workflow_revisions(workflow_uid,rev,status,yaml,definition_json,content_hash,source,author_json,created_at)
      VALUES ('w',1,'live','id: flow','{}','${digest('id: flow')}','editor','{"kind":"human"}',10);
    INSERT INTO workflow_runs(id,workflow_uid,workflow_rev,project_key,issue_uid,origin,claiming,state,started_by_json,created_at,updated_at)
      VALUES ('r','w',1,'project:p','a','automatic',1,'launching','{"kind":"human"}',10,10);
    INSERT INTO workflow_run_holds VALUES ('r','branch',NULL,10);
    INSERT INTO workflow_offers(id,run_id,step_id,kind,workflow_rev,status,created_at,plan_json,plan_hash)
      VALUES ('o','r','s','start-work',1,'open',10,'${plan}','${hash}');
    UPDATE workflow_runs SET preapproved_step_id='s',preapproved_plan_json='${plan}';
    INSERT INTO workflow_steps(run_id,step_id,kind,state,offer_id,approved_at,entered_at,updated_at) VALUES ('r','s','new_workstream','launching','o',10,10,10);
    UPDATE workflow_steps SET plan_json='${plan}';
    INSERT INTO workflow_step_attempts(run_id,step_id,attempt,started_at) VALUES ('r','s',1,10);
    INSERT INTO workflow_events(id,project_key,issue_uid,run_id,workflow_uid,at,kind,actor_json,summary)
      VALUES (72,'project:p','a','r','w',10,'opened','{"kind":"human"}','private text');
    INSERT INTO workflow_branch_guards(run_id,repo_id,branch,status) VALUES ('r','repo','main','open');
    INSERT INTO workflow_time_crossings VALUES ('w','a','stale',1,5,'met');
    INSERT INTO workflow_pipeline_snapshots VALUES ('p',1,'${pipelineHash}','{"stages":[],"id":"p"}',10);
    INSERT INTO workflow_change_log VALUES (15,'a','project:old',NULL,'{}','{}','[]',10);
    UPDATE sqlite_sequence SET seq=100 WHERE name='workflow_change_log';
    INSERT INTO issue_work_reservations VALUES ('a','workflow','r','{"kind":"human"}',10,NULL);`)
}
