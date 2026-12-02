CREATE TABLE `codeExecutions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`requestId` varchar(64) NOT NULL,
	`attemptId` int NOT NULL,
	`questionId` int NOT NULL,
	`candidateId` int NOT NULL,
	`language` varchar(40) NOT NULL,
	`codeSha256` varchar(64) NOT NULL,
	`status` enum('queued','running','succeeded','failed','timed_out','rejected') NOT NULL,
	`stdout` text,
	`stderr` text,
	`exitCode` int,
	`durationMs` int,
	`errorCode` varchar(120),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `codeExecutions_id` PRIMARY KEY(`id`),
	CONSTRAINT `codeExecutions_requestId_unique` UNIQUE(`requestId`)
);
--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `scannerProvider` varchar(80);--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `scannerVerdict` varchar(80);--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `scannerErrorCode` varchar(120);--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `scannerAttempts` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `scannedAt` timestamp;