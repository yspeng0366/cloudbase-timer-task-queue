// cloudbase-timer-task-queue: pure helpers.
// No I/O, no clock, no cloud SDK: every function takes its inputs
// explicitly so the queue logic is deterministic and testable.
//
// Task document: { id, task, status, createdAt, claimedAt? }
// status is one of: pending | claimed | done.

export const MAX_LIMIT_PARSE_CHARS = 500;
export const DEFAULT_LEASE_MS = 120000;

// ---------------------------------------------------------------------------
// Word-limit parsing
// ---------------------------------------------------------------------------

// Only the head (first 60 chars) and tail (last 60 chars) of the task
// text are searched for a limit like "30 字以内" / "30 字以下".
// Inputs over MAX_LIMIT_PARSE_CHARS are never parsed: a long task that
// merely quotes an example must not accidentally set a limit.
const LIMIT_RE = /(\d+)\s*字\s*(?:以内|以下)/;

function searchWindow(text) {
  const head = text.slice(0, 60);
  const tail = text.length > 60 ? text.slice(-60) : "";
  return head + "\n" + tail;
}

export function parseWordLimit(text) {
  if (typeof text !== "string" || text.length === 0) return null;
  if (text.length > MAX_LIMIT_PARSE_CHARS) return null;
  const m = searchWindow(text).match(LIMIT_RE);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function truncateSummary(text, limit) {
  if (typeof text !== "string") return "";
  if (limit === null || limit === undefined) return text;
  // Hard truncate, even mid-word: a cut-off summary is a visible
  // signal the limit bit, not a silent rewrite.
  return text.length <= limit ? text : text.slice(0, limit);
}

// ---------------------------------------------------------------------------
// Claiming
// ---------------------------------------------------------------------------

function isClaimStale(task, now, leaseMs) {
  if (task.status !== "claimed") return false;
  if (typeof task.claimedAt !== "number") return true;
  return now - task.claimedAt > leaseMs;
}

export function pickNextTask(tasks, now, leaseMs = DEFAULT_LEASE_MS) {
  const sorted = [...tasks].sort((a, b) => a.createdAt - b.createdAt);
  const pending = sorted.find((t) => t.status === "pending");
  if (pending) return pending;
  // No pending task: a stale claim is reclaimable so a crashed run
  // never loses the task forever.
  return sorted.find((t) => isClaimStale(t, now, leaseMs)) ?? null;
}

export function shouldSkipRun(tasks, now, leaseMs = DEFAULT_LEASE_MS) {
  return pickNextTask(tasks, now, leaseMs) === null;
}

// ---------------------------------------------------------------------------
// Summary record (the only place that shapes the written record)
// ---------------------------------------------------------------------------

export function buildSummaryRecord(task, summary, usageTokens, now) {
  return {
    taskId: task.id,
    summary,
    usageTokens: usageTokens ?? 0,
    status: "done",
    finishedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Config (strict subset parser, mirroring the Python shells)
// ---------------------------------------------------------------------------

function scalar(raw) {
  const s = raw.trim();
  if (s === "true" || s === "True") return true;
  if (s === "false" || s === "False") return false;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (s.length >= 2 && s[0] === s[s.length - 1] && (s[0] === "'" || s[0] === '"')) {
    return s.slice(1, -1);
  }
  return s;
}

export function parseConfig(text) {
  const config = {};
  let section = null;
  for (const [index, line] of text.split("\n").entries()) {
    const lineno = index + 1;
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.length - line.trimStart().length;
    const stripped = line.trim();
    if (indent === 0 && stripped.endsWith(":") && !stripped.slice(0, -1).includes(" ")) {
      section = stripped.slice(0, -1);
      config[section] = {};
      continue;
    }
    if (indent === 2 && section !== null && stripped.includes(":")) {
      const [key, ...rest] = stripped.split(":");
      const k = key.trim();
      const value = rest.join(":").trim();
      if (!k || k.includes(" ")) throw new Error(`line ${lineno}: bad key ${k}`);
      config[section][k] = scalar(value);
      continue;
    }
    if (indent === 0 && stripped.includes(":")) {
      const [key, ...rest] = stripped.split(":");
      const k = key.trim();
      const value = rest.join(":").trim();
      if (!k || k.includes(" ")) throw new Error(`line ${lineno}: bad key ${k}`);
      section = null;
      config[k] = scalar(value);
      continue;
    }
    throw new Error(`line ${lineno}: cannot parse ${JSON.stringify(line)}`);
  }
  return config;
}
