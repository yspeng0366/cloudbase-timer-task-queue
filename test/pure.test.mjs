// Tests for cloudbase-timer-task-queue pure helpers + handler.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildSummaryRecord,
  parseConfig,
  parseWordLimit,
  pickNextTask,
  shouldSkipRun,
  truncateSummary,
} from "../src/pure.mjs";
import { runOnce } from "../src/dispatcher.mjs";

const task = (id, status, createdAt, extra = {}) => ({
  id,
  task: `task ${id}`,
  status,
  createdAt,
  ...extra,
});

describe("parseWordLimit", () => {
  it("reads a limit at the head", () => {
    assert.equal(parseWordLimit("30字以内：把这段话缩写"), 30);
    assert.equal(parseWordLimit("请用 50 字以下概括"), 50);
  });
  it("reads a limit at the tail", () => {
    assert.equal(parseWordLimit("把这段话缩写，30字以内"), 30);
  });
  it("returns null with no limit", () => {
    assert.equal(parseWordLimit("把这段话缩写"), null);
    assert.equal(parseWordLimit(""), null);
  });
  it("refuses inputs over 500 chars", () => {
    const long = "x".repeat(510) + "30字以内";
    assert.equal(parseWordLimit(long), null);
  });
  it("ignores a limit quoted mid-text", () => {
    // Quote sits outside both the head and tail windows.
    const text = "填".repeat(70)
      + "例如有人写 30字以内 但这不是要求"
      + "充".repeat(70);
    assert.equal(parseWordLimit(text), null);
  });
});

describe("truncateSummary", () => {
  it("passes short text through", () => {
    assert.equal(truncateSummary("abc", 30), "abc");
  });
  it("hard-truncates over the limit, even mid-word", () => {
    assert.equal(truncateSummary("abcdefghij", 3), "abc");
  });
  it("no limit means no truncation", () => {
    assert.equal(truncateSummary("abcdefghij", null), "abcdefghij");
  });
});

describe("pickNextTask", () => {
  it("picks the oldest pending task", () => {
    const tasks = [task("b", "pending", 200), task("a", "pending", 100)];
    assert.equal(pickNextTask(tasks, 1000).id, "a");
  });
  it("returns null when everything is done", () => {
    const tasks = [task("a", "done", 100)];
    assert.equal(pickNextTask(tasks, 1000), null);
  });
  it("reclaims a stale claim", () => {
    const tasks = [task("a", "claimed", 100, { claimedAt: 1000 })];
    assert.equal(pickNextTask(tasks, 200000).id, "a");
  });
  it("does not reclaim a fresh claim", () => {
    const tasks = [task("a", "claimed", 100, { claimedAt: 199000 })];
    assert.equal(pickNextTask(tasks, 200000), null);
  });
  it("prefers pending over a stale claim", () => {
    const tasks = [
      task("old", "claimed", 50, { claimedAt: 1000 }),
      task("new", "pending", 100),
    ];
    assert.equal(pickNextTask(tasks, 200000).id, "new");
  });
});

describe("shouldSkipRun", () => {
  it("skips on an empty queue", () => {
    assert.equal(shouldSkipRun([], 1000), true);
  });
  it("does not skip with a pending task", () => {
    assert.equal(shouldSkipRun([task("a", "pending", 100)], 1000), false);
  });
});

describe("buildSummaryRecord", () => {
  it("shapes the written record", () => {
    const rec = buildSummaryRecord(task("a", "pending", 100), "ok", 97, 5000);
    assert.deepEqual(rec, {
      taskId: "a",
      summary: "ok",
      usageTokens: 97,
      status: "done",
      finishedAt: 5000,
    });
  });
});

describe("runOnce", () => {
  it("skips without touching the model on an empty queue", async () => {
    let modelCalls = 0;
    const deps = {
      listTasks: async () => [],
      claimTask: async () => {},
      callModel: async () => { modelCalls++; return { summary: "x", usageTokens: 1 }; },
      writeSummary: async () => {},
      now: () => 1000,
    };
    const result = await runOnce(deps);
    assert.deepEqual(result, { skipped: true });
    assert.equal(modelCalls, 0);
  });

  it("claims, summarises, truncates to the task limit and writes back", async () => {
    const claimed = [];
    const written = [];
    const deps = {
      listTasks: async () => [
        { id: "t1", task: "30字以内：缩写这段", status: "pending", createdAt: 100 },
      ],
      claimTask: async (t, now) => { claimed.push([t.id, now]); },
      callModel: async () => ({ summary: "0123456789".repeat(5), usageTokens: 42 }),
      writeSummary: async (rec) => { written.push(rec); },
      now: () => 5000,
    };
    const result = await runOnce(deps);
    assert.equal(result.skipped, false);
    assert.equal(result.taskId, "t1");
    assert.deepEqual(claimed, [["t1", 5000]]);
    assert.equal(written.length, 1);
    assert.equal(written[0].summary.length, 30);
    assert.equal(written[0].status, "done");
    assert.equal(written[0].usageTokens, 42);
  });
});

describe("parseConfig", () => {
  it("parses the example shape", () => {
    const text = [
      "queue:",
      "  env_id: example-env-xxxxxxxx",
      "  task_collection: task_queue",
      "trigger:",
      "  interval_seconds: 60",
      "",
    ].join("\n");
    const cfg = parseConfig(text);
    assert.equal(cfg.queue.env_id, "example-env-xxxxxxxx");
    assert.equal(cfg.queue.task_collection, "task_queue");
    assert.equal(cfg.trigger.interval_seconds, 60);
  });
  it("rejects an unknown line", () => {
    assert.throws(() => parseConfig("this is not config\n"), /cannot parse/);
  });
});
