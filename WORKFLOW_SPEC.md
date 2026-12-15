# Squirrel Workflow Contract

**Status:** First deterministic contract, 2026-12-03.  
**Scope:** Local workflow rules executed from committed outbox events or durable interval ticks; no AI or arbitrary code is required.

## Runtime boundaries

- A trigger is one exact `eventType` emitted by the Core outbox, a fixed interval from 1 to 10,080 minutes, or a recurring five-field cron expression evaluated in an IANA time zone. Cron supports numeric values, lists, ascending ranges, steps, month/day names and common calendar macros; `L`, `W`, `#`, `?` and seconds fields are not supported. The time zone is optional and defaults to `UTC` for old and new definitions.
- Workflow/system control events (`workflow.*` and `system.*`) cannot trigger workflows, preventing approval, definition and operational replay events from recursively spawning runs.
- Workflow definitions are versioned structured data. The host validates every definition and owns all permissions and state transitions.
- Conditions read only a small allowlist of event fields and use typed comparisons. Definitions cannot contain JavaScript, SQL, shell, JSONPath, network destinations, or arbitrary expressions.
- Steps are `condition`, `approval`, `email_draft`, `brain_rewrite`, `email_send` and `notification`. Notifications are persisted in Squirrel; these steps do not change inventory or external systems.
- Validation and workflow execution remain deterministic. An optional local Brain review requires an explicit admin request.

## Definition schema, version 1

```json
{
  "schemaVersion": 1,
  "id": "inventory.review-count-variance",
  "name": "Review count variances",
  "trigger": { "eventType": "inventory.count.post" },
  "steps": [
    {
      "id": "variance-only",
      "kind": "condition",
      "field": "event.payload.details.variance",
      "operator": "not_equals",
      "value": "0"
    },
    {
      "id": "manager-review",
      "kind": "approval",
      "message": "Review this inventory count adjustment.",
      "expiresAfterMinutes": 1440
    },
    {
      "id": "notify-reviewer",
      "kind": "notification",
      "severity": "warning",
      "title": "Count adjustment approved",
      "message": "A reviewed count adjustment is ready for follow-up."
    }
  ]
}
```

An interval-triggered definition uses the same step contract:

```json
{
  "schemaVersion": 1,
  "id": "inventory.hourly-summary",
  "name": "Hourly inventory summary",
  "trigger": { "type": "interval", "everyMinutes": 60 },
  "steps": [
    { "id": "notify", "kind": "notification", "severity": "info", "title": "Inventory check", "message": "The scheduled check ran." }
  ]
}
```

A cron-triggered definition uses the same step contract. This example runs at 09:00 in Berlin on weekdays:

```json
{
  "schemaVersion": 1,
  "id": "inventory.weekday-check",
  "name": "Weekday inventory check",
  "trigger": { "type": "cron", "expression": "0 9 * * MON-FRI", "timeZone": "Europe/Berlin" },
  "steps": [
    { "id": "notify", "kind": "notification", "severity": "info", "title": "Inventory check", "message": "The scheduled check ran." }
  ]
}
```

Day-of-month and day-of-week follow the common cron rule: when both are restricted, either may match; when either starts with `*`, both fields must match. A delayed tick skips missed cron times and schedules the next matching local calendar minute after processing, avoiding catch-up bursts. A local time skipped by a daylight-saving transition does not run; a repeated local time during a clock rollback runs at each matching instant.

The supported condition operators are `equals`, `not_equals`, `greater_than`, `greater_or_equal`, `less_than`, `less_or_equal`, and `contains`. Ordered comparisons accept finite JSON numbers only; `contains` accepts strings only. Field paths are restricted to event metadata, the actor ID, and one key under `event.payload.details`.

Definitions allow 1–20 uniquely named steps. Unknown properties, unknown step kinds/operators, duplicate IDs, unsafe field paths, non-finite numbers, oversized text and mismatched trigger events are rejected.

## Execution and state

1. Activating an interval or cron workflow enqueues a version-bound durable tick. Updating or deactivating it cancels pending ticks; a tick for an old or inactive version completes as a no-op.
2. The worker atomically claims due outbox events and scheduled jobs. Delivery is at-least-once.
3. Each active event workflow matching its exact event type, or the exact active workflow version named by a tick, creates at most one run per `(tenant, workflow, event)`; the run stores the exact definition and event snapshots.
4. Interval and cron ticks create deterministic audit/outbox events and runs in one transaction. Retry after lease loss reuses the same event ID and schedules one next tick. Missed intervals or cron times are skipped rather than replayed in a burst.
5. Conditions are evaluated in order. A false condition marks the run skipped and prevents later steps from running.
6. An approval pauses the run. Its digest binds the approval to the definition version, event ID, step and message. Creating the approval enqueues a durable scheduled expiry job in the same transaction. An authorized human decision cancels a still-pending job and produces an immutable decision record.
7. The expiry handler rechecks the approval and run in a transaction. If a stale job runs after a decision, it completes as a no-op. If the approval is still pending and due, expiry and skipped later steps are recorded atomically.
8. Notifications are persisted with a unique `(run, step)` key. Reprocessing an event cannot create duplicates.
9. Worker failures retry outbox events and scheduled jobs with bounded backoff. Exhausted attempts become dead-lettered; the worker never claims success when a handler failed.
10. An admin may replay one dead-lettered outbox event or scheduled job through the local UI/API with a reason. Outbox events stay immutable; delivery attempts reset, while replay details are recorded as a new system audit event. Scheduled jobs are requeued immediately and retain their original job identity and payload. System-control events cannot trigger user workflows.

Run states are `running`, `waiting_approval`, `completed`, `skipped`, `rejected`, `expired`, and `failed`. Step states record `completed`, `waiting_approval`, `approved`, `rejected`, `expired`, `skipped`, or `failed`, with timestamps and bounded result/error data.

## Dry run and authorization

Dry run executes the same validator, trigger check, condition evaluator and step planner against a supplied sample event. It creates no database rows, notifications, approvals, or outbox events. The response marks where execution would pause for approval. Admins can use the structured workflow editor to preview a definition with sample `details`; the server supplies the authenticated tenant, actor and trigger event envelope so the browser does not choose those identities.

Definition management and approval decisions are server-authorized. A browser, model, or workflow definition cannot grant itself permissions. Approvals are checked again at decision time and are bound to the exact run snapshot. Approval expiry and rejected decisions stop the run; no later step executes.

## Visual editing

The event selector offers stock count posting, product creation, update and import, sales orders and purchase orders alongside custom names. New count conditions compare variance to the string "0". New product conditions compare category to the example "Plants". New order conditions compare the warehouse code to the sample "WH-MAIN". Choose your own warehouse before activating the workflow. Switching templates keeps existing conditions and manually edited sample data. Load example resets the sample. Review conditions before activation.

Both order templates provide `{{orderNumber}}` and `{{warehouseCode}}`. Sales orders also provide `{{reservationCount}}`, `{{backorderLineCount}}` and `{{backorderedQuantity}}`. A sales order can include backorders. These triggers do not imply payment or shipment. A draft requires a fixed recipient and sending still requires separate approval.

The graph edits the same ordered version 1 steps as the form and preview. Each connector inserts at its position, including before the first step. Dropping a node onto a connector moves the existing step with its settings. Keyboard and touch users can use the move buttons. Selecting a node focuses its parameter form. Preview states are keyed by step ID and edits invalidate the plan. There are no independent graph coordinates or executable expressions.

To remove a saved workflow, open it in the library, select **Archive workflow** and review the name and version before confirming. Archiving discards unsaved edits. To temporarily pause and later resume a definition, disable it instead. An archived ID stays reserved and has no restore operation.

Archiving hides the definition, marks it inactive, cancels pending schedule ticks and records the audit event in one transaction. Workers recheck active status and version before creating a run. Existing runs, versions, notifications and approval snapshots remain available to the runtime. Approval decisions still follow the saved snapshot.

The [1.0 editor requirement R23](docs/release-1.0.md) also covers product events, email nodes with delivery controls and an optional Brain node. Verify the configured relay separately before production use.

## Current limits

Local tests cover SQLite and PostgreSQL workers. Fixed intervals and restricted cron triggers support validated IANA time zones. Old definitions without a time zone continue to use UTC. General external actions, stock mutation, production relay verification, multi-approver policy and production concurrency evidence remain open. Dead-letter inspection and replay have an admin-only UI and API. See [progress](PROGRESS.md) for verification evidence.

## Local email drafts

Insert an `email_draft` step after an approval to wait for a decision before preparing the text. An earlier draft remains in the history even if a later approval is rejected. An optional final step can request manual delivery.

```json
{
  "id": "review-product",
  "kind": "email_draft",
  "recipient": "review@example.test",
  "subject": "New product {{sku}}",
  "message": "Please review {{sku}} in {{category}}."
}
```

Use one fixed address. The subject allows 160 characters on one line and the plain-text message allows 4,000. Only the following scalar event details can be substituted, using double braces around the exact field name.

- Product examples include `sku`, `category`, `uom`, `name` and `reorderPoint`. The available fields vary by event. Product creation lacks `name`.
- Stock counts include `sku`, `location`, `lotCode`, `variance` and `counted`.

The renderer replaces control characters with spaces and substitutes each token once. Missing, empty or oversized values (over 256 characters) and invalid output lengths skip the draft and the remaining steps. Preview shows the rendered result or the reason for skipping. Runtime stores a completed draft once per run and step. Admins can refresh the latest 100 in Workflows. Anyone with workflow read access can inspect definitions, so avoid secrets in templates.


## Confirming delivery

Append `{"id":"send","kind":"email_send"}` as the final step immediately after an email draft or optional Brain review. The worker marks the draft pending. A completed workflow means the request was prepared. Delivery always requires a separate admin decision, including after any earlier workflow approvals.

In **Workflows → Latest email drafts**, refresh and expand the draft. Check its recipient, text and workflow version. Reject the request or select **Request delivery** and confirm the displayed recipient. An archived, disabled or superseded workflow cannot authorize a new submission. In-flight submissions cannot be recalled. The list and decisions cover the latest 100 drafts per tenant.

### Operator configuration

Delivery is off by default. Configure these variables on the API process, then restart it.

| Variable | Purpose |
| --- | --- |
| `SQUIRREL_MAIL_TENANT` | One exact tenant ID |
| `SQUIRREL_MAIL_RECIPIENTS` | Comma-separated exact recipient addresses, no wildcards |
| `SQUIRREL_MAIL_RELAY_URL` | Operator-controlled HTTPS endpoint without query, fragment or credentials |
| `SQUIRREL_MAIL_RELAY_TOKEN` | Secret bearer token injected by the operator |

The endpoint must accept POST with JSON fields `tenantId`, `idempotencyKey`, `recipient`, `subject` and `message`. The client sends the same key as the `Idempotency-Key` header and uses bearer authentication. The relay must authenticate, deduplicate that key durably, enforce its recipient policy, choose the sender, treat the body as plain text and return HTTP 202 only after accepting responsibility for the message. Redirects are disabled. This interface requires a compatible relay, not an SMTP endpoint.

Squirrel records the actor, action digest and run in the audit log and commits the sending state before contacting the relay. The digest covers tenant, run, step, workflow version and rendered content. A competing decision receives HTTP 409. HTTP 202 means **accepted by the relay**, with no guarantee of inbox delivery. A timeout (eight seconds), network failure or unexpected response leaves the outcome unknown. A crash may leave it in sending state. Neither permits automatic resubmission. Use the digest to reconcile with the relay logs before any manual recovery.

Before activating a [production relay](docs/server-wizard.md#optionaler-versand-nach-freigabe), verify its authentication, duplicate handling, sender, allowlist, delivery and bounce reporting with an authorized test mailbox. The disposable Compose test runs the worker and API against a loopback HTTPS relay, including concurrent approval and uncertain receipt. No external mailbox has been verified.

## Optional Brain review

Place `{"id":"polish","kind":"brain_rewrite","tone":"friendly"}` immediately after an email draft. The style can be `concise`, `friendly` or `formal`. Only a delivery request may follow it. An example sequence is product creation → condition → approval → draft → Brain → delivery request.

The planner and worker prepare the review option without calling a model. In **Workflows → Latest email drafts**, an admin can request a suggestion for an active, completed run of the current definition. This sends only the rendered message body and style instructions to the tenant's loopback model. The recipient, subject and event envelope are excluded from the request. Any personal data included in the body will still be processed by that model. The operator must ensure the local service itself does not forward data. Remote providers, tool calls, invalid output and changes to numeric tokens such as SKU codes are rejected. This check cannot prove the meaning or accuracy of the text.

Compare the proposed wording with the original. Accepting replaces the body and keeps the original available. Discarding keeps the body unchanged. Both actions invalidate the previous confirmation digest. The API blocks delivery while a suggestion is unresolved. It never uses the model to authorize delivery. Skipping generation leaves the regular draft usable without a model.

For a local smoke test with synthetic messages and a trusted GGUF model, run `node --import tsx scripts/check-workflow-brain.mjs PATH_TO_MODEL.gguf` with llama-server on PATH. The script starts an isolated CPU runtime on loopback and checks the SKU and quantity in each style. Review the printed suggestions separately for accuracy.
