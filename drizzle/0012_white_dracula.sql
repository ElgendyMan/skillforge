ALTER TABLE `testAttempts` DROP INDEX `attempt_candidate_test_unique`;--> statement-breakpoint
ALTER TABLE `testAttempts` ADD `attemptNumber` int DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `testAttempts` ADD `pausedAt` timestamp;--> statement-breakpoint
CREATE INDEX `attempt_candidate_test_idx` ON `testAttempts` (`testId`,`candidateId`);