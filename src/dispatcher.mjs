// cloudbase-timer-task-queue: the timer handler.
// Deps are injected so the handler runs without any cloud SDK:
//   deps = {
//     listTasks:   async () => [task, ...],
//     claimTask:   async (task, now) => void,
//     callModel:   async (taskText) => ({ summary, usageTokens }),
//     writeSummary: async (record) => void,
//     now:         () => epochMs,
//     leaseMs:     number (optional),
//     summaryCapChars: number (optional),
//   }
//
// The integrator wires these five functions to its own platform
// (database collection + model call). Nothing here imports a SDK.

import { buildSummaryRecord, parseWordLimit, pickNextTask, truncateSummary } from "./pure.mjs";

export async function runOnce(deps) {
  const now = deps.now();
  const leaseMs = deps.leaseMs ?? 120000;
  const tasks = await deps.listTasks();
  const task = pickNextTask(tasks, now, leaseMs);
  // Empty queue (or nothing claimable): return immediately.
  // No model call, no write, no cost.
  if (!task) return { skipped: true };

  await deps.claimTask(task, now);
  const { summary, usageTokens } = await deps.callModel(task.task);
  const limit = parseWordLimit(task.task);
  const cap = deps.summaryCapChars ?? 400;
  const effectiveLimit = limit ?? cap;
  const finalSummary = truncateSummary(summary, effectiveLimit);
  const record = buildSummaryRecord(task, finalSummary, usageTokens, now);
  await deps.writeSummary(record);
  return { skipped: false, taskId: task.id, summaryChars: finalSummary.length, usageTokens: record.usageTokens };
}
