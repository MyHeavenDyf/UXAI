ALTER TABLE `session_group` ADD `studio_mode` text;--> statement-breakpoint
ALTER TABLE `studio_history` ADD `source` text;
--> statement-breakpoint
UPDATE studio_history SET source = (SELECT coalesce(session.studio_mode, 'conversation') FROM session WHERE session.id = studio_history.session_id AND session.directory = studio_history.directory) WHERE EXISTS (SELECT 1 FROM session WHERE session.id = studio_history.session_id AND session.directory = studio_history.directory);
--> statement-breakpoint
UPDATE session_group SET studio_mode = 'board' WHERE namespace = 'studio' AND EXISTS (SELECT 1 FROM session_group_mapping m JOIN session s ON s.id = m.session_id WHERE m.group_id = session_group.id AND s.studio_mode = 'board') AND NOT EXISTS (SELECT 1 FROM session_group_mapping m JOIN session s ON s.id = m.session_id WHERE m.group_id = session_group.id AND coalesce(s.studio_mode, 'conversation') <> 'board');
