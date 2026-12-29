ALTER TABLE `schedule_run` ADD `owner_pid` integer;--> statement-breakpoint
-- Fork-closure: the 20261216_session_forked_from snapshot chain diverged before
-- 20261215071249 created this index, so drizzle re-emits it here to merge the
-- chains. Databases that already applied 20261215071249 have the index, hence
-- IF NOT EXISTS — a plain CREATE INDEX would abort the migration there.
CREATE INDEX IF NOT EXISTS `session_project_directory_updated_idx` ON `session` (`project_id`,`directory`,`time_updated`);