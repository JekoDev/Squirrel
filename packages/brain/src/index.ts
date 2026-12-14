import { isIP } from 'node:net';

export type BrainToolSchema = Record<string, unknown>;
export type BrainToolDefinition = { name: string; description: string; parameters: BrainToolSchema };
export type BrainToolCall = { id: string; name: string; arguments: unknown };
export type BrainMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  toolCallId?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: unknown }>;
};
export type BrainCompletionRequest = { messages: BrainMessage[]; tools: BrainToolDefinition[] };
export type BrainCompletion = { content: string | null; toolCalls: BrainToolCall[] };

export interface ModelProvider {
  readonly id: string;
  readonly model: string;
  readonly remote: boolean;
  complete(request: BrainCompletionRequest): Promise<BrainCompletion>;
}

export class BrainProviderError extends Error {
  constructor(readonly code: 'AI_PROVIDER_UNAVAILABLE' | 'AI_PROVIDER_REJECTED', message: string) {
    super(message);
    this.name = 'BrainProviderError';
  }
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1';
}

function isPrivateIPv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
    || (a === 192 && (b === 0 || b === 2)) || (a === 198 && (b === 18 || b === 19 || b === 51))
    || (a === 203 && b === 0) || a >= 224;
}

function assertProviderUrl(value: string, remoteEnabled: boolean, apiKey: string | undefined): URL {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error('SQUIRREL_AI_BASE_URL must be an absolute URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('The model endpoint must use HTTP(S) and cannot contain credentials, query parameters or a fragment.');
  }
  if (url.pathname.startsWith('//')) throw new Error('The model endpoint path must start with a single slash.');
  const loopback = isLoopbackHost(url.hostname);
  const ipVersion = isIP(url.hostname.replace(/^\[|\]$/g, ''));
  if (!loopback) {
    if (!remoteEnabled || url.protocol !== 'https:' || !apiKey) {
      throw new Error('Remote model endpoints require HTTPS, an API key and SQUIRREL_AI_REMOTE_ENABLED=true.');
    }
    if (ipVersion === 6) throw new Error('Remote endpoints must use a DNS hostname, not an IPv6 literal.');
    if (ipVersion === 4 && isPrivateIPv4(url.hostname)) {
      throw new Error('Remote endpoints cannot use private or reserved IP addresses.');
    }
  }
  return url;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function parseResponse(value: unknown): BrainCompletion {
  const root = record(value);
  const choices = root && Array.isArray(root.choices) ? root.choices : [];
  const choice = record(choices[0]);
  const message = choice && record(choice.message);
  if (!message) throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'The model returned an invalid response.');
  const content = typeof message.content === 'string' ? message.content : null;
  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const toolCalls = rawCalls.map((item, index): BrainToolCall => {
    const call = record(item);
    const fn = call && record(call.function);
    if (!call || !fn || typeof call.id !== 'string' || typeof fn.name !== 'string' || typeof fn.arguments !== 'string') {
      throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'The model returned an invalid tool call.');
    }
    let args: unknown;
    try { args = JSON.parse(fn.arguments) as unknown; }
    catch { throw new BrainProviderError('AI_PROVIDER_REJECTED', 'The model returned malformed tool arguments.'); }
    return { id: call.id.slice(0, 160) || `tool-call-${index}`, name: fn.name.slice(0, 120), arguments: args };
  });
  return { content, toolCalls };
}

function parseOllamaResponse(value: unknown): BrainCompletion {
  const root = record(value);
  const message = root && record(root.message);
  if (!message) throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Ollama returned an invalid response.');
  const content = typeof message.content === 'string' ? message.content : null;
  const rawCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const toolCalls = rawCalls.map((item, index): BrainToolCall => {
    const call = record(item);
    const fn = call && record(call.function);
    if (!fn || typeof fn.name !== 'string' || fn.name.length === 0) {
      throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Ollama returned an invalid tool call.');
    }
    let args: unknown = fn.arguments;
    if (typeof args === 'string') {
      try { args = JSON.parse(args) as unknown; }
      catch { throw new BrainProviderError('AI_PROVIDER_REJECTED', 'Ollama returned malformed tool arguments.'); }
    }
    if (!record(args)) throw new BrainProviderError('AI_PROVIDER_REJECTED', 'Ollama returned malformed tool arguments.');
    const id = typeof call?.id === 'string' && call.id.trim() ? call.id : `ollama-call-${index}`;
    return { id: id.slice(0, 160), name: fn.name.slice(0, 120), arguments: args };
  });
  return { content, toolCalls };
}

function anthropicToolName(name: string): string {
  const safeName = name.replace(/[^A-Za-z0-9_-]/g, '_');
  if (!safeName || safeName.length > 64) {
    throw new BrainProviderError('AI_PROVIDER_REJECTED', 'A tool name cannot be represented safely for the Anthropic API.');
  }
  return safeName;
}

function parseAnthropicResponse(value: unknown, internalNames: Map<string, string>): BrainCompletion {
  const root = record(value);
  const blocks = root && Array.isArray(root.content) ? root.content : null;
  if (!blocks) throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Anthropic returned an invalid response.');
  const textBlocks: string[] = [];
  const toolCalls: BrainToolCall[] = [];
  for (const [index, rawBlock] of blocks.entries()) {
    const block = record(rawBlock);
    if (!block) throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Anthropic returned an invalid content block.');
    if (block.type === 'text') {
      if (typeof block.text !== 'string') throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Anthropic returned an invalid text block.');
      textBlocks.push(block.text);
    } else if (block.type === 'tool_use') {
      if (typeof block.id !== 'string' || !block.id.trim() || typeof block.name !== 'string' || !block.name.trim()) {
        throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Anthropic returned an invalid tool call.');
      }
      if (!record(block.input)) throw new BrainProviderError('AI_PROVIDER_REJECTED', 'Anthropic returned malformed tool arguments.');
      const id = block.id.slice(0, 160) || `anthropic-call-${index}`;
      const providerName = block.name.slice(0, 64);
      toolCalls.push({
        id,
        name: internalNames.get(providerName) ?? providerName,
        arguments: block.input,
      });
    }
  }
  return { content: textBlocks.length ? textBlocks.join('\n') : null, toolCalls };
}

/** Adapter for local runtimes and services that implement the OpenAI chat-completions tool protocol. */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly id = 'openai-compatible';
  readonly remote: boolean;
  private readonly endpoint: URL;

  constructor(
    private readonly options: { baseUrl: string; model: string; apiKey?: string; remoteEnabled?: boolean; timeoutMs?: number },
  ) {
    this.endpoint = assertProviderUrl(options.baseUrl.trim(), options.remoteEnabled ?? false, options.apiKey);
    this.remote = !isLoopbackHost(this.endpoint.hostname);
    if (!options.model.trim() || options.model.length > 200) throw new Error('SQUIRREL_AI_MODEL must contain 1–200 characters.');
  }

  get model(): string { return this.options.model; }

  async complete(request: BrainCompletionRequest): Promise<BrainCompletion> {
    const endpoint = new URL(`${this.endpoint.pathname.replace(/\/$/, '')}/chat/completions`, this.endpoint.origin);
    const timeoutMs = Math.max(1_000, Math.min(this.options.timeoutMs ?? 12_000, 30_000));
    const signal = AbortSignal.timeout(timeoutMs);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (this.options.apiKey) headers.Authorization = `Bearer ${this.options.apiKey}`;
    const body = {
      model: this.options.model,
      messages: request.messages.map((message) => ({
        role: message.role,
        content: message.content,
        ...(message.toolCallId ? { tool_call_id: message.toolCallId } : {}),
        ...(message.toolCalls ? { tool_calls: message.toolCalls.map((call) => ({
          id: call.id, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) },
        })) } : {}),
      })),
      ...(request.tools.length ? { tools: request.tools.map((tool) => ({
        type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      })), tool_choice: 'auto' } : {}),
      temperature: 0,
      max_tokens: 800,
    };
    let response: Response;
    try {
      response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error' });
    } catch {
      throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'The configured model endpoint could not be reached in time.');
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 422) {
        throw new BrainProviderError('AI_PROVIDER_REJECTED', `The configured model rejected the request (${response.status}).`);
      }
      throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', `The configured model is unavailable (${response.status}).`);
    }
    const responseText = await response.text();
    if (responseText.length > 1_000_000) throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'The model response exceeded the size limit.');
    let parsed: unknown;
    try { parsed = JSON.parse(responseText) as unknown; }
    catch { throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'The model returned invalid JSON.'); }
    return parseResponse(parsed);
  }
}

/** Native Ollama chat adapter. HTTP is allowed only for a loopback endpoint unless remote opt-in is explicit. */
export class OllamaProvider implements ModelProvider {
  readonly id = 'ollama';
  readonly remote: boolean;
  private readonly endpoint: URL;

  constructor(
    private readonly options: { baseUrl: string; model: string; apiKey?: string; remoteEnabled?: boolean; timeoutMs?: number },
  ) {
    this.endpoint = assertProviderUrl(options.baseUrl.trim(), options.remoteEnabled ?? false, options.apiKey);
    this.remote = !isLoopbackHost(this.endpoint.hostname);
    if (!options.model.trim() || options.model.length > 200) throw new Error('SQUIRREL_AI_MODEL must contain 1–200 characters.');
  }

  get model(): string { return this.options.model; }

  async complete(request: BrainCompletionRequest): Promise<BrainCompletion> {
    const endpoint = new URL(`${this.endpoint.pathname.replace(/\/$/, '')}/api/chat`, this.endpoint.origin);
    const timeoutMs = Math.max(1_000, Math.min(this.options.timeoutMs ?? 12_000, 30_000));
    const signal = AbortSignal.timeout(timeoutMs);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (this.options.apiKey) headers.Authorization = `Bearer ${this.options.apiKey}`;
    const toolNameById = new Map<string, string>();
    const messages = request.messages.map((message) => {
      if (message.role === 'assistant' && message.toolCalls) {
        const toolCalls = message.toolCalls.map((call) => {
          toolNameById.set(call.id, call.name);
          return { function: { name: call.name, arguments: call.arguments } };
        });
        return { role: 'assistant', content: message.content ?? '', tool_calls: toolCalls };
      }
      if (message.role === 'tool') {
        const toolName = message.toolCallId ? toolNameById.get(message.toolCallId) : undefined;
        if (!toolName) throw new BrainProviderError('AI_PROVIDER_REJECTED', 'The assistant history contains an unmatched Ollama tool result.');
        return { role: 'tool', tool_name: toolName, content: message.content ?? '' };
      }
      return { role: message.role, content: message.content ?? '' };
    });
    const body = {
      model: this.options.model,
      messages,
      ...(request.tools.length ? { tools: request.tools.map((tool) => ({
        type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters },
      })) } : {}),
      stream: false,
      options: { temperature: 0, num_predict: 800 },
    };
    let response: Response;
    try {
      response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error' });
    } catch {
      throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'The configured Ollama endpoint could not be reached in time.');
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403 || response.status === 404 || response.status === 422) {
        throw new BrainProviderError('AI_PROVIDER_REJECTED', `Ollama rejected the request (${response.status}).`);
      }
      throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', `Ollama is unavailable (${response.status}).`);
    }
    const responseText = await response.text();
    if (responseText.length > 1_000_000) throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Ollama response exceeded the size limit.');
    let parsed: unknown;
    try { parsed = JSON.parse(responseText) as unknown; }
    catch { throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Ollama returned invalid JSON.'); }
    return parseOllamaResponse(parsed);
  }
}

/** Native Anthropic Messages API adapter. Remote use follows the same explicit HTTPS/key policy as other providers. */
export class AnthropicProvider implements ModelProvider {
  readonly id = 'anthropic';
  readonly remote: boolean;
  private readonly endpoint: URL;

  constructor(
    private readonly options: { baseUrl: string; model: string; apiKey?: string; remoteEnabled?: boolean; timeoutMs?: number },
  ) {
    this.endpoint = assertProviderUrl(options.baseUrl.trim(), options.remoteEnabled ?? false, options.apiKey);
    this.remote = !isLoopbackHost(this.endpoint.hostname);
    if (!options.model.trim() || options.model.length > 200) throw new Error('SQUIRREL_AI_MODEL must contain 1–200 characters.');
  }

  get model(): string { return this.options.model; }

  async complete(request: BrainCompletionRequest): Promise<BrainCompletion> {
    const basePath = this.endpoint.pathname.replace(/\/$/, '');
    const messagePath = basePath.endsWith('/v1') ? `${basePath}/messages` : `${basePath}/v1/messages`;
    const endpoint = new URL(messagePath, this.endpoint.origin);
    const timeoutMs = Math.max(1_000, Math.min(this.options.timeoutMs ?? 12_000, 30_000));
    const signal = AbortSignal.timeout(timeoutMs);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'anthropic-version': '2026-10-21',
    };
    if (this.options.apiKey) headers.Authorization = `Bearer ${this.options.apiKey}`;

    const providerNameByTool = new Map<string, string>();
    const toolNameByProvider = new Map<string, string>();
    for (const tool of request.tools) {
      const providerName = anthropicToolName(tool.name);
      const existing = toolNameByProvider.get(providerName);
      if (existing && existing !== tool.name) {
        throw new BrainProviderError('AI_PROVIDER_REJECTED', 'Two tool names collide in the Anthropic API format.');
      }
      providerNameByTool.set(tool.name, providerName);
      toolNameByProvider.set(providerName, tool.name);
    }

    const systemParts: string[] = [];
    const messages: Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> = [];
    const knownToolUses = new Set<string>();
    let pendingToolResults: Array<Record<string, unknown>> = [];
    const flushToolResults = () => {
      if (pendingToolResults.length) {
        messages.push({ role: 'user', content: pendingToolResults });
        pendingToolResults = [];
      }
    };

    for (const message of request.messages) {
      if (message.role === 'system') {
        flushToolResults();
        if (message.content) systemParts.push(message.content);
        continue;
      }
      if (message.role === 'tool') {
        if (!message.toolCallId || !knownToolUses.has(message.toolCallId)) {
          throw new BrainProviderError('AI_PROVIDER_REJECTED', 'The assistant history contains an unmatched Anthropic tool result.');
        }
        knownToolUses.delete(message.toolCallId);
        pendingToolResults.push({
          type: 'tool_result',
          tool_use_id: message.toolCallId,
          content: message.content ?? '',
        });
        continue;
      }

      flushToolResults();
      if (message.role === 'assistant' && message.toolCalls?.length) {
        const content: Array<Record<string, unknown>> = [];
        if (message.content) content.push({ type: 'text', text: message.content });
        for (const call of message.toolCalls) {
          if (!call.id || !call.name || !record(call.arguments) || knownToolUses.has(call.id)) {
            throw new BrainProviderError('AI_PROVIDER_REJECTED', 'The assistant history contains an invalid Anthropic tool call.');
          }
          knownToolUses.add(call.id);
          const providerName = providerNameByTool.get(call.name) ?? anthropicToolName(call.name);
          content.push({ type: 'tool_use', id: call.id, name: providerName, input: call.arguments });
        }
        messages.push({ role: 'assistant', content });
      } else {
        messages.push({ role: message.role, content: message.content ?? '' });
      }
    }
    flushToolResults();
    if (knownToolUses.size > 0) {
      throw new BrainProviderError('AI_PROVIDER_REJECTED', 'The assistant history is missing an Anthropic tool result.');
    }

    const body = {
      model: this.options.model,
      max_tokens: 800,
      ...(systemParts.length ? { system: systemParts.join('\n') } : {}),
      messages,
      ...(request.tools.length ? {
        tools: request.tools.map((tool) => ({
          name: providerNameByTool.get(tool.name),
          description: tool.description,
          input_schema: tool.parameters,
        })),
        tool_choice: { type: 'auto' },
      } : {}),
    };
    let response: Response;
    try {
      response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body), signal, redirect: 'error' });
    } catch {
      throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'The configured Anthropic endpoint could not be reached in time.');
    }
    if (!response.ok) {
      if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404 || response.status === 422) {
        throw new BrainProviderError('AI_PROVIDER_REJECTED', `Anthropic rejected the request (${response.status}).`);
      }
      throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', `Anthropic is unavailable (${response.status}).`);
    }
    const responseText = await response.text();
    if (responseText.length > 1_000_000) throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Anthropic response exceeded the size limit.');
    let parsed: unknown;
    try { parsed = JSON.parse(responseText) as unknown; }
    catch { throw new BrainProviderError('AI_PROVIDER_UNAVAILABLE', 'Anthropic returned invalid JSON.'); }
    return parseAnthropicResponse(parsed, toolNameByProvider);
  }
}

export type ProviderSetup =
  | { status: 'not_configured'; provider: null; issue: null }
  | { status: 'misconfigured'; provider: null; issue: string }
  | { status: 'ready'; provider: OpenAICompatibleProvider | OllamaProvider | AnthropicProvider; issue: null };

export type LocalBrainProviderConfiguration = {
  providerKind: 'openai-compatible' | 'ollama';
  baseUrl: string;
  model: string;
};

/** Detect an externally hosted environment endpoint even when its credentials/options are incomplete. */
export function environmentMayUseRemoteProvider(environment: NodeJS.ProcessEnv = process.env): boolean {
  const baseUrl = environment.SQUIRREL_AI_BASE_URL?.trim() ?? '';
  if (!baseUrl) return false;
  try {
    return !isLoopbackHost(new URL(baseUrl).hostname);
  } catch {
    return environment.SQUIRREL_AI_REMOTE_ENABLED === 'true';
  }
}

export function providerFromEnvironment(environment: NodeJS.ProcessEnv = process.env): ProviderSetup {
  const baseUrl = environment.SQUIRREL_AI_BASE_URL?.trim() ?? '';
  const model = environment.SQUIRREL_AI_MODEL?.trim() ?? '';
  const providerKind = environment.SQUIRREL_AI_PROVIDER?.trim().toLowerCase() ?? '';
  if (!baseUrl && !model && !providerKind) return { status: 'not_configured', provider: null, issue: null };
  if (!baseUrl || !model) return { status: 'misconfigured', provider: null, issue: 'Set both SQUIRREL_AI_BASE_URL and SQUIRREL_AI_MODEL.' };
  if (providerKind && providerKind !== 'openai-compatible' && providerKind !== 'ollama' && providerKind !== 'anthropic') {
    return { status: 'misconfigured', provider: null, issue: 'SQUIRREL_AI_PROVIDER must be openai-compatible, ollama, or anthropic.' };
  }
  const timeoutMs = Number(environment.SQUIRREL_AI_TIMEOUT_MS ?? 12_000);
  try {
    const options = {
      baseUrl,
      model,
      ...(environment.SQUIRREL_AI_API_KEY ? { apiKey: environment.SQUIRREL_AI_API_KEY } : {}),
      remoteEnabled: environment.SQUIRREL_AI_REMOTE_ENABLED === 'true',
      timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 12_000,
    };
    const provider = providerKind === 'ollama'
      ? new OllamaProvider(options)
      : providerKind === 'anthropic'
        ? new AnthropicProvider(options)
        : new OpenAICompatibleProvider(options);
    return { status: 'ready', provider, issue: null };
  } catch (error) {
    return { status: 'misconfigured', provider: null, issue: error instanceof Error ? error.message : 'The model provider configuration is invalid.' };
  }
}

/** Build a provider from UI-managed settings, restricted to a loopback endpoint and no credentials. */
export function providerFromLocalConfiguration(configuration: LocalBrainProviderConfiguration): ProviderSetup {
  return providerFromEnvironment({
    SQUIRREL_AI_PROVIDER: configuration.providerKind,
    SQUIRREL_AI_BASE_URL: configuration.baseUrl,
    SQUIRREL_AI_MODEL: configuration.model,
    SQUIRREL_AI_TIMEOUT_MS: '12000',
    SQUIRREL_AI_REMOTE_ENABLED: 'false',
  });
}

export { searchSquirrelHelp, squirrelHelpGuides } from './help.ts';
export type { BrainHelpGuide } from './help.ts';
