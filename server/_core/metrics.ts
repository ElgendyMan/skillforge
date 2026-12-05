const counters = new Map<string, number>();
const startedAt = Date.now();

export function incrementMetric(name: string, value = 1) {
  if (!/^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(name)) return;
  counters.set(name, (counters.get(name) ?? 0) + Math.max(0, value));
}

export function renderMetrics() {
  const lines = [`skillforge_process_uptime_seconds ${Math.floor((Date.now() - startedAt) / 1000)}`];
  for (const [name, value] of Array.from(counters.entries())) lines.push(`${name} ${value}`);
  return `${lines.join("\n")}\n`;
}

export const metrics = {
  authorizationDenied: () => incrementMetric("skillforge_authorization_denied_total"),
  rateLimitRejected: () => incrementMetric("skillforge_rate_limit_rejected_total"),
  outboxRetry: () => incrementMetric("skillforge_outbox_retry_total"),
  outboxDead: () => incrementMetric("skillforge_outbox_dead_letter_total"),
  retentionFailure: () => incrementMetric("skillforge_retention_delete_failure_total"),
};
