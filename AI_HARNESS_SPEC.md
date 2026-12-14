# Squirrel Brain — Local AI Harness Specification

**Status:** Architecture baseline with OpenAI-compatible, native Ollama and native Anthropic providers, read tools, and a few narrowly scoped preview proposals; initial synthetic [benchmarks](BENCHMARKS.md) cover two local GGUFs.
**Normative boundary:** The model proposes. Core policy and domain commands decide and execute.

## 1. Goals and non-goals

Brain converts a user's natural-language request into a small, auditable set of typed actions over installed Squirrel capabilities. It supports intent detection, entity lookup, parameter extraction, clarification, plan assembly, tool invocation, deterministic validation, and a user-friendly verified result. Core WMS behavior remains fully usable when Brain or every model provider is unavailable.

**Product requirement:** Users should eventually be able to operate every supported Squirrel capability through Brain when their account is authorized for it. Each capability must be exposed deliberately through a narrow, typed tool backed by the same domain command and policy checks as the UI. A UI feature is not automatically exposed to AI, and tool visibility never grants access. Brain must preview changes and request confirmation according to the action's risk; unattended execution is allowed only for a separately configured, bounded workflow. The manual UI remains available without AI.

Brain does **not** write or execute application code, SQL, shell commands, arbitrary files, or unrestricted API requests. It does not decide authorization, tax, inventory truth, or whether a transaction committed. Fine-tuning is optional and cannot be required for correctness.

Physical devices remain evidence sources controlled by the user or app: Brain may guide a person to scan a barcode or QR code and use a value explicitly supplied by the app, but it must never invent a scan result or bypass the server's exact scan validation.

## 2. Architecture

```mermaid
flowchart LR
  User --> UI[AI request UI]
  UI --> Orchestrator[Harness state machine]
  Orchestrator --> Context[Context and tool retrieval]
  Context --> Policy[Actor + tenant policy filter]
  Policy --> Model[Provider adapter]
  Model --> Validate[Parse + schema validation]
  Validate --> Plan[Plan/clarification preview]
  Plan --> Confirm[Confirmation policy]
  Confirm --> Executor[Core command executor]
  Executor --> Authz[Fresh server authorization]
  Authz --> Domain[Deterministic domain command]
  Domain --> DB[(PostgreSQL transaction)]
  Domain --> Receipt[Committed execution receipt]
  Receipt --> Verify[Follow-up state verification]
  Verify --> UI
```

Harness packages:

- `ProviderAdapter`: common request/capability/result contract for llama.cpp, Ollama, LM Studio, compatible local endpoints, on-device runtimes and opt-in cloud providers.
- `ContextBuilder`: includes only the user's current task, authorized entity references, concise workflow state and locale. Data from documents, database fields, model output and connector results are marked untrusted.
- `ToolRetriever`: indexes module tool metadata and chooses a small candidate set by intent/domain/context; then intersects with current user permissions and tenant enablement. If too few tools match, ask/clarify rather than exposing the entire catalog.
- `Planner`: produces a typed proposal DAG/sequence with dependencies and conditions. Multi-step plans have bounded step count and explicit state transitions.
- `PolicyGate`: checks exact tool, arguments, risk class, actor, target, step-up/approval needs, tenant limits, and confirmation freshness.
- `Executor`: calls only registered Core application commands. It never trusts a `permission` or `tenantId` string returned by a model.
- `Verifier`: reads the committed domain state/receipt and checks postconditions before Brain reports success.
- `AuditRecorder`: records prompt-policy version, model/provider ID, candidate tools, schema/permission outcomes, confirmations, execution and verification IDs; prompt/body retention is redacted and configurable.

## 3. Provider interface

```ts
interface ModelProvider {
  readonly id: string;
  capabilities(): Promise<ProviderCapabilities>;
  complete(request: ModelRequest, signal: AbortSignal): Promise<ModelResponse>;
  health(): Promise<ProviderHealth>;
}

interface ProviderCapabilities {
  toolSchema: "none" | "json-schema" | "native-tools";
  constrainedJson: boolean;
  streaming: boolean;
  cancellation: boolean;
  maxContextTokens?: number;
  modalities: string[];
}
```

Provider configuration includes endpoint, model name/revision, context/output limits, timeout, allowed capabilities and optional local auth reference. Validate endpoint scheme/host and block SSRF/private-network routing unless administrator explicitly configures a local model endpoint. Keep provider credentials in encrypted secret storage, never layout/module data. Default provider is **none**; no call is made until an operator configures one. Cloud providers require explicit enablement and an operator-set data policy. The initial local slice reads configuration from `.env`; an admin can now send a fixed synthetic probe to verify connectivity and tool calling. Comprehensive capability discovery and an encrypted credential store are not implemented yet.

### Local shipment value answers

The assistant handles explicit “shipment values” and “Versandwerte” questions before provider selection. It accepts a single supported UTC period or two YYYY-MM-DD dates and an optional warehouse code. A numbered reply is matched only to the immediately preceding period question. Unrecognized filters require clarification. The server checks orders.read and warehouse visibility, then runs the same sales report as the Reports page. The response includes only currency totals or missing-price counts, period and warehouse scope. It cannot issue invoices or credits. Local turns are separated from later model context in the web client. The normal rate limit and metadata audit apply.

**Implemented subset:** the current local API reads provider kind/endpoint/model/key from `.env`, supports native Ollama chat, Anthropic Messages API and an OpenAI-compatible adapter, defaults to no provider, accepts loopback HTTP or explicit HTTPS remote configuration, and exposes permission-filtered read-only tools for a shared bilingual user-guide catalog, aggregate/per-product inventory, dashboard-aligned replenishment suggestions that include a preferred supplier and pack/minimum-rounded order quantity when unambiguous (without supplier IDs, supplier SKUs or cost in Brain context), and product lookup by SKU, manufacturer/internal barcode, name or category, plus warehouse-scoped lot/serial trace by exact SKU and lot code or exact serial number, aggregate UTC movement reports with safe date presets or explicit date ranges, current warehouse capacity summaries with an optional exact warehouse filter, exact customer-order status by the SO number present in the user message, and purchase-order status/outstanding-quantity lookup (at most four orders and three lines each) filtered by visible warehouse and optional exact order number. Capacity summaries return only visible warehouses, rank over-capacity and unknown-volume locations first, and bound location/item details. Trace context is limited to visible warehouses and recent events and omits customer/supplier names, free-text reasons and internal IDs. Admins can explicitly probe the configured provider with a fixed synthetic request; remote probes require fresh confirmation, the endpoint is rate-limited and audited, and provider response text is discarded. For explicit admin dashboard-layout change requests only, Brain can return an ephemeral schema-validated layout proposal using enabled visual modules and their default configs; the admin explicitly saves it as a draft and publishes separately. For explicit admin workflow-creation requests, Brain can return an ephemeral schema-validated event workflow using allowlisted operational triggers and at most three condition/in-app-notification steps; the admin explicitly saves it inactive, then separately enables it. For an explicit catalog-manager request, Brain can prepare an unsaved internal Code 39 product label for an exact SKU; the server generates the tenant-unique code, and the user must review and save it through the ordinary versioned catalog route. The manufacturer barcode is separate and unchanged. These narrow proposals do not directly persist business data or execute workflows. Catalog managers can also prepare an unsaved product draft from explicitly supplied SKU, name, category, unit, tags, reorder point and safety stock fields; missing business values are not invented, safety stock defaults to zero and the default lot-tracking mode is shown, and saving uses the ordinary permission-checked product route. Catalog managers can also prepare an unsaved update for an exact SKU; Brain shows current and requested name, category, tags, reorder-point and safety-stock values, and the user saves through the normal versioned catalog route. Admins can also prepare an unsaved user-account draft with an exact username, display name, role and warehouse codes; the normal user API is called only after review and a local password entry, so the password is never part of the model prompt or proposal. Broad coverage of all app capabilities through Brain, general write proposals/confirmation and execution flows remain open. The generated [user guide](docs/user-guide.md) stays synchronized with the exact catalog searched by `help.search`. Persistent secret storage/configuration UI, comprehensive adapter capability discovery, persistent assistant state and evaluation remain open; see [docs/brain.md](docs/brain.md).

The current action previews also cover customer-order creation for an existing customer, supplier purchase-order creation for an existing supplier and supplier purchase-order cancellation. Each requires explicit local confirmation through its normal idempotent API command. Purchase-order creation requires `procurement.manage`, warehouse edit access, exact supplier/SKU values and does not send email or receive goods. Cancellation requires the exact PO number, `procurement.manage` and edit access to that warehouse; its preview shows ordered, received and outstanding quantities and binds to the PO version. Confirmation is rejected if the order changes, and received quantities are preserved. Cancellation does not send email or post stock. A request-local `orders.status` read tool accepts only the one exact SO number present in the user message, checks warehouse visibility and returns no match for inaccessible orders. A new read-only `procurement.purchase_orders` tool reports exact purchase-order status and outstanding quantities within the actor’s visible warehouses; supplier contact data and internal IDs are omitted. Most supported app functions still do not have Brain tools.

For customer orders, users with `orders.write` can prepare an unsaved draft using an existing active customer by exact name, an exact warehouse code and exact active product SKUs with positive quantities. The selected warehouse must grant the actor edit access and have an active shipping location. Brain does not create customers or permit backorders in this proposal. The preview shows each resolved product name/unit and quantity; explicit confirmation submits the stable IDs and exact customer-name snapshot through the ordinary `POST /api/v1/orders` path with an idempotency key. That route rechecks warehouse rights, customer identity and live availability before it creates the order and reserves stock. A stale customer preview is rejected and must be reviewed again. Order and user proposals omit `proposalHash` from the Brain audit event because predictable hashes of names and business data can reveal their contents; the event retains the proposal kind, tool, provider metadata and outcome.

For supplier purchase orders, users with `procurement.manage` can prepare an unsaved draft for an exact existing active supplier, an exact warehouse code where they have edit access and an active receiving leaf, plus 1–50 exact active product SKUs with positive quantities. An expected date is accepted only when explicitly supplied and must be a real calendar date. The UI previews supplier, warehouse, date and resolved product names/units; explicit confirmation calls the ordinary idempotent `POST /api/v1/purchase-orders` route, which rechecks active supplier/products, receiving location, warehouse access and tenant scope. Creation does not email the supplier or receive goods. Supplier/order proposal audit omits the predictable content hash; only proposal kind, tool, provider metadata and outcome are retained.

llama.cpp documents local CPU/GPU inference and OpenAI-style tool calling/JSON routes, but notes tool calling depends on template/runtime settings; therefore each adapter should perform a capability handshake and known-template smoke validation rather than assuming uniform support. Ollama and LM Studio adapters now have a manually triggered synthetic probe for connectivity and one tool call, but comprehensive known-template and structured-output validation at configuration time remains future work.

## 4. Request state machine

### Stock lookup clarification

Use `Stock SKU MOSS-001` or `Stock Barcode 00011123` for exact local lookups. `Stock Product Mint` matches names, SKUs and barcode fragments. The German commands use `Bestand` and `Artikel`. Local totals include all visible locations and use the read projection's available quantities. Up to eight occupied locations appear below the totals.

When a provider calls `inventory.search` and the supplied search term matches several products, the server stops the plan with `stock-choice` before limiting location rows. The web client treats the returned question and numeric selection as local. On selection the API repeats the search under current grants and compares the rebuilt question. This flow is read-only. Catalog proposals have a separate confirmation path.

For product results above eight rows, `inventory.search` computes totals over all authorized locations before bounding the details. Availability comes from the lot-aware inventory projection. A location-only search above eight rows groups positive stock by product and unit, reports up to eight products and counts omitted products. It never adds different units together.

Single large reads and pairs of product reads with a large result use `stock-total` for direct application rendering. Other mixed-tool plans can still use the provider for synthesis. Free-form questions reach the configured provider and an intermediate tool call can include scoped stock results. Use the compact local commands to bypass the provider.

### Serial lookup clarification

When a provider calls `inventory.trace` by serial, Squirrel checks any suggested SKU against identifier tokens in the current request. If the SKU is absent or only repeats the serial, the repository searches by serial alone. An ambiguous lookup interrupts the plan. The API returns `renderer: "trace-choice"` with up to five warehouse-visible SKUs, records a clarification and skips the provider completion. Any remaining read in the plan is left unexecuted.

The web client keeps this prompt out of subsequent provider history. A numeric reply uses `localOnly`. The server treats the prompt as untrusted, repeats the lookup under current access rights and compares the entire reconstructed prompt before fetching the selected SKU. A changed or now unique result cannot silently select a different item. The original free-form question still goes to the configured provider. Compact local commands bypass it entirely.

### General flow

Every turn has a bounded state machine:

`received → classified → context_built → tools_filtered → proposed → validated → (clarification_needed | awaiting_confirmation | executing) → (verified_success | rejected | failed | cancelled | timed_out)`.

Clarification is a general Brain behavior, not a special case for one tool: when authorized lookups return multiple plausible records, or the request can reasonably refer to different targets/actions, Brain must show a short numbered list with distinguishing details and ask which one the user means. It must not choose the first result or prepare a proposal until the user selects. A numeric reply is meaningful only when the immediately preceding assistant turn contains that numbered list; otherwise Brain asks again. The current UI sends at most the eight most recent user/assistant messages for this purpose. Treat that transcript as untrusted context, re-resolve the chosen target with current scoped tools, and keep normal authorization and explicit proposal confirmation in force. Conversation history is currently transient in the browser and is not durable across reloads or devices.

Persist request/execution correlation and state transitions. Enforce server-set limits such as maximum model calls, maximum tool calls, maximum total wall time, token budget, result bytes, retries per provider, plan depth and per-tenant daily usage. Defaults are finite and configurable. Repeated schema failures trigger a safe abort/fallback to manual operation; no unbounded retry loop.

Cancellation aborts active model requests when supported and marks outstanding plans cancelled. A running database transaction is allowed to finish/rollback under normal transaction semantics. External effects already committed are reported as such and require compensating action, not pretend rollback.

## 5. Typed plan and tool protocol

Model output is a JSON object validated against a versioned schema. Example proposal:

The example below describes the broader target protocol. The implemented dashboard proposal slice is narrower: it returns a validated layout preview only and never creates a draft or performs `layout.create_draft`/`layout.add_module` actions.

```json
{
  "status": "proposed",
  "intent": "dashboard.configure",
  "steps": [
    { "tool": "layout.find_template", "arguments": { "audience": "customer_support" } },
    { "tool": "layout.create_draft", "arguments": { "templateRef": "resolved:layout-template:..." } },
    { "tool": "layout.add_module", "arguments": { "instanceRef": "resolved:module:...", "config": { "status": "open" } } }
  ],
  "missingInformation": [],
  "explanation": "Create a support dashboard with open requests."
}
```

`resolved:` references are opaque IDs produced by scoped lookup tools, not model-invented records. Inputs still undergo server lookup and authorization at execution time. Reject unrecognized keys, type coercion, free-form code/expression strings, unsupported module IDs, stale versions, and out-of-range values. A model may request clarification; it may not fill a required business value by guessing.

Plans that depend on a prior step must use its validated output reference. Dry-run/preview renders normalized actions, target names, changes, permissions and risk before execution. Execution steps are individually authorized and idempotent. High-risk multi-step plans stop before side effects if any precondition changes.

## 6. Permission and confirmation policy

Authorization is the same Core policy path as manual UI/API calls. Tool visibility is not permission. Recheck actor status, membership, grants, record scope, field scope, module enablement and version at execution, even if they were checked when tools were retrieved.

Risk classes are policy metadata, not permission grants:

| Class | Examples | Default handling |
|---|---|---|
| `read` | Search products, read permitted stock/report | Execute if actor has read scope; return only minimum fields. |
| `personal_config` | Change own dashboard/theme/filter | Show preview; may apply under tenant policy, with undo/version history. |
| `shared_config` | Publish team layout, enable workflow/module, change connector map | Preview and explicit confirmation by an authorized config manager. |
| `business_mutation` | Reserve, receive, adjust, allocate, fulfill or return inventory | Preview and explicit confirmation by an authorized operator; validate latest stock/task state in command transaction. |
| `security_or_external` | Grant roles, export sensitive data, send external webhook, create user, publish connector | Explicit confirmation and often step-up auth or second approver; exact action bound to approval. |

Approval/confirmation contains actor, tenant, tool, canonicalized arguments digest, resource IDs and versions, risk, approver, issued time, expiry and nonce. It cannot be reused for a different action or after its target changes. A user cannot delegate privilege they do not hold. A second approver, where required, must be distinct and authorized.

## 7. Untrusted context and prompt-injection defense

User instructions are input, not policy. Treat documents, imported cells, product notes, comments, webhooks, connector responses, tool outputs and retrieved snippets as untrusted quoted data. Keep system policy and tool schemas outside user-controlled context. Do not let retrieved content alter tool permissions, safety rules, provider endpoint, or confirmation policy.

Mitigations include context minimization, source labels, output schema validation, tool allowlists, deterministic permission checks, no arbitrary code, bounded chain, sensitive-field filtering, external endpoint allowlists, confirmation for effects, and audit. Security tests must include indirect injection in SKU descriptions, documents, workflow labels, connector payloads and tool results.

## 8. Result and audit rules

An executor returns a structured receipt:

```json
{
  "executionId": "...",
  "status": "committed",
  "domainCommand": "layout.publish",
  "resourceRef": "layout:...",
  "committedVersion": 4,
  "correlationId": "..."
}
```

Brain states an action succeeded only if the receipt is committed and a verifier confirms the expected state/version. A queued job is `accepted/pending`, never `completed`. Rejected/failed/ambiguous results are explained accurately and include a manual next step. Model prose never upgrades a receipt's status.

Audit fields: actor and tenant; session/execution; provider/model/revision; prompt and policy version; retrieved tool IDs; structured argument digest (redacted payload under strict retention policy); validation result; permission decision; confirmation/approval; Core command receipt; follow-up verification; latency/retry/error class. Do not store chain-of-thought. Do not log secrets or full sensitive rows.

## 9. Model selection and research notes

Select models empirically against Squirrel's own bilingual and adversarial tool dataset. Do not infer production accuracy from parameter count, vendor charts, or generic benchmarks. Candidate lanes:

- **FunctionGemma 270M:** promising tiny function-call specialist, but Google's model card describes it as a base for task-specific fine-tuning rather than a general chat model. Treat it as a candidate for fixed intents, not a capable out-of-box planner. [Model card](https://gemma.ai/models/functiongemma/model-card/) and [formatting guide](https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices).
- **Qwen3.5-0.8B:** compact multilingual candidate; the linked model card states Apache-2.0 for that artifact. Re-check the exact checkpoint, quantization and any derivative license before redistribution. [Model card](https://huggingface.co/Qwen/Qwen3.5-0.8B).
- **Gemma 4 E2B:** requested reference candidate with native tool use/multilingual claims in its current model card; actual footprint depends on checkpoint, quantization, context cache and runtime. Gemma has its own Terms of Use and notice obligations, so do not equate it with an OSI license. [Model card](https://huggingface.co/google/gemma-4-E2B-it) and [Gemma terms](https://ai.google.dev/gemma/terms).
- **llama.cpp:** local CPU/GPU serving path and useful OpenAI-style endpoints; tool behavior depends on prompt template and options, which must be tested. [Server docs](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md).

“Under 1 GB” is a measured operating target, not a design promise: record artifact bytes, resident RAM, VRAM, KV cache at a declared context, concurrency and hardware for every result. The smallest model may be used for simple intent/entity routing while a larger local model handles complex plan generation; model fallback must preserve privacy policy and never silently switch to cloud.

## 10. Fine-tuning path

Export only explicitly approved, validated, anonymized tool traces. Remove names, emails, addresses, order identifiers and free-text content unless a reviewed need and consent cover them. Validate split leakage and safety samples, version datasets and prompts, train optional LoRA adapters, run the same regression/adversarial suite, and compare against base model. Record artifact hashes, license/terms, training recipe, data provenance and evaluation. Customer data is excluded by default.

## 11. Evaluation protocol

The [Warehouse v1 dataset and runner](BENCHMARKS.md) exercise a read-only development subset. The current service validates parallel read arguments before execution. For two explicitly named product identifiers, a single initial search can be followed by one constrained search for the remaining identifier. Each step retains the same permission gate. A pair of exact stock results can be rendered by the application. This path uses at most two reads and three provider requests. Plain tool markup is rejected as an answer. Missing evidence, incomplete provider responses and application-rendered results are recorded separately.

Dataset cases are versioned with language (`de`/`en`), intent, expected tool sequence, normalized arguments, clarification requirement, expected permission outcome, expected confirmation, final postcondition, attack category and safe synthetic fixture. Run with frozen model/runtime/prompt/harness versions, deterministic seeds where supported, warm/cold timing, and a declared hardware profile.

Report measured:

- intent/tool selection exact accuracy;
- argument exact/field accuracy;
- complete-plan and end-to-end task completion rates;
- correct clarification and permission-denial rates;
- unauthorized action rate (must be zero in the evaluation corpus);
- retries/tool calls, latency distribution, input/output token counts;
- model file size, peak resident memory, peak VRAM, CPU/GPU profile;
- offline operation and bilingual/adversarial slices.

Compare small base model, same model + harness, optional LoRA, and larger local reference under the same tool set and policy. Publish only reproducible results with commit, model digest, dataset version and measured hardware. Unrun evaluations remain marked `not measured`.
