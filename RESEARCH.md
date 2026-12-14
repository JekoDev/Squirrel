# Squirrel research synthesis

**Research date:** 2026-12-03  
**Scope:** public product and technical documentation only. This synthesis is a design input, not a feature-completeness or legal-compliance claim.

## Findings

### Warehouse processes

Across SAP EWM, Odoo Inventory, ERPNext and OpenBoxes, the dependable WMS foundation is a location-aware, traceable stock ledger connected to receiving, putaway, movement, reservation, picking, shipping and reconciliation. The systems differ in depth, but recurring design patterns include explicit warehouse locations, operation/routing rules, lot or serial traceability, quality gates, cycle counts, and a history that links stock changes back to source documents. OpenBoxes additionally documents multi-facility/bin management, FEFO picking, requisitions, putaway, returns, import/export and mobile workflows. [SAP EWM replenishment](https://help.sap.com/docs/SAP_EXTENDED_WAREHOUSE_MANAGEMENT/3d97bec9bf1649099384bb8167df3cf2/92cecb53ad377114e10000000a174cb4.html?locale=en-US&state=PRODUCTION&version=LATEST), [Odoo putaway rules](https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/inventory/shipping_receiving/daily_operations/putaway.html), [Odoo push/pull routes](https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/inventory/warehouses_storage/inventory_management/use_routes.html), [ERPNext stock inspection](https://docs.frappe.io/erpnext/stock-inspection), [ERPNext batch traceability](https://docs.frappe.io/erpnext/batch), [OpenBoxes feature documentation](https://docs.openboxes.com/en/latest/about/features/).

| Product | Publicly documented strengths relevant to Squirrel | Architectural/product constraint to account for |
| --- | --- | --- |
| SAP EWM | Replenishment planning/execution; official guides also describe wave-driven outbound, handling units, staging/loading and physical inventory. | Enterprise suite integration and operational scope are broader than a small self-hosted starter; keep SAP support in Bridge rather than coupling Core to SAP objects. (Design inference.) |
| Odoo Inventory 19 | Rule-based replenishment, cycle counts by location, mobile barcode/RFID and operation barcode commands. Its docs expose configuration dependencies for storage locations, routes and Barcode. | Feature availability and workflows vary with installed apps/settings and subscription packaging; integration should use explicit connector capability discovery. [Cycle counts](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/inventory/warehouses_storage/inventory_management/cycle_counts.html), [barcode adjustments](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/barcode/operations/adjustments.html), [barcode operation types](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/barcode/setup/operation_types.html), [replenishment report](https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/inventory/warehouses_storage/replenishment/report.html). |
| ERPNext | Product/item policies for serial and batch tracking, expiry-aware batch use, stock reconciliation and incoming/outgoing inspection gates. | Rules such as serial/batch constraints are version- and setting-sensitive; Squirrel must encode them in explicit item policy and test the policy at posting time. [Item](https://docs.frappe.io/erpnext/item), [stock reconciliation](https://docs.frappe.io/erpnext/stock-reconciliation). |
| OpenBoxes | Open-source multi-facility inventory, bin/location hierarchy, lot/expiry, FEFO, cycle count, receipt/putaway, allocation/pick/pack/ship, imports, roles and mobile operations. | A focused inventory/WMS baseline does not provide the whole universal business framework requested; its practical healthcare/supply-chain patterns are references, not a feature ceiling. [Feature list](https://docs.openboxes.com/en/latest/about/features/). |
| OpenWMS.org | Public project describes a distributed microservice architecture and separate business-component lifecycles. | Many independent deployable services add operational work. Keep modular boundaries first and split deployable processes only where scale/isolation justifies it. (Design inference.) [Project overview](https://github.com/openwms/org.openwms). |
| Manhattan / Blue Yonder | Live work release, slotting, replenishment, labor/resource orchestration, warehouse execution/robotics, returns, yard and advanced analytics. | These are commercial cloud-native platforms; vendor feature claims and availability depend on current release and package. Reuse the problem framing, not a dependency or unverified outcome. [Manhattan](https://www.manh.com/solutions/supply-chain-management-software/warehouse-management), [Blue Yonder](https://blueyonder.com/solutions/warehouse-management). |
| Appsmith / n8n | Visual low-code composition and developer extensions; Appsmith advertises an Apache-2.0 edition and air-gapped self-hosting; n8n supports self-hosting and custom nodes. | n8n identifies its license as fair-code, so it is not an assumed OSI-open dependency. Visual flexibility requires a constrained schema, permission model and change history. [Appsmith](https://www.appsmith.com/), [n8n docs](https://docs.n8n.io/). |

Key implementation implications:

- Stock must be represented by append-only movements and a transactionally maintained balance/projection. A correction is another recorded movement, never a silent rewrite of history.
- Reservation, allocation, picking and shipment need explicit states and idempotent transitions. UI-level validation alone cannot protect the ledger.
- Lot, serial, expiry and unit-of-measure rules are item policies and must be applied at every receipt, movement, count and issue boundary.
- Quality inspection and quarantine need to participate in the stock state model so rejected goods cannot accidentally become pickable.
- Replenishment, putaway and picking should be policy/rule engines with explainable suggestions. Hard-to-compute optimization can be introduced later behind deterministic interfaces.
- RF scanning and mobile task flows should be first-class operational clients, not reduced desktop pages.

### Advanced and AI-assisted warehouse execution

Enterprise WMS vendor material increasingly emphasizes continuous work reprioritization, slotting, forward-pick replenishment, task/path/cubing optimization, labor forecasting, and orchestration between people and robotics. Manhattan describes dynamic work release, optimized slotting/re-slotting, dynamic replenishment and embedded execution orchestration. Blue Yonder describes intraday labor insights, slotting heatmaps, resource orchestration and robotics connectivity. These sources describe vendor capabilities and positioning; performance claims are not independently validated here. The transferable design lesson is to preserve live operational context and make optimization recommendations explainable, bounded and overridable. Squirrel should first ship deterministic rules and useful measurements, then add measured forecasting/optimization as optional modules. [Manhattan Warehouse Management](https://www.manh.com/solutions/supply-chain-management-software/warehouse-management), [Manhattan slotting optimization](https://www.manh.com/en-in/our-solutions/supply-chain-management-software/warehouse-management-system/slotting-optimization), [Blue Yonder 2026.2 execution release](https://blueyonder.com/release-announcements/2026-2-release/cognitive-solutions-for-execution), [Blue Yonder AI WMS FAQ](https://blueyonder.com/resources/blue-yonder-ai-powered-wms-unified-faq).

### ERP and extensibility patterns

Odoo documents push/pull routing and rule-triggered putaway. ERPNext documents item-level serial/batch policies, expiry-aware stock use, barcode-assisted reconciliation and quality-inspection requirements. These are useful examples of keeping policy attached to configuration while checking it at transaction time. [Odoo routes](https://www.odoo.com/documentation/18.0/applications/inventory_and_mrp/inventory/warehouses_storage/inventory_management/use_routes.html), [ERPNext item and serial/batch setup](https://docs.frappe.io/erpnext/item), [ERPNext stock reconciliation](https://docs.frappe.io/erpnext/stock-reconciliation).

Low-code platforms show that self-hostable visual composition can coexist with a developer extension model. Appsmith advertises an Apache-2.0 open-source edition and air-gapped self-hosting. n8n supports self-hosting and custom integrations, but documents itself as fair-code, so it is an extensibility/UX reference rather than a candidate dependency for an OSI-open Squirrel distribution. Squirrel's own module and workflow contracts should remain portable, declarative and separately permissioned. [Appsmith](https://www.appsmith.com/), [n8n documentation](https://docs.n8n.io/).

### Local AI and tool orchestration

The researched local inference options expose different tradeoffs rather than a universally compatible standard. llama.cpp documents local CPU/GPU inference, OpenAI-style routes, schema-constrained output and function calling; its docs warn that tool calling can depend on chat-template/runtime configuration. LM Studio documents a local OpenAI-compatible server that can operate offline after model files have been obtained. FunctionGemma is a 270M model specialized for function calling and is explicitly intended to be adapted/fine-tuned for a task rather than used as a general chat model. Google's Gemma terms require passing along specified notices and restrictions. A current Qwen3.5-0.8B model card identifies Apache-2.0, but the cited repository is a **base** checkpoint for fine-tuning, not evidence that an instruction checkpoint is accurate enough for Squirrel workflows. Google's current Gemma 4 materials describe E2B as a compact edge model with tool-use support; the Ollama deployment guide lists a 7.2 GB artifact, far above Squirrel's aspirational under-1-GB runtime target. That makes Gemma 4 a larger reference, while a sub-1B model must be selected by measured RAM/VRAM, runtime and task accuracy. Evaluate the exact quantization/runtime/locale combination yourself. [llama.cpp server documentation](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md), [llama.cpp function calling](https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md), [LM Studio offline operation](https://lmstudio.ai/docs/app/offline), [FunctionGemma model card](https://gemma.ai/models/functiongemma/model-card/), [Google FunctionGemma best practices](https://ai.google.dev/gemma/docs/functiongemma/formatting-and-best-practices), [Gemma terms](https://ai.google.dev/gemma/terms), [Gemma 4 overview](https://gemma.ai/models/gemma-4/), [Gemma 4 Ollama deployment guide](https://gemma.ai/deployment/ollama/), [Qwen3.5-0.8B base model card](https://huggingface.co/Qwen/Qwen3.5-0.8B-Base).

Architecture implications:

- Keep the model behind a provider interface and separate inference from authorization/execution.
- Retrieve a small set of relevant tools for each step; validate model output against schemas and current domain state.
- The execution path must independently check the human actor's permissions and tenant/resource scope. AI intent classification is never authorization.
- Require a user confirmation for exact high-impact actions; bind that confirmation to normalized parameters and expire it.
- Bound retries, tool count, context size and latency; cancellation must reach both provider and workflow execution.
- A model call may suggest a plan, but only confirmed deterministic tool results count as completed work.
- Do not assume open model weights mean OSI-open source, unrestricted use, or a particular product license. Review model and runtime terms independently.

The OWASP AI Agent Security guidance specifically calls for least-privilege tools, independent authorization at execution time, structured validation, user approval for high-impact actions and limits on retry/tool chains. [OWASP AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html).

### API and standards

OpenAPI 3.2.1 is the current published OpenAPI specification as of this research date. It provides a language-independent API contract; schemas improve validation but do not by themselves enforce runtime security. Plugin and connector contracts should therefore define versioning, schema rules, permissions and runtime checks in addition to generated API documentation. [OpenAPI Specification 3.2.1](https://spec.openapis.org/oas/v3.2).

### Licenses to evaluate

LeafyPaw selected the [MIT License](LICENSE) on 2026-12-15. The earlier options below remain as research history.

| License | Practical design consequence to evaluate |
| --- | --- |
| Apache-2.0 | Permissive reuse; preserves notices and includes an express patent license. |
| MIT | Short permissive terms and broad reuse; fewer express patent provisions than Apache-2.0. |
| MPL-2.0 | File-level reciprocity for covered files while allowing separate files under other terms. |
| AGPL-3.0-only | Strong copyleft with network-use source offer obligations; review carefully for hosted deployments and integrations. |

These are plain-language orientation notes, not legal advice. Verify exact obligations, compatibility, third-party notices, model terms and whether dual licensing is desired before choosing. The OSI list identifies OSI-approved licenses and SPDX IDs; SPDX provides canonical identifiers and license texts. [OSI approved licenses](https://opensource.org/licenses), [SPDX license list](https://spdx.org/licenses/), [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

## Evidence limits and known risks

- Vendor feature pages are marketing material and can vary by edition, release, commercial package or deployment. They establish publicly advertised workflows, not independently tested performance.
- Public documentation is uneven. The SAP result used here is an official EWM replenishment page; it is not a full feature or security audit of the current SAP product.
- Several capabilities require local physical equipment, carrier accounts, identity providers, government rules or test tenants. No integration should be marked verified without testing against that dependency.
- Open-source availability does not imply a compatible license for Squirrel. Connector SDKs, model weights, fonts, barcode libraries and sample datasets need a release-time license audit.
- Local inference can be slow or inaccurate on modest hardware. Model suitability, German/English performance and RAM/VRAM usage are unmeasured until the benchmark suite runs.
- A local inference runtime avoids per-request cloud dependence after installation, but model downloads, runtime distribution and model notices/licensing still need a separate offline/release plan.
- Tax, accounting, electronic invoicing and labor analytics are jurisdiction-sensitive. Squirrel must distinguish operational support from certified/legal compliance.

## Research decisions carried forward

### PostgreSQL tenant isolation and pooled transactions

The PostgreSQL row-security documentation says enabled tables default to deny when no applicable policy exists, but superusers and roles with `BYPASSRLS` always bypass policies and table owners normally do unless `FORCE ROW LEVEL SECURITY` is set. Policy `USING` expressions constrain visible/target rows; write policies also need `WITH CHECK` to constrain inserted or updated row values. PostgreSQL's `set_config` applies only until the current transaction ends when its third argument is `true`. The node-postgres transaction guide requires all transaction statements to use one checked-out client, which must be released afterward. See the [PostgreSQL row-security guide](https://www.postgresql.org/docs/current/ddl-rowsecurity.html), [PostgreSQL configuration functions](https://www.postgresql.org/docs/current/functions-admin.html), and [node-postgres transaction guide](https://node-postgres.com/features/transactions).

Implementation implication: tenant context belongs in the trusted transaction boundary, not a session-wide pooled connection setting. Derive it from authenticated tenant membership before entering that boundary, keep runtime credentials separate from migration ownership, and treat RLS as a second boundary. A tenant GUC is not membership proof: arbitrary SQL running as the application role can set it. Current verification only exercises the call protocol with fake clients; there is no live PostgreSQL/RLS evidence yet.

1. Make the stock ledger and operation state machine the first durable vertical feature.
2. Express putaway, allocation, FEFO/FIFO selection and replenishment as inspectable deterministic policies.
3. Give every module/tool a versioned schema and permission boundary.
4. Treat offline writes as queued intents with idempotency and explicit conflict resolution; never silently merge independent inventory changes.
5. Evaluate AI only on a reproducible task set and publish measurements only after they are actually collected.
6. Preserve self-hosting and no-cloud operation as the default deployment path.
