# cloudbase-timer-task-queue

A chat-driven serverless task queue: the user sends a task in a
chat, an assistant writes it as a document into a queue
collection, and a one-minute timer trigger wakes a cloud function
that claims the oldest pending task, runs the model, and writes the
summary back. No server, no polling client, no dependency: the
dispatcher is pure functions plus one thin handler, Node 22+
only (built-in test runner, no packages).

This repository is only the shell: the queue helpers, the
word-limit parser, the timer handler skeleton and the config
shape. It does not call any cloud SDK and holds no credentials —
the integrator wires `deps` (database + model) to its own
platform. No real accounts, no real tasks, no keys.

## Where the idea comes from

A chat assistant that can only act while the user is talking
cannot run long or scheduled work — and asking the user to open a
console, log in and press a button for every task defeats the
point. The queue inverts the direction: the assistant writes
tasks, the cloud wakes itself up.

The shape that actually worked, distilled from running such a
queue on a WeChat CloudBase environment for real:

- **The queue is the interface.** The chat side only ever writes
  one document (`{ task, status: "pending", createdAt }`) and
  reads one summary back. It never calls the model, never touches
  the console, and the user never opens anything.
- **One-minute timer, zero-cost idle.** The trigger fires every
  minute; with an empty queue the handler returns immediately —
  no model call, no write, no cost. A run that does nothing costs
  nothing, so the timer can stay on permanently.
- **Claim with a lease, not a lock.** The handler claims the
  oldest pending task and stamps a lease time. A claim whose lease
  expired is reclaimable, so a crashed run does not lose the task
  forever — the next minute picks it up again.
- **Word limits are parsed, then enforced.** A task may say
  "30 字以内" at its head or tail; the parser reads that number
  and the summary is hard-truncated to it, even mid-word. Inputs
  over 500 characters are never parsed for limits, so a long task
  that merely quotes an example cannot accidentally set one.
- **Summaries are capped twice.** The model is asked for a short
  summary and the result is truncated again on write, so a
  runaway answer can never bloat the record the chat side reads.

## Architecture

```
config.example.yaml   environment, collections, trigger (examples only)
src/pure.mjs          pure helpers: limit parsing, truncation, claiming
src/dispatcher.mjs    runOnce(deps): the timer handler, deps injected
test/pure.test.mjs    node:test tests for every helper + the handler
```

Flow: `timer fires -> runOnce(deps) -> pickNextTask() -> null?
return { skipped: true } : claim -> model(task) -> truncate ->
write summary -> mark done`.

A task document is a plain object:

```js
{ id: "example-id", task: "summarise this", status: "pending",
  createdAt: 1700000000 }
```

`status` is one of `pending`, `claimed`, `done`. `deps` is the
integrator's wiring: `{ listTasks, claimTask, callModel,
writeSummary, now }` — see `src/dispatcher.mjs` for the exact
shape. Nothing in this repo imports a cloud SDK.

## Config

Copy `config.example.yaml` to `config.yaml` and fill in your own
values. All names, numbers and model ids in the example are
examples. See the example file for the shape: environment and
collection names, trigger interval, claim lease, model id,
summary caps and timeouts.

Run the tests with:

```
node --test test/pure.test.mjs
```

## Lessons baked into the interfaces

- `pickNextTask()` takes the task list and a `now` timestamp,
  never the clock, so claiming and lease expiry are deterministic
  and testable without waiting a minute.
- `parseWordLimit()` only looks at the head and tail of the task
  text, and refuses inputs over 500 characters, so a quoted
  example in the middle of a long task cannot set a limit.
- `truncateSummary()` hard-truncates at the limit and says so in
  the docs — a summary that ends mid-word is a visible signal
  the limit bit, not a silent rewrite.
- `runOnce()` returns `{ skipped: true }` on an empty queue
  before touching the model, so the idle path is provable from
  the return value alone.
- `buildSummaryRecord()` is the only place that shapes the
  written record, so the chat side can rely on its fields.
- `parseConfig()` is a strict subset parser: a line it does not
  understand raises instead of silently mis-configuring the
  trigger.

## What makes this different

Timer-triggered cloud functions and task queues both exist, but
they are usually built the other way round: a dashboard or an API
enqueues work, and a human watches a console. This is the
chat-first shape: the only writer is a chat assistant, the only
reader is the same chat, the timer is the only scheduler, and the
idle run is provably free. It is not a general job queue — it is
one narrow pattern for "send a task in chat, get a summary back",
with the cost and failure behaviour of that pattern nailed down.

## License

MIT (see LICENSE)
