# Inbox admission and resource ownership

Root/CLI/orchestration rules apply. These contracts also bind Operation completion,
platform repositories and other consumers outside this directory.

- Receipts coalesce into one intent when idle, unpaused and released; busy Sessions wait
  for normal release. Claim requires a wakeable result and freezes all available members.
  Later arrivals wait; pause, empty queues and duplicates cannot wake.
- `service.ts` is native Effect v4. Scope owns its signal/fibers and repository connection;
  one per-Session admission covers Stop, fresh input acceptance and actual transport start.
  Core imports no platform/consumers; registered bridges execute. Submit/settle through execution owners.
- Inbox-aware Stop pauses/cancels queued eligibility; legacy Stop only cancels execution.
  Pause blocks only automatic wakes; fresh human and Agent-chat input both clear it. New
  acceptance cannot revive a canceled execution or discard an already prepared human input.
- Fixed batch claims and submission fence precede synchronous transport start under the
  same gate, with no await between. Post-fence uncertainty never replays, including
  human-plus-batch stale-ACP recovery. Retry failed settlement only, never the request.
- Physical request/resource release differs from waiter exit and Scope close. Keep immutable
  execution IDs, shared close receipts, full Cause and retained recovery owners. Unknown
  release blocks successors. Independent recovery proves release before clearing the slot.
  Persist acquisition-incomplete before every sandbox spawn, then union spawned roots of every
  Session the execution owns. Only explicitly complete identities can prove restart release;
  legacy snapshots and interrupted journaling stay blocked. Coordinator recovery calls
  `recoverClose`, not the cached failed `close`; never replay transport. Release finishes
  input; a still-pending turn `withdraw`s before submit/acquisition.
- Inbox v2 removes Delivery APIs/data, not Operations/retired IDs. Missing journals stay
  blocked. Live-profile offline recovery holds the Host lease, probes every known root, and
  requires all-resource attestation plus snapshot CAS, including orphan blocks. Retire only
  uncertain input, preserve queued input/results, and pause atomically; no replay/wake.
  Inspection is read-only. Keep pause/unknown/resource evidence and monotonic sequences.
  Host v3 rejects old workers before storage; end prior Workers before handoff. Passive results are not busy.
- Authenticated separate-profile restore is a different owner: hold its Host lease, validate
  catalog/machine scope and sync a complete SQLite recovery copy before retiring copied work
  atomically. Preserve completed results, old input tombstones and resource evidence; never
  probe/kill/adopt recorded PIDs or manufacture a physical release. Retire copied bindings,
  block old automatic wakes and permit fresh explicit inputs. Original-profile shutdown and
  transactional activation remain separate prerequisites; preparation never activates a stage.
  See [decision](../../../../../.agents/notes/implemented/feature/2026-10-30-desktop-restored-operations.md).
