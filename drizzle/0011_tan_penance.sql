CREATE TABLE `outboxEvents` (
	`id` int AUTO_INCREMENT NOT NULL,
	`eventId` varchar(64) NOT NULL,
	`aggregateType` varchar(80) NOT NULL,
	`aggregateId` int NOT NULL,
	`eventType` varchar(120) NOT NULL,
	`schemaVersion` int NOT NULL DEFAULT 1,
	`payload` json NOT NULL,
	`idempotencyKey` varchar(220) NOT NULL,
	`status` enum('pending','processing','delivered','retry','dead') NOT NULL DEFAULT 'pending',
	`attemptCount` int NOT NULL DEFAULT 0,
	`availableAt` timestamp NOT NULL DEFAULT (now()),
	`lockedAt` timestamp,
	`lockedBy` varchar(120),
	`leaseExpiresAt` timestamp,
	`lastErrorCode` varchar(160),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	`deliveredAt` timestamp,
	CONSTRAINT `outboxEvents_id` PRIMARY KEY(`id`),
	CONSTRAINT `outboxEvents_eventId_unique` UNIQUE(`eventId`),
	CONSTRAINT `outboxEvents_idempotencyKey_unique` UNIQUE(`idempotencyKey`)
);
--> statement-breakpoint
CREATE TABLE `rateLimitBuckets` (
	`id` int AUTO_INCREMENT NOT NULL,
	`bucketKey` varchar(220) NOT NULL,
	`windowStartedAt` timestamp NOT NULL,
	`requestCount` int NOT NULL DEFAULT 0,
	`expiresAt` timestamp NOT NULL,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `rateLimitBuckets_id` PRIMARY KEY(`id`),
	CONSTRAINT `rateLimitBuckets_bucketKey_unique` UNIQUE(`bucketKey`)
);
--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `legalHold` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `deletionStatus` enum('not_due','pending','processing','deleted','failed') DEFAULT 'not_due' NOT NULL;--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `deletionAttempts` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `deletionErrorCode` varchar(120);--> statement-breakpoint
ALTER TABLE `fileAssets` ADD `deletedAt` timestamp;--> statement-breakpoint
CREATE INDEX `outbox_claim_idx` ON `outboxEvents` (`status`,`availableAt`,`leaseExpiresAt`);--> statement-breakpoint
CREATE INDEX `rate_limit_expiry_idx` ON `rateLimitBuckets` (`expiresAt`);--> statement-breakpoint
CREATE INDEX `file_assets_retention_idx` ON `fileAssets` (`deletionStatus`,`legalHold`,`expiresAt`);