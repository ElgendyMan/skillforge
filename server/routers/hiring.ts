import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { and, avg, count, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  accommodations,
  appeals,
  auditLogs,
  attemptAnswers,
  candidateProfiles,
  codeReviewComments,
  companies,
  companyMembers,
  codeExecutions,
  fileAssets,
  notifications,
  proctoringEvents,
  proctoringSessions,
  reviews,
  testAttempts,
  attemptQuestionSnapshots,
  attemptSectionSnapshots,
  testQuestions,
  testSections,
  tests,
  users,
} from "../../drizzle/schema";
import { getCompanyForUser, getDb, getCompanyMembership, isCompanyMember } from "../db";
import { executeIsolated, hashCode } from "../code-execution";
import { storageGetSignedUrl, storagePut } from "../storage";
import { enqueueOutbox } from "../outbox";
import { consumeSharedRateLimit, RATE_LIMIT_POLICIES } from "../rate-limit";
import { protectedProcedure, publicProcedure, router, supervisorProcedure } from "../_core/trpc";
import { metrics } from "../_core/metrics";

const questionType = z.enum(["multiple_choice", "essay", "code", "vulnerability", "file_upload"]);
export const applicationStatus = z.enum(["accepted", "rejected", "under review"]);
const proctoringEvent = z.enum(["focus_lost", "focus_returned", "screen_stopped", "camera_stopped", "connection_lost", "connection_restored"]);

const publicTest = { id: tests.id, title: tests.title, jobTitle: tests.jobTitle, summary: tests.summary, field: tests.field, level: tests.level, durationMinutes: tests.durationMinutes, status: tests.status, proctoringMode: tests.proctoringMode, attemptsAllowed: tests.attemptsAllowed, version: tests.version, publishedAt: tests.publishedAt, createdAt: tests.createdAt };
const publicCompany = { id: companies.id, name: companies.name, slug: companies.slug, description: companies.description, website: companies.website, industry: companies.industry };
const publicQuestion = { id: testQuestions.id, sectionId: testQuestions.sectionId, type: testQuestions.type, prompt: testQuestions.prompt, guidance: testQuestions.guidance, points: testQuestions.points, options: testQuestions.options, starterCode: testQuestions.starterCode, supportedLanguages: testQuestions.supportedLanguages, sortOrder: testQuestions.sortOrder };
const candidateReviewProfile = { headline: candidateProfiles.headline, bio: candidateProfiles.bio, skills: candidateProfiles.skills, experience: candidateProfiles.experience, portfolioLinks: candidateProfiles.portfolioLinks };
const candidateIdentity = { id: users.id, name: users.name };

export function hasValidFileSignature(data: Buffer, mimeType: string): boolean {
  if (mimeType === "text/plain") return data.length > 0 && !data.includes(0);
  if (mimeType === "application/pdf") return data.subarray(0, 5).toString("ascii") === "%PDF-";
  if (mimeType === "image/png") return data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mimeType === "image/jpeg") return data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  if (mimeType === "image/webp") return data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP";
  if (mimeType === "video/webm") return data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mimeType === "video/mp4") return data.subarray(4, 8).toString("ascii") === "ftyp";
  return false;
}

function forbidden(message = "You are not permitted to access this resource."): never {
  throw new TRPCError({ code: "FORBIDDEN", message });
}

function requireCandidate(role: string) {
  if (role !== "candidate") forbidden("Candidate access is required.");
}

function requireSupervisor(role: string) {
  if (role !== "supervisor") forbidden("Supervisor access is required.");
}

function requireCompany(role: string) {
  if (role !== "company") forbidden("Company access is required.");
}

async function requireCompanyRole(userId: number, role: "owner" | "reviewer" | "any") {
  const membership = await getCompanyMembership(userId);
  if (!membership) forbidden("Company membership is required.");
  if (role !== "any" && membership.membership.memberRole !== role) forbidden("This company action requires owner permission.");
  return membership;
}

export function isEmailDeliveryConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL);
}

async function deliverEmail(input: { to: string | null; subject: string; text: string; idempotencyKey: string }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!isEmailDeliveryConfigured() || !apiKey || !from || !input.to) return "not_configured" as const;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": input.idempotencyKey,
      },
      body: JSON.stringify({ from, to: [input.to], subject: input.subject, text: input.text }),
    });
    return response.ok ? "sent" as const : "failed" as const;
  } catch {
    return "failed" as const;
  }
}

async function dbOrFail() {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database is unavailable." });
  return db;
}

async function enforceSharedRateLimit(input: { namespace: string; subject: string; limit: number; windowMs: number; cost?: number }) {
  try {
    const result = await consumeSharedRateLimit(input);
    if (!result.allowed) { metrics.rateLimitRejected(); throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many requests. Try again later." }); }
    return result;
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "Security rate limiting is temporarily unavailable." });
  }
}

async function ownedCandidateAttempt(userId: number, attemptId: number) {
  const db = await dbOrFail();
  const rows = await db.select().from(testAttempts).where(and(eq(testAttempts.id, attemptId), eq(testAttempts.candidateId, userId))).limit(1);
  if (!rows[0]) forbidden();
  return rows[0];
}

async function ownedCompanyAttempt(userId: number, attemptId: number) {
  const db = await dbOrFail();
  const rows = await db
    .select({ attempt: testAttempts, test: tests })
    .from(testAttempts)
    .innerJoin(tests, eq(testAttempts.testId, tests.id))
    .where(eq(testAttempts.id, attemptId))
    .limit(1);
  if (!rows[0] || !(await isCompanyMember(userId, rows[0].test.companyId))) forbidden();
  return rows[0];
}

export function computePriority(autoScore: number | null, reviewerScore: number | null, _integrityFlags: number) {
  // Triage value is score-only; proctoring signals remain contextual and never penalize or decide hiring.
  const base = reviewerScore ?? autoScore ?? 0;
  return Math.max(0, Math.min(100, Math.round(base)));
}

export function preferAttemptSnapshot<T>(snapshots: T[], liveRows: T[]) {
  return snapshots.length ? snapshots : liveRows;
}

export function canSaveAttemptState(state: string) {
  return state === "in_progress" || state === "paused_for_technical_issue";
}

export function canReportTechnicalIssue(state: string) {
  return state === "in_progress" || state === "paused_for_technical_issue";
}

export function isAttemptExpired(expiresAt: Date, now = Date.now()) {
  return expiresAt.getTime() <= now;
}

export function canTransitionAttemptState(from: string, to: string) {
  const transitions: Record<string, string[]> = {
    in_progress: ["paused_for_technical_issue", "submitted", "expired"],
    paused_for_technical_issue: ["in_progress", "submitted", "expired"],
    submitted: ["under_review"],
    under_review: [],
    expired: [],
  };
  return transitions[from]?.includes(to) ?? false;
}

export function isIntegrityFlagEvent(eventType: z.infer<typeof proctoringEvent>) {
  return eventType === "focus_lost" || eventType === "screen_stopped" || eventType === "camera_stopped";
}

export function shouldPublishFeedbackNotification(input: { decision: string; feedbackCount: number; notificationAlreadyExists: boolean }) {
  return (input.decision === "accepted" || input.decision === "rejected") && input.feedbackCount > 0 && !input.notificationAlreadyExists;
}

export function canAccessAttemptAsset(input: { role: string; requestingUserId: number; assetOwnerUserId: number; isCompanyMember: boolean }) {
  return input.role === "supervisor" || input.requestingUserId === input.assetOwnerUserId || input.isCompanyMember;
}

export function canTransitionApplicationStatus(value: string) {
  return applicationStatus.safeParse(value).success;
}

export const catalogRouter = router({
  list: publicProcedure.input(z.object({
    search: z.string().trim().max(120).optional(),
    field: z.string().trim().max(120).optional(),
    level: z.enum(["junior", "mid", "senior"]).optional(),
    companyId: z.number().int().positive().optional(),
    maxDuration: z.number().int().positive().optional(),
  }).optional()).query(async ({ input }) => {
    const db = await dbOrFail();
    const filters = [eq(tests.status, "published")];
    if (input?.field) filters.push(eq(tests.field, input.field));
    if (input?.level) filters.push(eq(tests.level, input.level));
    if (input?.companyId) filters.push(eq(tests.companyId, input.companyId));
    if (input?.maxDuration) filters.push(sql`${tests.durationMinutes} <= ${input.maxDuration}`);
    if (input?.search) filters.push(sql`(${tests.title} LIKE ${`%${input.search}%`} OR ${tests.summary} LIKE ${`%${input.search}%`})`);
    return db.select({ test: publicTest, company: publicCompany }).from(tests).innerJoin(companies, eq(tests.companyId, companies.id)).where(and(...filters)).orderBy(desc(tests.createdAt));
  }),
  detail: publicProcedure.input(z.object({ testId: z.number().int().positive() })).query(async ({ input }) => {
    const db = await dbOrFail();
    const testRow = await db.select({ test: publicTest, company: publicCompany }).from(tests).innerJoin(companies, eq(tests.companyId, companies.id)).where(and(eq(tests.id, input.testId), eq(tests.status, "published"))).limit(1);
    if (!testRow[0]) throw new TRPCError({ code: "NOT_FOUND", message: "Test not found." });
    const sections = await db.select({ id: testSections.id, title: testSections.title, instructions: testSections.instructions, sortOrder: testSections.sortOrder }).from(testSections).where(eq(testSections.testId, input.testId)).orderBy(testSections.sortOrder);
    const questions = sections.length ? await db.select(publicQuestion).from(testQuestions).where(inArray(testQuestions.sectionId, sections.map(section => section.id))).orderBy(testQuestions.sortOrder) : [];
    return { ...testRow[0], sections, questionCount: questions.length, totalPoints: questions.reduce((sum, question) => sum + question.points, 0) };
  }),
  companyPage: publicProcedure.input(z.object({ slug: z.string().trim().min(2).max(180) })).query(async ({ input }) => {
    const db = await dbOrFail();
    const company = await db.select(publicCompany).from(companies).where(eq(companies.slug, input.slug)).limit(1);
    if (!company[0]) throw new TRPCError({ code: "NOT_FOUND", message: "Company not found." });
    const publishedTests = await db.select(publicTest).from(tests).where(and(eq(tests.companyId, company[0].id), eq(tests.status, "published"))).orderBy(desc(tests.createdAt));
    return { company: company[0], tests: publishedTests };
  }),
});

export const candidateRouter = router({
  profile: router({
    get: protectedProcedure.query(async ({ ctx }) => {
      requireCandidate(ctx.user.role);
      const db = await dbOrFail();
      const rows = await db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, ctx.user.id)).limit(1);
      return rows[0] ?? null;
    }),
    save: protectedProcedure.input(z.object({
      headline: z.string().trim().max(180).nullable(),
      bio: z.string().trim().max(5000).nullable(),
      skills: z.array(z.string().trim().min(1).max(80)).max(30),
      experience: z.array(z.object({ title: z.string().max(160), company: z.string().max(160), duration: z.string().max(80) })).max(15),
      portfolioLinks: z.array(z.object({ label: z.string().max(80), url: z.string().url().max(500) })).max(12),
    })).mutation(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      const db = await dbOrFail();
      await db.insert(candidateProfiles).values({ userId: ctx.user.id, ...input }).onDuplicateKeyUpdate({ set: { ...input } });
      return { success: true };
    }),
  }),
  attempts: router({
    start: protectedProcedure.input(z.object({ testId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      const db = await dbOrFail();
      const testRow = await db.select().from(tests).where(and(eq(tests.id, input.testId), eq(tests.status, "published"))).limit(1);
      if (!testRow[0]) throw new TRPCError({ code: "NOT_FOUND", message: "This test is not available." });
      const approvedNoCamera = await db.select({ id: accommodations.id }).from(accommodations).where(and(eq(accommodations.candidateId, ctx.user.id), eq(accommodations.type, "no_camera"), eq(accommodations.status, "approved"), isNull(accommodations.attemptId))).limit(1);
      const proctoringAlternative = Boolean(approvedNoCamera[0]);
      return db.transaction(async tx => {
        const prior = await tx.select().from(testAttempts).where(and(eq(testAttempts.testId, input.testId), eq(testAttempts.candidateId, ctx.user.id))).limit(1);
        if (prior[0]) return { ...prior[0], proctoringAlternative };
        const expiresAt = new Date(Date.now() + testRow[0].durationMinutes * 60 * 1000);
        const result = await tx.insert(testAttempts).values({ testId: input.testId, candidateId: ctx.user.id, expiresAt, testVersion: testRow[0].version });
        const createdAttemptId = Number(result[0].insertId);
        const sourceSections = await tx.select().from(testSections).where(eq(testSections.testId, input.testId)).orderBy(testSections.sortOrder);
        for (const sourceSection of sourceSections) {
          const sectionResult = await tx.insert(attemptSectionSnapshots).values({ attemptId: createdAttemptId, originalSectionId: sourceSection.id, title: sourceSection.title, instructions: sourceSection.instructions, sortOrder: sourceSection.sortOrder });
          const sectionSnapshotId = Number(sectionResult[0].insertId);
          const sourceQuestions = await tx.select().from(testQuestions).where(eq(testQuestions.sectionId, sourceSection.id)).orderBy(testQuestions.sortOrder);
          if (sourceQuestions.length) await tx.insert(attemptQuestionSnapshots).values(sourceQuestions.map(question => ({ attemptId: createdAttemptId, originalQuestionId: question.id, sectionSnapshotId, type: question.type, prompt: question.prompt, guidance: question.guidance, points: question.points, options: question.options, correctAnswers: question.correctAnswers, evaluationGuide: question.evaluationGuide, starterCode: question.starterCode, supportedLanguages: question.supportedLanguages, sortOrder: question.sortOrder })));
        }
        const rows = await tx.select().from(testAttempts).where(eq(testAttempts.id, createdAttemptId)).limit(1);
        return { ...rows[0], proctoringAlternative };
      });
    }),
    get: protectedProcedure.input(z.object({ attemptId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      const attempt = await ownedCandidateAttempt(ctx.user.id, input.attemptId);
      const db = await dbOrFail();
      const testRow = await db.select().from(tests).where(eq(tests.id, attempt.testId)).limit(1);
      const approvedNoCamera = await db.select({ id: accommodations.id }).from(accommodations).where(and(eq(accommodations.candidateId, ctx.user.id), eq(accommodations.type, "no_camera"), eq(accommodations.status, "approved"), or(isNull(accommodations.attemptId), eq(accommodations.attemptId, attempt.id)))).limit(1);
      const snapshotSections = await db.select().from(attemptSectionSnapshots).where(eq(attemptSectionSnapshots.attemptId, attempt.id)).orderBy(attemptSectionSnapshots.sortOrder);
      const snapshotQuestions = await db.select().from(attemptQuestionSnapshots).where(eq(attemptQuestionSnapshots.attemptId, attempt.id)).orderBy(attemptQuestionSnapshots.sortOrder);
      if (!snapshotSections.length || !snapshotQuestions.length) forbidden("This assessment snapshot is unavailable.");
      const sections = snapshotSections.map(section => ({ ...section, id: section.originalSectionId }));
      const questionRows = snapshotQuestions.map(question => ({ ...question, id: question.originalQuestionId, sectionId: question.sectionSnapshotId }));
      const answers = await db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, attempt.id));
      const safeQuestions = questionRows.map(({ correctAnswers, evaluationGuide, ...question }) => question);
      return { attempt, test: testRow[0], sections, questions: safeQuestions, answers, proctoringAlternative: Boolean(approvedNoCamera[0]) };
    }),
    saveAnswer: protectedProcedure.input(z.object({
      attemptId: z.number().int().positive(), questionId: z.number().int().positive(), textAnswer: z.string().max(20000).nullable().optional(),
      selectedOptionIds: z.array(z.string().max(100)).max(10).nullable().optional(), codeAnswer: z.string().max(50000).nullable().optional(), language: z.string().max(40).nullable().optional(), fileAssetId: z.number().int().positive().nullable().optional(),
    })).mutation(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      const attempt = await ownedCandidateAttempt(ctx.user.id, input.attemptId);
      if (!canSaveAttemptState(attempt.state) || isAttemptExpired(attempt.expiresAt)) forbidden("This attempt is no longer open for saving.");
      const db = await dbOrFail();
      const snapshotQuestion = await db.select({ question: attemptQuestionSnapshots }).from(attemptQuestionSnapshots).where(and(eq(attemptQuestionSnapshots.attemptId, attempt.id), eq(attemptQuestionSnapshots.originalQuestionId, input.questionId))).limit(1);
      if (!snapshotQuestion[0]) forbidden("This question is not part of the assessment snapshot.");
      if (input.fileAssetId) {
        const asset = await db.select({ id: fileAssets.id }).from(fileAssets).where(and(eq(fileAssets.id, input.fileAssetId), eq(fileAssets.ownerUserId, ctx.user.id), eq(fileAssets.attemptId, attempt.id), eq(fileAssets.securityStatus, "available"))).limit(1);
        if (!asset[0]) forbidden("The attached file is not owned by this attempt or is unavailable.");
      }
      const values = { attemptId: input.attemptId, questionId: input.questionId, textAnswer: input.textAnswer ?? null, selectedOptionIds: input.selectedOptionIds ?? null, codeAnswer: input.codeAnswer ?? null, language: input.language ?? null, fileAssetId: input.fileAssetId ?? null };
      await db.insert(attemptAnswers).values(values).onDuplicateKeyUpdate({ set: { ...values, savedAt: new Date() } });
      return { savedAt: new Date() };
    }),
    runCode: protectedProcedure.input(z.object({ attemptId: z.number().int().positive(), questionId: z.number().int().positive(), language: z.string().trim().min(1).max(40), code: z.string().max(50000), stdin: z.string().max(10000).nullable().optional() })).mutation(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      await enforceSharedRateLimit({ namespace: "code-execution", subject: `candidate:${ctx.user.id}:attempt:${input.attemptId}`, ...RATE_LIMIT_POLICIES.codeExecution, cost: Math.max(1, Math.ceil(input.code.length / 10_000)) });
      const attempt = await ownedCandidateAttempt(ctx.user.id, input.attemptId);
      if (!canSaveAttemptState(attempt.state) || isAttemptExpired(attempt.expiresAt)) forbidden("This attempt is no longer open for execution.");
      const db = await dbOrFail();
      const row = await db.select().from(attemptQuestionSnapshots).where(and(eq(attemptQuestionSnapshots.attemptId, attempt.id), eq(attemptQuestionSnapshots.originalQuestionId, input.questionId))).limit(1);
      if (!row[0] || row[0].type !== "code") forbidden("This code question is not part of the attempt snapshot.");
      if (row[0].supportedLanguages?.length && !row[0].supportedLanguages.some(value => value.toLowerCase() === input.language.toLowerCase())) forbidden("This language is not enabled for the question.");
      try {
        const result = await executeIsolated(input);
        await db.insert(codeExecutions).values({ requestId: result.requestId, attemptId: input.attemptId, questionId: input.questionId, candidateId: ctx.user.id, language: input.language, codeSha256: hashCode(input.code), status: result.status, stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode, durationMs: result.durationMs });
        await db.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "code.execution_requested", entityType: "attempt", entityId: input.attemptId, detail: `requestId=${result.requestId};status=${result.status}` });
        return result;
      } catch (error) {
        const errorCode = error instanceof Error ? error.message : "runner_unavailable";
        await db.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "code.execution_rejected", entityType: "attempt", entityId: input.attemptId, detail: errorCode.slice(0, 160) });
        throw new TRPCError({ code: errorCode === "language_not_allowed" || errorCode === "code_too_large" ? "BAD_REQUEST" : "SERVICE_UNAVAILABLE", message: "Code execution is unavailable until the isolated runner is configured." });
      }
    }),
    reportTechnicalIssue: protectedProcedure.input(z.object({ attemptId: z.number().int().positive(), reason: z.string().trim().min(5).max(2000) })).mutation(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      const attempt = await ownedCandidateAttempt(ctx.user.id, input.attemptId);
      if (!canReportTechnicalIssue(attempt.state)) forbidden("This attempt can no longer be paused.");
      if (attempt.state === "paused_for_technical_issue") return { success: true, state: "paused_for_technical_issue" as const };
      const db = await dbOrFail();
      const changed = await db.update(testAttempts).set({ state: "paused_for_technical_issue", technicalIssueReason: input.reason }).where(and(eq(testAttempts.id, input.attemptId), eq(testAttempts.state, "in_progress")));
      if (!changed[0].affectedRows) forbidden("This attempt changed state and can no longer be paused.");
      await db.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "attempt.technical_issue_reported", entityType: "attempt", entityId: input.attemptId, detail: input.reason });
      return { success: true, state: "paused_for_technical_issue" as const };
    }),
    submit: protectedProcedure.input(z.object({ attemptId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      await enforceSharedRateLimit({ namespace: "attempt-submit", subject: `candidate:${ctx.user.id}:attempt:${input.attemptId}`, ...RATE_LIMIT_POLICIES.attemptMutation });
      const attempt = await ownedCandidateAttempt(ctx.user.id, input.attemptId);
      if (attempt.state !== "in_progress" && attempt.state !== "paused_for_technical_issue") forbidden("This attempt has already been submitted.");
      if (isAttemptExpired(attempt.expiresAt)) {
        const expiredDb = await dbOrFail();
        await expiredDb.update(testAttempts).set({ state: "expired" }).where(eq(testAttempts.id, input.attemptId));
        forbidden("This attempt expired before submission.");
      }
      const db = await dbOrFail();
      const snapshotQuestions = await db.select().from(attemptQuestionSnapshots).where(eq(attemptQuestionSnapshots.attemptId, attempt.id)).orderBy(attemptQuestionSnapshots.sortOrder);
      if (!snapshotQuestions.length) forbidden("This assessment snapshot is unavailable.");
      const questionRows = snapshotQuestions;
      const answers = await db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, attempt.id));
      const answerMap = new Map(answers.map(answer => [answer.questionId, answer]));
      const autoQuestions = questionRows.filter(question => question.type === "multiple_choice" && question.correctAnswers);
      const earned = autoQuestions.reduce((total, question) => {
        const candidateAnswer = answerMap.get(question.originalQuestionId)?.selectedOptionIds ?? [];
        const isCorrect = candidateAnswer.length === question.correctAnswers!.length && candidateAnswer.every(id => question.correctAnswers!.includes(id));
        return total + (isCorrect ? question.points : 0);
      }, 0);
      const total = autoQuestions.reduce((sum, question) => sum + question.points, 0);
      const autoScore = total ? Math.round((earned / total) * 100) : null;
      const priorityScore = computePriority(autoScore, null, attempt.integrityFlags);
      const submitted = await db.transaction(async tx => {
        const updated = await tx.update(testAttempts).set({ state: "submitted", submittedAt: new Date(), autoScore, priorityScore, applicationStatus: "under review" }).where(and(eq(testAttempts.id, attempt.id), or(eq(testAttempts.state, "in_progress"), eq(testAttempts.state, "paused_for_technical_issue"))));
        if (!updated[0].affectedRows) return false;
        await tx.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "attempt.submitted", entityType: "attempt", entityId: attempt.id, detail: `testVersion=${attempt.testVersion}` });
        await enqueueOutbox({ aggregateType: "attempt", aggregateId: attempt.id, eventType: "attempt.submitted", payload: { attemptId: attempt.id, testId: attempt.testId }, idempotencyKey: `attempt-submitted-${attempt.id}` }, tx);
        return true;
      });
      if (!submitted) {
        const current = await db.select({ state: testAttempts.state }).from(testAttempts).where(eq(testAttempts.id, attempt.id)).limit(1);
        if (current[0]?.state === "submitted" || current[0]?.state === "under_review") return { autoScore: current[0].state === "submitted" ? autoScore : null, priorityScore, applicationStatus: "under review" as const };
        forbidden("This attempt cannot be submitted in its current state.");
      }
      return { autoScore, priorityScore, applicationStatus: "under review" as const };
    }),
    list: protectedProcedure.query(async ({ ctx }) => {
      requireCandidate(ctx.user.role);
      const db = await dbOrFail();
      return db.select({ attempt: testAttempts, test: tests, company: companies }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).innerJoin(companies, eq(tests.companyId, companies.id)).where(eq(testAttempts.candidateId, ctx.user.id)).orderBy(desc(testAttempts.updatedAt));
    }),
  }),
  feedback: router({
    listPublished: protectedProcedure.query(async ({ ctx }) => {
      requireCandidate(ctx.user.role);
      const db = await dbOrFail();
      return db.select({ comment: codeReviewComments, attempt: testAttempts, test: tests, answer: attemptAnswers, question: testQuestions }).from(codeReviewComments).innerJoin(testAttempts, eq(codeReviewComments.attemptId, testAttempts.id)).innerJoin(tests, eq(testAttempts.testId, tests.id)).innerJoin(attemptAnswers, eq(codeReviewComments.attemptAnswerId, attemptAnswers.id)).innerJoin(testQuestions, eq(attemptAnswers.questionId, testQuestions.id)).where(and(eq(testAttempts.candidateId, ctx.user.id), inArray(testAttempts.applicationStatus, ["accepted", "rejected"]))).orderBy(desc(codeReviewComments.createdAt));
    }),
  }),
  appeals: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      requireCandidate(ctx.user.role);
      const db = await dbOrFail();
      return db.select().from(appeals).where(eq(appeals.candidateId, ctx.user.id)).orderBy(desc(appeals.createdAt));
    }),
    create: protectedProcedure.input(z.object({ attemptId: z.number().int().positive(), reason: z.string().trim().min(20).max(4000) })).mutation(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      const attempt = await ownedCandidateAttempt(ctx.user.id, input.attemptId);
      if (!["accepted", "rejected"].includes(attempt.applicationStatus)) forbidden("Appeals open after a final review decision.");
      const db = await dbOrFail();
      const result = await db.insert(appeals).values({ attemptId: input.attemptId, candidateId: ctx.user.id, reason: input.reason });
      await db.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "appeal.created", entityType: "attempt", entityId: input.attemptId, detail: input.reason });
      return { appealId: Number(result[0].insertId), status: "open" as const };
    }),
  }),
  accommodations: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      requireCandidate(ctx.user.role);
      const db = await dbOrFail();
      return db.select().from(accommodations).where(eq(accommodations.candidateId, ctx.user.id)).orderBy(desc(accommodations.createdAt));
    }),
    request: protectedProcedure.input(z.object({ attemptId: z.number().int().positive().nullable().optional(), type: z.enum(["extra_time", "no_camera", "screen_reader", "keyboard_only", "text_scaling", "high_contrast", "language_support", "other"]), details: z.string().trim().max(2000).nullable().optional() })).mutation(async ({ ctx, input }) => {
      requireCandidate(ctx.user.role);
      if (input.attemptId) await ownedCandidateAttempt(ctx.user.id, input.attemptId);
      const db = await dbOrFail();
      const result = await db.insert(accommodations).values({ candidateId: ctx.user.id, attemptId: input.attemptId ?? null, type: input.type, details: input.details ?? null });
      await db.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "accommodation.requested", entityType: "candidate", entityId: ctx.user.id, detail: `${input.type}: ${input.details ?? ""}` });
      return { requestId: Number(result[0].insertId), status: "requested" as const };
    }),
  }),
});

export const accountRouter = router({
  activateCompany: protectedProcedure.input(z.object({
    name: z.string().trim().min(2).max(180),
    slug: z.string().trim().regex(/^[a-z0-9-]+$/).min(2).max(180),
    description: z.string().max(5000).nullable(),
    website: z.string().url().max(500).nullable(),
    industry: z.string().max(120).nullable(),
  })).mutation(async ({ ctx, input }) => {
    if (ctx.user.role === "supervisor") forbidden("Supervisor accounts cannot create company workspaces.");
    const existing = await getCompanyForUser(ctx.user.id);
    if (existing) return { companyId: existing.company.id, activated: false };
    const db = await dbOrFail();
    return db.transaction(async tx => {
      const result = await tx.insert(companies).values(input);
      const companyId = Number(result[0].insertId);
      await tx.insert(companyMembers).values({ companyId, userId: ctx.user.id, memberRole: "owner" });
      await tx.update(users).set({ role: "company" }).where(eq(users.id, ctx.user.id));
      return { companyId, activated: true };
    });
  }),
});

export const companyRouter = router({
  profile: router({
    get: protectedProcedure.query(async ({ ctx }) => {
      requireCompany(ctx.user.role);
      return getCompanyForUser(ctx.user.id);
    }),
    create: protectedProcedure.input(z.object({ name: z.string().trim().min(2).max(180), slug: z.string().trim().regex(/^[a-z0-9-]+$/).max(180), description: z.string().max(5000).nullable(), website: z.string().url().max(500).nullable(), industry: z.string().max(120).nullable() })).mutation(async ({ ctx, input }) => {
      requireCompany(ctx.user.role);
      if (await getCompanyForUser(ctx.user.id)) forbidden("This account already belongs to a company.");
      const db = await dbOrFail();
      return db.transaction(async tx => {
        const result = await tx.insert(companies).values(input);
        const companyId = Number(result[0].insertId);
        await tx.insert(companyMembers).values({ companyId, userId: ctx.user.id, memberRole: "owner" });
        return { companyId };
      });
    }),
    update: protectedProcedure.input(z.object({ name: z.string().trim().min(2).max(180), description: z.string().max(5000).nullable(), website: z.string().url().max(500).nullable(), industry: z.string().max(120).nullable() })).mutation(async ({ ctx, input }) => {
      requireCompany(ctx.user.role);
      const membership = await requireCompanyRole(ctx.user.id, "owner");
      const db = await dbOrFail();
      await db.update(companies).set(input).where(eq(companies.id, membership.company.id));
      return { success: true };
    }),
    uploadLogo: protectedProcedure.input(z.object({ fileName: z.string().trim().min(1).max(300), mimeType: z.string().trim().regex(/^image\/(png|jpeg|webp|svg\+xml)$/).max(160), dataBase64: z.string().min(1).max(3_000_000) })).mutation(async ({ ctx, input }) => {
      requireCompany(ctx.user.role);
      const membership = await requireCompanyRole(ctx.user.id, "owner");
      const data = Buffer.from(input.dataBase64, "base64");
      if (!data.length || data.length > 2 * 1024 * 1024) throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "Company logos must be smaller than 2 MB." });
      const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const stored = await storagePut(`public/companies/${membership.company.id}/logo/${safeName}`, data, input.mimeType);
      const db = await dbOrFail();
      await db.insert(fileAssets).values({ ownerUserId: ctx.user.id, companyId: membership.company.id, category: "company_logo", storageKey: stored.key, originalName: input.fileName, mimeType: input.mimeType, byteSize: data.length });
      await db.update(companies).set({ logoKey: stored.key }).where(eq(companies.id, membership.company.id));
      return { url: `/public-storage/${stored.key}` };
    }),
  }),
  dashboard: protectedProcedure.query(async ({ ctx }) => {
    requireCompany(ctx.user.role);
    const membership = await getCompanyForUser(ctx.user.id);
    if (!membership) return null;
    const db = await dbOrFail();
    const companyId = membership.company.id;
    const [testCount] = await db.select({ value: count() }).from(tests).where(and(eq(tests.companyId, companyId), eq(tests.status, "published")));
    const [attemptCount] = await db.select({ value: count() }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).where(eq(tests.companyId, companyId));
    const [pendingCount] = await db.select({ value: count() }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).where(and(eq(tests.companyId, companyId), eq(testAttempts.applicationStatus, "under review")));
    const [score] = await db.select({ value: avg(testAttempts.reviewerScore) }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).where(eq(tests.companyId, companyId));
    const recent = await db.select({ attempt: testAttempts, test: tests, candidate: { id: users.id, name: users.name } }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).innerJoin(users, eq(testAttempts.candidateId, users.id)).where(and(eq(tests.companyId, companyId), inArray(testAttempts.state, ["submitted", "under_review"]))).orderBy(desc(testAttempts.updatedAt)).limit(6);
    return { company: membership.company, metrics: { publishedTests: testCount.value, attempts: attemptCount.value, pendingReview: pendingCount.value, averagePerformance: Math.round(Number(score.value ?? 0)) }, recent };
  }),
  tests: router({
    create: protectedProcedure.input(z.object({
      title: z.string().trim().min(3).max(220), jobTitle: z.string().trim().min(2).max(180).nullable().optional(), summary: z.string().trim().min(20).max(5000), field: z.string().trim().min(2).max(120), level: z.enum(["junior", "mid", "senior"]), durationMinutes: z.number().int().min(5).max(480), status: z.enum(["draft", "published"]), proctoringMode: z.enum(["none", "optional", "required"]),
      sections: z.array(z.object({ title: z.string().trim().min(2).max(180), instructions: z.string().max(2000).nullable().optional(), questions: z.array(z.object({ type: questionType, prompt: z.string().trim().min(3).max(10000), guidance: z.string().max(3000).nullable().optional(), points: z.number().int().min(1).max(100), options: z.array(z.object({ id: z.string().min(1).max(100), label: z.string().min(1).max(500) })).max(8).nullable().optional(), correctAnswers: z.array(z.string().min(1).max(100)).max(8).nullable().optional(), evaluationGuide: z.string().max(3000).nullable().optional(), starterCode: z.string().max(20000).nullable().optional(), supportedLanguages: z.array(z.string().max(40)).max(10).nullable().optional() })).min(1).max(30) })).min(1).max(12),
    })).mutation(async ({ ctx, input }) => {
      requireCompany(ctx.user.role);
      const membership = await requireCompanyRole(ctx.user.id, "owner");
      const db = await dbOrFail();
      return db.transaction(async tx => {
        const result = await tx.insert(tests).values({ companyId: membership.company.id, title: input.title, jobTitle: input.jobTitle ?? input.title, summary: input.summary, field: input.field, level: input.level, durationMinutes: input.durationMinutes, status: input.status, proctoringMode: input.proctoringMode, version: 1, immutable: input.status === "published", publishedAt: input.status === "published" ? new Date() : null });
        const testId = Number(result[0].insertId);
        for (let sectionIndex = 0; sectionIndex < input.sections.length; sectionIndex += 1) {
          const section = input.sections[sectionIndex];
          const sectionResult = await tx.insert(testSections).values({ testId, title: section.title, instructions: section.instructions ?? null, sortOrder: sectionIndex });
          const sectionId = Number(sectionResult[0].insertId);
          if (section.questions.length) await tx.insert(testQuestions).values(section.questions.map((question, questionIndex) => ({ sectionId, type: question.type, prompt: question.prompt, guidance: question.guidance ?? null, points: question.points, options: question.options ?? null, correctAnswers: question.correctAnswers ?? null, evaluationGuide: question.evaluationGuide ?? null, starterCode: question.starterCode ?? null, supportedLanguages: question.supportedLanguages ?? null, sortOrder: questionIndex })));
        }
        return { testId };
      });
    }),
    mine: protectedProcedure.query(async ({ ctx }) => {
      requireCompany(ctx.user.role);
      const membership = await getCompanyForUser(ctx.user.id);
      if (!membership) return [];
      const db = await dbOrFail();
      return db.select().from(tests).where(eq(tests.companyId, membership.company.id)).orderBy(desc(tests.updatedAt));
    }),
  }),
  attempts: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      requireCompany(ctx.user.role);
      const membership = await getCompanyForUser(ctx.user.id);
      if (!membership) return [];
      const db = await dbOrFail();
      return db.select({ attempt: testAttempts, test: publicTest, candidate: candidateIdentity, profile: candidateReviewProfile }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).innerJoin(users, eq(testAttempts.candidateId, users.id)).leftJoin(candidateProfiles, eq(candidateProfiles.userId, users.id)).where(and(eq(tests.companyId, membership.company.id), inArray(testAttempts.state, ["submitted", "under_review"]))).orderBy(desc(testAttempts.updatedAt));
    }),
    review: protectedProcedure.input(z.object({ attemptId: z.number().int().positive(), score: z.number().int().min(0).max(100), decision: applicationStatus, rationale: z.string().trim().min(10).max(6000), evidenceReference: z.string().trim().max(1000).nullable().optional(), notes: z.string().max(6000).nullable().optional() })).mutation(async ({ ctx, input }) => {
      requireCompany(ctx.user.role);
      const owned = await ownedCompanyAttempt(ctx.user.id, input.attemptId);
      if (owned.attempt.state !== "submitted") forbidden("Only submitted attempts may be reviewed.");
      const db = await dbOrFail();
      const priorityScore = computePriority(owned.attempt.autoScore, input.score, owned.attempt.integrityFlags);
      await db.transaction(async tx => {
        const claimed = await tx.update(testAttempts).set({ state: "under_review", reviewerScore: input.score, applicationStatus: input.decision, priorityScore }).where(and(eq(testAttempts.id, input.attemptId), eq(testAttempts.state, "submitted")));
        if (!claimed[0].affectedRows) forbidden("This attempt is already being reviewed or has already been finalized.");
        await tx.insert(reviews).values({ attemptId: input.attemptId, reviewerUserId: ctx.user.id, score: input.score, decision: input.decision, rationale: input.rationale, evidenceReference: input.evidenceReference ?? null, notes: input.notes ?? input.rationale }).onDuplicateKeyUpdate({ set: { reviewerUserId: ctx.user.id, score: input.score, decision: input.decision, rationale: input.rationale, evidenceReference: input.evidenceReference ?? null, notes: input.notes ?? input.rationale, reviewStatus: "completed" }});
        await tx.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "review.decision_recorded", entityType: "attempt", entityId: input.attemptId, detail: `decision=${input.decision}; rationale=${input.rationale}` });
        await enqueueOutbox({ aggregateType: "attempt", aggregateId: input.attemptId, eventType: "review.decision_recorded", payload: { attemptId: input.attemptId, candidateId: owned.attempt.candidateId, decision: input.decision }, idempotencyKey: `review-decision-${input.attemptId}-${input.decision}` }, tx);
      });
      return { priorityScore };
    }),
    detail: protectedProcedure.input(z.object({ attemptId: z.number().int().positive() })).query(async ({ ctx, input }) => {
      requireCompany(ctx.user.role);
      const owned = await ownedCompanyAttempt(ctx.user.id, input.attemptId);
      if (owned.attempt.state !== "submitted" && owned.attempt.state !== "under_review") forbidden("Attempt details are available after submission.");
      const db = await dbOrFail();
      const snapshotSections = await db.select().from(attemptSectionSnapshots).where(eq(attemptSectionSnapshots.attemptId, input.attemptId)).orderBy(attemptSectionSnapshots.sortOrder);
      const snapshotQuestions = await db.select().from(attemptQuestionSnapshots).where(eq(attemptQuestionSnapshots.attemptId, input.attemptId)).orderBy(attemptQuestionSnapshots.sortOrder);
      if (!snapshotSections.length || !snapshotQuestions.length) forbidden("This assessment snapshot is unavailable.");
      const sections = snapshotSections.map(section => ({ ...section, id: section.originalSectionId }));
      const questions = snapshotQuestions.map(({ correctAnswers: _correctAnswers, evaluationGuide: _evaluationGuide, ...question }) => ({ ...question, id: question.originalQuestionId, sectionId: question.sectionSnapshotId }));
      const answers = await db.select().from(attemptAnswers).where(eq(attemptAnswers.attemptId, input.attemptId));
      const session = await db.select().from(proctoringSessions).where(eq(proctoringSessions.attemptId, input.attemptId)).limit(1);
      const events = session[0] ? await db.select().from(proctoringEvents).where(eq(proctoringEvents.sessionId, session[0].id)).orderBy(proctoringEvents.occurredAt) : [];
      const candidate = await db.select({ user: candidateIdentity, profile: candidateReviewProfile }).from(users).leftJoin(candidateProfiles, eq(candidateProfiles.userId, users.id)).where(eq(users.id, owned.attempt.candidateId)).limit(1);
      return { ...owned, candidate: candidate[0], sections, questions, answers, session: session[0] ?? null, events };
    }),
  }),
});

export const proctoringRouter = router({
  start: protectedProcedure.input(z.object({ attemptId: z.number().int().positive(), consentCamera: z.boolean(), consentScreen: z.boolean(), consentRecording: z.boolean() })).mutation(async ({ ctx, input }) => {
    requireCandidate(ctx.user.role);
    const attempt = await ownedCandidateAttempt(ctx.user.id, input.attemptId);
    if (attempt.state !== "in_progress" || isAttemptExpired(attempt.expiresAt)) forbidden("Proctoring can only start while the attempt is open and unexpired.");
    const db = await dbOrFail();
    const testRow = await db.select().from(tests).where(eq(tests.id, attempt.testId)).limit(1);
    if (!testRow[0] || testRow[0].proctoringMode === "none") forbidden("Proctoring is disabled for this test.");
    const approvedNoCamera = await db.select({ id: accommodations.id }).from(accommodations).where(and(eq(accommodations.candidateId, ctx.user.id), or(isNull(accommodations.attemptId), eq(accommodations.attemptId, input.attemptId)), eq(accommodations.type, "no_camera"), eq(accommodations.status, "approved"))).limit(1);
    const hasNoCameraAccommodation = Boolean(approvedNoCamera[0]);
    if (hasNoCameraAccommodation && input.consentCamera) forbidden("This approved accommodation does not allow camera capture for this attempt.");
    if (testRow[0].proctoringMode === "required" && ((!input.consentCamera && !hasNoCameraAccommodation) || !input.consentScreen || !input.consentRecording)) forbidden("This test requires explicit consent for the configured monitoring sources.");
    if (!input.consentCamera && !input.consentScreen && !input.consentRecording) forbidden("At least one explicit consent is required to start proctoring.");
    await db.insert(proctoringSessions).values({ attemptId: input.attemptId, candidateId: ctx.user.id, consentCamera: input.consentCamera, consentScreen: input.consentScreen, consentRecording: input.consentRecording, consentedAt: new Date() }).onDuplicateKeyUpdate({ set: { consentCamera: input.consentCamera, consentScreen: input.consentScreen, consentRecording: input.consentRecording, consentedAt: new Date(), endedAt: null } });
    const session = await db.select().from(proctoringSessions).where(eq(proctoringSessions.attemptId, input.attemptId)).limit(1);
    return session[0];
  }),
  logEvent: protectedProcedure.input(z.object({ sessionId: z.number().int().positive(), eventType: proctoringEvent, detail: z.string().max(500).nullable().optional() })).mutation(async ({ ctx, input }) => {
    requireCandidate(ctx.user.role);
    const db = await dbOrFail();
    const session = await db.select().from(proctoringSessions).where(and(eq(proctoringSessions.id, input.sessionId), eq(proctoringSessions.candidateId, ctx.user.id))).limit(1);
    if (!session[0] || session[0].endedAt) forbidden("The monitoring session is no longer active.");
    const attempt = await db.select({ state: testAttempts.state, expiresAt: testAttempts.expiresAt }).from(testAttempts).where(eq(testAttempts.id, session[0].attemptId)).limit(1);
    if (!attempt[0] || attempt[0].state !== "in_progress" || isAttemptExpired(attempt[0].expiresAt)) forbidden("Monitoring events are only accepted for an open and unexpired attempt.");
    await db.insert(proctoringEvents).values({ sessionId: input.sessionId, eventType: input.eventType, detail: input.detail ?? null });
    if (isIntegrityFlagEvent(input.eventType)) await db.update(testAttempts).set({ integrityFlags: sql`${testAttempts.integrityFlags} + 1` }).where(eq(testAttempts.id, session[0].attemptId));
    await db.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "proctoring.technical_signal", entityType: "proctoring_session", entityId: input.sessionId, detail: `${input.eventType}: contextual signal only` });
    return { success: true };
  }),
  finish: protectedProcedure.input(z.object({ sessionId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    requireCandidate(ctx.user.role);
    const db = await dbOrFail();
    const rows = await db.select().from(proctoringSessions).where(and(eq(proctoringSessions.id, input.sessionId), eq(proctoringSessions.candidateId, ctx.user.id))).limit(1);
    if (!rows[0]) forbidden();
    const attempt = await db.select({ state: testAttempts.state }).from(testAttempts).where(eq(testAttempts.id, rows[0].attemptId)).limit(1);
    if (!attempt[0] || (attempt[0].state !== "in_progress" && attempt[0].state !== "paused_for_technical_issue")) return { success: true };
    await db.update(proctoringSessions).set({ endedAt: new Date() }).where(eq(proctoringSessions.id, input.sessionId));
    return { success: true };
  }),
});

export const fileRouter = router({
  listMine: protectedProcedure.query(async ({ ctx }) => {
    const db = await dbOrFail();
    const asset = { id: fileAssets.id, attemptId: fileAssets.attemptId, category: fileAssets.category, originalName: fileAssets.originalName, mimeType: fileAssets.mimeType, byteSize: fileAssets.byteSize, securityStatus: fileAssets.securityStatus, createdAt: fileAssets.createdAt };
    if (ctx.user.role === "candidate") {
      return db.select({ asset, test: tests, company: companies }).from(fileAssets).leftJoin(testAttempts, eq(fileAssets.attemptId, testAttempts.id)).leftJoin(tests, eq(testAttempts.testId, tests.id)).leftJoin(companies, eq(tests.companyId, companies.id)).where(eq(fileAssets.ownerUserId, ctx.user.id)).orderBy(desc(fileAssets.createdAt));
    }
    if (ctx.user.role === "company") {
      const membership = await getCompanyForUser(ctx.user.id);
      if (!membership) return [];
        return db.select({ asset, test: tests, company: companies }).from(fileAssets).innerJoin(testAttempts, eq(fileAssets.attemptId, testAttempts.id)).innerJoin(tests, eq(testAttempts.testId, tests.id)).innerJoin(companies, eq(tests.companyId, companies.id)).where(and(eq(tests.companyId, membership.company.id), inArray(testAttempts.state, ["submitted", "under_review"]))).orderBy(desc(fileAssets.createdAt));
    }
    return db.select({ asset, test: tests, company: companies }).from(fileAssets).leftJoin(testAttempts, eq(fileAssets.attemptId, testAttempts.id)).leftJoin(tests, eq(testAttempts.testId, tests.id)).leftJoin(companies, eq(tests.companyId, companies.id)).orderBy(desc(fileAssets.createdAt)).limit(100);
  }),
  upload: protectedProcedure.input(z.object({ attemptId: z.number().int().positive(), category: z.enum(["evidence", "code_project", "camera_recording", "screen_recording"]), fileName: z.string().trim().min(1).max(300), mimeType: z.string().trim().min(3).max(160), dataBase64: z.string().min(1).max(14_000_000) })).mutation(async ({ ctx, input }) => {
    await enforceSharedRateLimit({ namespace: "file-upload", subject: `candidate:${ctx.user.id}:attempt:${input.attemptId}`, ...RATE_LIMIT_POLICIES.fileUpload, cost: Math.max(1, Math.ceil(input.dataBase64.length / 1_000_000)) });
    const attempt = await ownedCandidateAttempt(ctx.user.id, input.attemptId);
    requireCandidate(ctx.user.role);
    const data = Buffer.from(input.dataBase64, "base64");
    if (!data.length || data.length > 10 * 1024 * 1024) throw new TRPCError({ code: "PAYLOAD_TOO_LARGE", message: "Files must be smaller than 10 MB." });
    const allowedMimeTypes = new Set(["application/pdf", "text/plain", "image/png", "image/jpeg", "image/webp", "video/webm", "video/mp4"]);
    if (!allowedMimeTypes.has(input.mimeType)) throw new TRPCError({ code: "BAD_REQUEST", message: "This file type is not allowed for assessment evidence." });
    if (!hasValidFileSignature(data, input.mimeType)) throw new TRPCError({ code: "BAD_REQUEST", message: "File content does not match the declared type." });
    const sha256 = createHash("sha256").update(data).digest("hex");
    const safeName = input.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const stored = await storagePut(`attempts/${attempt.id}/${ctx.user.id}/${safeName}`, data, input.mimeType);
    const db = await dbOrFail();
    const assetId = await db.transaction(async tx => {
      // Retention periods are policy/legal inputs, not an implementation default.
      // Keep the asset non-expiring until an approved category policy is configured.
      const result = await tx.insert(fileAssets).values({ ownerUserId: ctx.user.id, attemptId: attempt.id, category: input.category, storageKey: stored.key, originalName: input.fileName, mimeType: input.mimeType, byteSize: data.length, sha256, securityStatus: "pending", expiresAt: null });
      const createdAssetId = Number(result[0].insertId);
      await tx.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "file.uploaded_pending_security", entityType: "file_asset", entityId: createdAssetId, detail: `category=${input.category};sha256=${sha256}` });
      await enqueueOutbox({ aggregateType: "file_asset", aggregateId: createdAssetId, eventType: "file.uploaded", payload: { assetId: createdAssetId, attemptId: attempt.id }, idempotencyKey: `file-uploaded-${createdAssetId}` }, tx);
      return createdAssetId;
    });
    if (input.category === "camera_recording") await db.update(proctoringSessions).set({ cameraRecordingAssetId: assetId }).where(eq(proctoringSessions.attemptId, attempt.id));
    if (input.category === "screen_recording") await db.update(proctoringSessions).set({ screenRecordingAssetId: assetId }).where(eq(proctoringSessions.attemptId, attempt.id));
    return { assetId, fileName: input.fileName, securityStatus: "pending" as const };
  }),
  reviewSecurity: protectedProcedure.input(z.object({ assetId: z.number().int().positive(), status: z.enum(["pending", "available", "quarantined", "rejected"]) })).mutation(async ({ ctx, input }) => {
    requireSupervisor(ctx.user.role);
    const db = await dbOrFail();
    const current = await db.select({ securityStatus: fileAssets.securityStatus, scannerVerdict: fileAssets.scannerVerdict }).from(fileAssets).where(eq(fileAssets.id, input.assetId)).limit(1);
    if (!current[0]) throw new TRPCError({ code: "NOT_FOUND", message: "File not found." });
    if (input.status === "available" && current[0].scannerVerdict !== "clean") forbidden("A file must have a clean malware scan before it can be made available.");
    const result = await db.update(fileAssets).set({ securityStatus: input.status }).where(eq(fileAssets.id, input.assetId));
    if (!result[0].affectedRows) throw new TRPCError({ code: "NOT_FOUND", message: "File not found." });
    await db.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "file.security_status_changed", entityType: "file_asset", entityId: input.assetId, detail: `status=${input.status}` });
    return { success: true, status: input.status };
  }),
  secureAccess: protectedProcedure.input(z.object({ assetId: z.number().int().positive() })).query(async ({ ctx, input }) => {
    const db = await dbOrFail();
    const asset = await db.select().from(fileAssets).where(eq(fileAssets.id, input.assetId)).limit(1);
    if (!asset[0]) throw new TRPCError({ code: "NOT_FOUND", message: "File not found." });
    let companyMember = false;
    if (asset[0].attemptId) {
      const attempt = await db.select({ attempt: testAttempts, test: tests }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).where(eq(testAttempts.id, asset[0].attemptId)).limit(1);
      if (attempt[0] && ctx.user.role === "company" && !["submitted", "under_review"].includes(attempt[0].attempt.state)) forbidden("Attempt assets are unavailable before submission.");
      companyMember = Boolean(attempt[0] && await isCompanyMember(ctx.user.id, attempt[0].test.companyId));
    }
    const allowed = canAccessAttemptAsset({ role: ctx.user.role, requestingUserId: ctx.user.id, assetOwnerUserId: asset[0].ownerUserId, isCompanyMember: companyMember });
    if (!allowed) forbidden();
    if (asset[0].securityStatus !== "available" || (asset[0].expiresAt && asset[0].expiresAt.getTime() < Date.now())) forbidden("This file is not currently available.");
    await db.insert(auditLogs).values({ actorUserId: ctx.user.id, action: "file.secure_access", entityType: "file_asset", entityId: asset[0].id, detail: `category=${asset[0].category}` });
    const url = await storageGetSignedUrl(asset[0].storageKey);
    return { url, fileName: asset[0].originalName, mimeType: asset[0].mimeType };
  }),
});

export const notificationRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const db = await dbOrFail();
    return db.select().from(notifications).where(eq(notifications.userId, ctx.user.id)).orderBy(desc(notifications.createdAt));
  }),
  markRead: protectedProcedure.input(z.object({ notificationId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
    const db = await dbOrFail();
    const result = await db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, input.notificationId), eq(notifications.userId, ctx.user.id)));
    if (!result[0].affectedRows) forbidden();
    return { success: true };
  }),
});

export const supervisorRouter = router({
  overview: supervisorProcedure.query(async () => {
    const db = await dbOrFail();
    const [candidateCount] = await db.select({ value: count() }).from(users).where(eq(users.role, "candidate"));
    const [companyCount] = await db.select({ value: count() }).from(companies);
    const [testCount] = await db.select({ value: count() }).from(tests);
    const [attemptCount] = await db.select({ value: count() }).from(testAttempts);
    return { candidateCount: candidateCount.value, companyCount: companyCount.value, testCount: testCount.value, attemptCount: attemptCount.value };
  }),
  attempts: supervisorProcedure.query(async () => {
    const db = await dbOrFail();
    return db.select({ attempt: testAttempts, test: publicTest, candidate: candidateIdentity, company: publicCompany }).from(testAttempts).innerJoin(tests, eq(testAttempts.testId, tests.id)).innerJoin(users, eq(testAttempts.candidateId, users.id)).innerJoin(companies, eq(tests.companyId, companies.id)).orderBy(desc(testAttempts.updatedAt)).limit(100);
  }),
});
