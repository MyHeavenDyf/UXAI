ALTER TABLE `runtime_session_map` ADD `engine` text;
UPDATE `runtime_session_map` SET `engine` = 'legacy' WHERE `engine` IS NULL;
