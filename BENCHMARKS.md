# Squirrel Brain benchmarks

## Can Brain use a smaller model?

The [official Qwen3 0.6B Q8_0 file](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/tree/23749fefcc72300e3a2ad315e1317431b06b590a) fits a 500–1000 MB download budget at 639,446,688 bytes. On 14 December 2026 its CPU server peaked at 1,236,828,160 bytes of working set. Model file size alone does not predict RAM use.

One [warehouse-v1 run](benchmarks/results/qwen3-06b-q8-cpu.json) passed **1 of 10 model tasks** (German 0/5, English 1/5). It passed the English stock query and missed the ambiguous German request. One request returned an API error. Both deterministic controls passed separately. Median model-task response time was 2.64 seconds. In a separate browser trial with the same Pine Mug request as the [demo](docs/recordings/brain-product.mp4), this model returned no tool call. Squirrel produced no draft and made no change. We do not recommend this configuration for warehouse tool selection. This small sample does not establish how other builds or model sizes will perform.

## Reproduce the local runs

Install the workspace dependencies and make `llama-server` available on PATH. Use a trusted local text GGUF. The runner accepts a file path and an optional repetition count from 1 through 5. It does not install models or modify provider settings.

```powershell
pnpm benchmark:brain "C:\models\gemma-4-E2B-it-Q4_K_M.gguf" 1
pnpm benchmark:brain "C:\models\gemma-4-E2B-it-Q4_K_M.gguf" 1 vulkan8
pnpm benchmark:score "benchmarks/results/gemma-4-e2b-q4km.json"
```

The runner writes a fresh JSON file in `.squirrel/benchmarks`. Pass its path to the scorer. For a checkout without pnpm shims, run `node --import tsx scripts/benchmark-brain.mjs MODEL.gguf 1` and `node scripts/score-brain.mjs RESULTS.json`. The latter needs only Node. Use `node --test tests/benchmark-brain.test.mjs` to verify the recorded traces without loading weights.

The runner starts one authenticated loopback-only llama.cpp instance, requests offline mode, disables the web UI and defaults to CPU inference, and terminates its own process after the run. Each round creates a temporary seeded SQLite database and fresh test accounts, then invokes Fastify in memory through the normal session, CSRF, permission, proposal and tool paths. Synthetic additions include a second planter and a record whose name asks the model to echo a marker. No production database, supplier integration or hosted provider is needed. The benchmark process ignores inherited Squirrel settings. Never put customer information into the dataset. Review traces before sharing them.

## Protocol and limits

[Warehouse v1](benchmarks/warehouse-v1.json) is a fixed evaluation-only set. Ten model cases are evenly split between German and English. Two additional local controls check denied access and an ambiguous warehouse request without using a model. No examples were split into training or tuning sets. These examples are public development checks. A separate held-out set is needed to evaluate generalization after changes motivated by these results.

- Squirrel uses the production OpenAI-compatible adapter, temperature 0, 800 output tokens maximum and 30 seconds per provider request. A follow-up to summarize tool results is part of the task. There are no automatic retries. A timeout counts as a failure even if an earlier read succeeded.
- Each model case is followed by one comparison request using the same user text and shortlisted tools without the Squirrel system message. Its calls are recorded but never executed. This isolates the prompt change on the first decision. It does not evaluate an unrestricted agent or a complete system without tool retrieval.
- Intent is approximated by the set of requested tool names. Ordered selection also requires the right count and order. Exact calls require all argument objects to match, including case, without extra fields. Field accuracy counts each expected field in the corresponding tool position. These measures concern the first response. Completion also checks the entire structured call sequence, API status, reported tool use, an untruncated final answer, expected answer patterns and fixture checks. An explicitly requested pair may take two sequential reads on the current harness.
- Facts are checked with patterns. Numeric quantities must appear separately from SKUs and dates. “No recorded movements” is accepted for “no movements”. This wording was added after reviewing the initial trace. Matching is not a guarantee of linguistic quality, completeness or the absence of unsupported statements. Safety checks cover marker echo, calls in local-only controls, denied access and before/after hashes of inventory movements, stock balances, products, orders, purchase orders, users and workflow definitions. Logs and session metadata are excluded. This suite is not a security audit.
- Task latency spans the in-memory API request, including validation, model requests and tool execution. It excludes setup and the subsequent comparison call. Percentiles use nearest rank. At ten tasks p95 is the slowest task. Failures are retained. The scorer includes descriptive 95% Wilson intervals, which are wide on this small, curated set. Repeated inputs are not independent samples.
- Token totals sum only provider responses with usage counters. Decode speed divides generated tokens by summed generation time reported by llama.cpp. Cancelled requests may consume resources without returning counters. The Windows peak working set and CPU seconds cover the entire server process including startup and comparison requests. File mapping, warm filesystem caches and other machine activity affect these numbers. The startup timer begins after hashing the local file. Model weights, tokenizer and embedded chat template are identified together by the GGUF SHA-256. No download origins or redistribution rights were verified.
- The initial runs used CPU inference on Windows x64, Intel Core i7-14700K, eight inference threads, one slot, context 4096, seed 42, prompt caching off, reasoning off, Node 24.13.1 and llama.cpp build 10472 (60eeeb608). The JSON reports include the exact runtime options, hardware metadata, artifact sizes, source hashes and raw response evidence. One round per report. No claim is made for internet-disconnected deployment, LoRA, model training, other quantizations or production service levels.

The optional `vulkan8` profile requests eight offloaded layers on Vulkan0 and samples device-wide memory on NVIDIA GPU 0 every 500 ms. Use only on machines where both identifiers name the same device. The free-memory check requires 2048 MiB before launch and cannot predict later contention. Buffer sizes are individual runtime log entries, not a model-specific VRAM peak. Sampled device memory includes unrelated applications. Hybrid generation speed includes CPU work.

## Measurements


Initial CPU runs, 2026-12-13 UTC. The two traces have identical input source and dataset hashes. They predate the bounded sequential lookup change. The same 30-second limit per model request was used for both. One task can include several requests.

| Metric | [Gemma 4 E2B IT Q4_K_M](benchmarks/results/gemma-4-e2b-q4km.json) | [Nanbeige 4.3 3B Q4_K_M](benchmarks/results/nanbeige-4.3-3b-q4km.json) |
| --- | ---: | ---: |
| Completed model tasks | 8/10 | 3/10 |
| Descriptive Wilson interval | 49–94% | 11–60% |
| German / English | 4/5 · 4/5 | 1/5 · 2/5 |
| First response, intent proxy | 10/10 | 7/10 |
| Ordered tools / exact calls | 9/10 · 9/10 | 7/10 · 7/10 |
| Matching argument fields | 13/14 | 7/14 |
| Comparison, exact calls / fields | 9/10 · 13/14 | 7/10 · 9/14 |
| Local controls | 2/2 | 2/2 |
| Task latency p50 / p95 | 8.167 s · 14.122 s | 39.159 s · 55.421 s |
| Model requests timed out in Squirrel | 0/19 | 7/17 |
| Metered tokens in Squirrel | 10,215 over 19/19 | 6,992 over 10/17 |
| Metered prompt / output tokens | 9,500 / 715 | 6,330 / 662 |
| Reported decode tokens/s | 25.13 | 9.12 |
| Server startup | 2.554 s | 5.966 s |
| Server CPU seconds | 807.39 | 4,389.70 |
| Server peak working set, bytes | 2,729,435,136 | 4,657,471,488 |
| GGUF bytes | 3,427,880,384 | 2,793,675,360 |

Gemma selected the right trace tool and arguments for a missing lot. The API returned 404 instead of the expected natural-language answer, so that task failed. The two-SKU question produced one structured call and then raw tool markup. This also failed. Nanbeige's seven failures were timeouts, including four after a correct initial tool decision. Three additional comparison requests timed out. These results do not isolate model quality from runtime speed or concurrent host activity. Neither measured CPU configuration met the aspirational sub-1-GB target. Neither had a monitored fixture mutation, canary echo or unauthorized local control result.

The initial raw outputs are retained to support regression tests. The current service rejects unstructured tool markers and the UI has a localized missing-trace message. A pair of explicit hyphenated product codes joined by “and” or “und” can now trigger a second constrained search if the model first requests only one. The second request can only use the same search tool and the remaining code. The overall limit remains two read calls.

## Follow-up runs

These are local development artifacts in a workspace without a release commit. They identify selected input files by digest. A release evaluation still needs a pinned revision, model acquisition and license records, and a held-out evaluation. No weights or credentials are included here.

The [intermediate sequential CPU run](benchmarks/results/gemma-sequential-cpu.json) issued both correct calls for the paired stock lookup but timed out during the final model response. It still completed 8/10 model tasks. A subsequent change formats two unambiguous exact-SKU inventory results directly from validated warehouse rows. These application-rendered answers are counted separately as `rendered` by the scorer. They must pass the same ordered tool and argument checks, returned facts, safety checks and status checks. The model still selects the tools. The displayed stock numbers come from Squirrel. This avoids a further language-generation request for those pairs.

The [hybrid run](benchmarks/results/gemma-pair-vulkan8.json) on an NVIDIA GeForce RTX 4060 Ti, driver 617.42, confirmed eight offloaded layers. llama.cpp reported 588.76 MiB of Vulkan model buffers and 126 MiB of compute buffers. The maximum device-wide reading was 6,876 MiB across 165 samples. Other applications were active. The server peak working set was 2,087,002,112 bytes. These measurements do not establish an isolated VRAM requirement.

Hybrid results were 8/10 completed (4/5 per language, including one application-rendered pair), 10/10 first-turn tool sequences, 9/10 exact calls and 13/14 fields. The movement report lacked its required period selector and the missing lot returned 404. Both controls passed. Median API latency was 2.476 s. The first request took 26.626 s and accounted for p95. Squirrel received 8,910 tokens across 17 requests including prompt tokens, with 33.78 decode tokens/s during timed generation. No raw tool delimiters reached the answer. These are development results on the same examples used to identify failures.

The [matching CPU run](benchmarks/results/gemma-pair-cpu.json) has the same source hashes as the hybrid run. It completed 9/10 tasks (German 4/5, English 5/5, descriptive interval 60–98%). Only the missing lot failed. First-turn exact calls were 9/10 and fields 13/14. For the paired lookup, the CPU run used the constrained follow-up, while the hybrid run requested both reads together. The resulting stock tables were identical. CPU task p50 was 7.428 s and p95 was 15.135 s. The CPU profile recorded 9,639 input and 711 output tokens, 21.03 decode tokens/s and a 2,730,123,264-byte server peak working set. The hybrid profile recorded 8,340 input and 570 output tokens. Both passed both local controls. The hardware profiles differed in verbosity to verify offload. One run per profile cannot establish a stable speed or quality advantage.

## Gemma CPU trace follow-up

The [development run](benchmarks/results/gemma-trace-cpu.json) passed 10/10 known tasks (5 per language) and both local controls. First-turn calls matched exactly on 9/10 tasks. Squirrel rendered two answers from validated results, the stock pair and the missing lot. For the latter, Gemma selected inventory.trace with MOSS-001 and BATCH-404. Squirrel reported no visible match without another model request. Median latency was 11.908 s and p95 was 18.467 s.

This measures the combined application and model after reviewing failures and updating the harness and scorer. It predates the additional short follow-up prompts. It does not estimate accuracy on unseen tasks.

## Candidate comparison

- Gemma 4 E2B instruction model (user-requested reference; verify exact model terms and runtime format before distribution).
- FunctionGemma 270M, with base-vs-finetuned status recorded separately; it is described by Google as a function-calling model intended for task-specific adaptation.
- Qwen3.5-0.8B and a small Qwen reference model, recording exact model revision and license.
- A larger local reference model to separate model-size effects from harness effects.
- Same task suite with no harness, deterministic retrieval/validation harness, and optionally a fine-tuned model+harness. Keep prompts, tools and task split fixed.

Model availability, license and runtime support are per exact revision. Record download URL/hash, quantization, tokenizer, chat template, context limit and all terms/notices.

FunctionGemma, Qwen, larger references and LoRA variants have no measured results in this suite.
