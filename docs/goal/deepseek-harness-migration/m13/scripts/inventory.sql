-- M13 read-only local inventory. Never run against the live database without mode=ro.
-- sqlite3 "file:$HOME/.local/share/opencode/opencode-local.db?mode=ro" < inventory.sql

SELECT 'runtime_session_map' AS metric, COUNT(*) AS value FROM runtime_session_map;
SELECT 'runtime_task_plan' AS metric, COUNT(*) AS value FROM runtime_task WHERE kind = 'plan';
SELECT 'runtime_task_plan_step' AS metric, COUNT(*) AS value FROM runtime_task WHERE kind = 'plan.step';
SELECT 'active_plan_steps' AS metric, COUNT(*) AS value
  FROM runtime_task step
  WHERE step.kind = 'plan.step' AND step.status IN ('queued', 'running');
SELECT 'paused_plans' AS metric, COUNT(*) AS value
  FROM runtime_task plan
  WHERE plan.kind = 'plan' AND json_extract(plan.payload, '$.paused') = 1;
SELECT 'pending_board_compensation' AS metric, COUNT(*) AS value
  FROM runtime_task plan
  WHERE plan.kind = 'plan' AND json_array_length(json_extract(plan.payload, '$.boardPending')) > 0;
SELECT 'verification_required_steps' AS metric, COUNT(*) AS value
  FROM runtime_task WHERE kind = 'plan.step' AND json_extract(payload, '$.verificationRequired') = 1;
SELECT 'verification_passed_steps' AS metric, COUNT(*) AS value
  FROM runtime_task WHERE kind = 'plan.step'
    AND json_extract(payload, '$.verificationRequired') = 1
    AND json_extract(payload, '$.verification.passed') = 1;
