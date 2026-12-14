import Ajv2020, { type AnySchema, type ValidateFunction } from 'ajv/dist/2020.js';

export type JsonSchema = Record<string, unknown>;
export type ConnectorDirection = 'inbound' | 'outbound';
export type ConnectorImplementationStatus =
  | 'contract_only'
  | 'mock_tested'
  | 'sandbox_tested'
  | 'production_system_tested';

export type ConnectorIssue = {
  path: string;
  code: string;
};

export type ConnectorDescriptor = {
  adapterId: string;
  version: string;
  implementationStatus: ConnectorImplementationStatus;
  supportedDirections: ConnectorDirection[];
  objectTypes: string[];
  requiredSecrets: string[];
  configurationSchema: JsonSchema;
  requestSchema: JsonSchema;
  resultSchema: JsonSchema;
  maxRequestBytes: number;
  maxResultBytes: number;
  timeoutMs: number;
};

export type ConnectorRunRequest = {
  tenantId: string;
  connectorId: string;
  direction: ConnectorDirection;
  objectType: string;
  mappingVersion: string;
  idempotencyKey: string;
  cursor?: string | null;
  records?: unknown[];
  filters?: Record<string, unknown>;
};

export type ConnectorReceipt = {
  receiptId: string;
  outcome: 'confirmed' | 'unknown';
  remoteVersion: string | null;
};

export type ConnectorRunResult = {
  status: 'succeeded' | 'partial';
  records: unknown[];
  issues: Array<ConnectorIssue & { rowNumber?: number }>;
  nextCursor: string | null;
  receipt: ConnectorReceipt;
};

export type ConnectorContext = Readonly<{
  tenantId: string;
  connectorId: string;
  runId: string;
  traceId: string;
  deadlineAt: string;
  allowedHosts: readonly string[];
  allowedSecretNames: readonly string[];
  getSecret: (name: string) => Promise<string | undefined>;
}>;

export type ConnectorConfigValidation =
  | { valid: true; normalized?: unknown }
  | { valid: false; issues: ConnectorIssue[] };

export type ConnectorConnectionTest =
  | { status: 'connected'; remoteSystem: string; remoteVersion?: string }
  | { status: 'failed'; code: string };

export interface ConnectorAdapter {
  readonly descriptor: ConnectorDescriptor;
  validateConfig(config: unknown): ConnectorConfigValidation;
  testConnection(config: unknown, context: ConnectorContext, signal: AbortSignal): Promise<ConnectorConnectionTest>;
  run(
    request: ConnectorRunRequest,
    config: unknown,
    context: ConnectorContext,
    signal: AbortSignal,
  ): Promise<ConnectorRunResult>;
  verify?(receipt: ConnectorReceipt, config: unknown, context: ConnectorContext, signal: AbortSignal): Promise<boolean>;
}

export type ConnectorErrorCode =
  | 'CONNECTOR_CONTRACT_INVALID'
  | 'CONNECTOR_CONFIG_INVALID'
  | 'CONNECTOR_REQUEST_INVALID'
  | 'CONNECTOR_RESULT_INVALID'
  | 'CONNECTOR_SECRET_ACCESS_DENIED'
  | 'CONNECTOR_CONTEXT_INVALID'
  | 'CONNECTOR_CANCELLED'
  | 'CONNECTOR_DEADLINE_EXCEEDED'
  | 'CONNECTOR_REMOTE_UNAVAILABLE'
  | 'CONNECTOR_REMOTE_RATE_LIMITED'
  | 'CONNECTOR_REMOTE_AUTH_FAILED'
  | 'CONNECTOR_REMOTE_OUTCOME_UNKNOWN'
  | 'CONNECTOR_ADAPTER_FAILED';

const errorMessages: Record<ConnectorErrorCode, string> = {
  CONNECTOR_CONTRACT_INVALID: 'The connector contract is invalid.',
  CONNECTOR_CONFIG_INVALID: 'The connector configuration is invalid.',
  CONNECTOR_REQUEST_INVALID: 'The connector request is invalid.',
  CONNECTOR_RESULT_INVALID: 'The connector returned an invalid result.',
  CONNECTOR_SECRET_ACCESS_DENIED: 'The connector is not authorized to read that secret.',
  CONNECTOR_CONTEXT_INVALID: 'The connector run context is invalid.',
  CONNECTOR_CANCELLED: 'The connector run was cancelled.',
  CONNECTOR_DEADLINE_EXCEEDED: 'The connector run exceeded its deadline.',
  CONNECTOR_REMOTE_UNAVAILABLE: 'The remote system is temporarily unavailable.',
  CONNECTOR_REMOTE_RATE_LIMITED: 'The remote system rate limited the connector.',
  CONNECTOR_REMOTE_AUTH_FAILED: 'The remote system rejected connector authentication.',
  CONNECTOR_REMOTE_OUTCOME_UNKNOWN: 'The remote operation may have completed; reconcile before retrying.',
  CONNECTOR_ADAPTER_FAILED: 'The connector could not complete its run.',
};

const errorDefaults: Record<ConnectorErrorCode, { retryable: boolean; outcomeUnknown: boolean }> = {
  CONNECTOR_CONTRACT_INVALID: { retryable: false, outcomeUnknown: false },
  CONNECTOR_CONFIG_INVALID: { retryable: false, outcomeUnknown: false },
  CONNECTOR_REQUEST_INVALID: { retryable: false, outcomeUnknown: false },
  CONNECTOR_RESULT_INVALID: { retryable: false, outcomeUnknown: false },
  CONNECTOR_SECRET_ACCESS_DENIED: { retryable: false, outcomeUnknown: false },
  CONNECTOR_CONTEXT_INVALID: { retryable: false, outcomeUnknown: false },
  CONNECTOR_CANCELLED: { retryable: false, outcomeUnknown: false },
  CONNECTOR_DEADLINE_EXCEEDED: { retryable: false, outcomeUnknown: false },
  CONNECTOR_REMOTE_UNAVAILABLE: { retryable: true, outcomeUnknown: false },
  CONNECTOR_REMOTE_RATE_LIMITED: { retryable: true, outcomeUnknown: false },
  CONNECTOR_REMOTE_AUTH_FAILED: { retryable: false, outcomeUnknown: false },
  CONNECTOR_REMOTE_OUTCOME_UNKNOWN: { retryable: false, outcomeUnknown: true },
  CONNECTOR_ADAPTER_FAILED: { retryable: false, outcomeUnknown: false },
};

export class ConnectorExecutionError extends Error {
  readonly code: ConnectorErrorCode;
  readonly retryable: boolean;
  readonly outcomeUnknown: boolean;
  readonly issues?: ConnectorIssue[];

  constructor(
    code: ConnectorErrorCode,
    options: { retryable?: boolean; outcomeUnknown?: boolean; issues?: ConnectorIssue[] } = {},
  ) {
    super(errorMessages[code]);
    this.name = 'ConnectorExecutionError';
    this.code = code;
    this.retryable = options.retryable ?? errorDefaults[code].retryable;
    this.outcomeUnknown = options.outcomeUnknown ?? errorDefaults[code].outcomeUnknown;
    if (options.issues) this.issues = options.issues.slice(0, 25).map((issue) => ({
      path: issue.path.slice(0, 160),
      code: issue.code.slice(0, 80),
    }));
  }
}

type CompiledContract = {
  descriptor: ConnectorDescriptor;
  config: ValidateFunction;
  request: ValidateFunction;
  result: ValidateFunction;
};

function safeSchema(value: JsonSchema, maxBytes = 100_000): boolean {
  let encoded: string;
  try {
    encoded = JSON.stringify(value);
  } catch {
    return false;
  }
  if (!encoded || Buffer.byteLength(encoded, 'utf8') > maxBytes) return false;

  const visit = (item: unknown, depth: number): boolean => {
    if (depth > 64) return false;
    if (Array.isArray(item)) return item.every((entry) => visit(entry, depth + 1));
    if (!item || typeof item !== 'object') return true;
    for (const [key, nested] of Object.entries(item)) {
      if (key === '$ref' && typeof nested === 'string' && !nested.startsWith('#')) return false;
      if (!visit(nested, depth + 1)) return false;
    }
    return true;
  };
  return visit(value, 0);
}

function compileContract(adapter: ConnectorAdapter): CompiledContract {
  const descriptor = adapter?.descriptor;
  if (!descriptor || typeof descriptor !== 'object'
    || !/^[a-z0-9][a-z0-9._-]{1,119}$/.test(descriptor.adapterId)
    || !/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(descriptor.version)
    || !['contract_only', 'mock_tested', 'sandbox_tested', 'production_system_tested'].includes(descriptor.implementationStatus)
    || !Array.isArray(descriptor.supportedDirections) || descriptor.supportedDirections.length === 0
    || descriptor.supportedDirections.some((direction) => direction !== 'inbound' && direction !== 'outbound')
    || !Array.isArray(descriptor.objectTypes) || descriptor.objectTypes.length === 0
    || descriptor.objectTypes.some((type) => typeof type !== 'string' || type.length === 0 || type.length > 100)
    || !Array.isArray(descriptor.requiredSecrets)
    || descriptor.requiredSecrets.some((name) => typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(name))
    || !Number.isInteger(descriptor.maxRequestBytes) || descriptor.maxRequestBytes < 1 || descriptor.maxRequestBytes > 1_000_000
    || !Number.isInteger(descriptor.maxResultBytes) || descriptor.maxResultBytes < 1 || descriptor.maxResultBytes > 5_000_000
    || !Number.isInteger(descriptor.timeoutMs) || descriptor.timeoutMs < 1 || descriptor.timeoutMs > 300_000
    || !safeSchema(descriptor.configurationSchema)
    || !safeSchema(descriptor.requestSchema)
    || !safeSchema(descriptor.resultSchema)) {
    throw new ConnectorExecutionError('CONNECTOR_CONTRACT_INVALID');
  }

  try {
    const ajv = new Ajv2020({ allErrors: true, strict: true, validateSchema: true });
    return {
      descriptor,
      config: ajv.compile(descriptor.configurationSchema as AnySchema),
      request: ajv.compile(descriptor.requestSchema as AnySchema),
      result: ajv.compile(descriptor.resultSchema as AnySchema),
    };
  } catch {
    throw new ConnectorExecutionError('CONNECTOR_CONTRACT_INVALID');
  }
}

function schemaIssues(validate: ValidateFunction): ConnectorIssue[] {
  return (validate.errors ?? []).slice(0, 25).map((error) => ({
    path: error.instancePath || '/',
    code: error.keyword,
  }));
}

function snapshotJson(value: unknown, code: ConnectorErrorCode): { value: unknown; bytes: number } {
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new ConnectorExecutionError(code);
  }
  if (typeof encoded !== 'string') throw new ConnectorExecutionError(code);
  try {
    return { value: JSON.parse(encoded) as unknown, bytes: Buffer.byteLength(encoded, 'utf8') };
  } catch {
    throw new ConnectorExecutionError(code);
  }
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
  return value;
}

function validateContext(context: ConnectorContext): void {
  if (!context || typeof context !== 'object'
    || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(context.tenantId)
    || typeof context.connectorId !== 'string' || context.connectorId.length < 1 || context.connectorId.length > 120
    || typeof context.runId !== 'string' || context.runId.length < 1 || context.runId.length > 120
    || typeof context.traceId !== 'string' || context.traceId.length < 1 || context.traceId.length > 120
    || !Array.isArray(context.allowedHosts) || context.allowedHosts.length > 100
    || context.allowedHosts.some((host) => typeof host !== 'string' || host.length < 1 || host.length > 253)
    || !Array.isArray(context.allowedSecretNames) || context.allowedSecretNames.length > 100
    || context.allowedSecretNames.some((name) => typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(name))
    || typeof context.getSecret !== 'function'
    || !Number.isFinite(Date.parse(context.deadlineAt))) {
    throw new ConnectorExecutionError('CONNECTOR_CONTEXT_INVALID');
  }
}

function connectorContext(adapterContext: ConnectorContext, requiredSecrets: string[], signal: AbortSignal): ConnectorContext {
  const allowedSecrets = new Set(adapterContext.allowedSecretNames);
  for (const name of requiredSecrets) {
    if (!allowedSecrets.has(name)) throw new ConnectorExecutionError('CONNECTOR_SECRET_ACCESS_DENIED');
  }
  const guardedGetSecret = async (name: string): Promise<string | undefined> => {
    if (signal.aborted) throw new ConnectorExecutionError('CONNECTOR_CANCELLED');
    if (!allowedSecrets.has(name)) throw new ConnectorExecutionError('CONNECTOR_SECRET_ACCESS_DENIED');
    const secret = await adapterContext.getSecret(name);
    if (signal.aborted) throw new ConnectorExecutionError('CONNECTOR_CANCELLED');
    return secret;
  };
  return Object.freeze({
    ...adapterContext,
    allowedHosts: Object.freeze([...adapterContext.allowedHosts]),
    allowedSecretNames: Object.freeze([...adapterContext.allowedSecretNames]),
    getSecret: guardedGetSecret,
  });
}

function resultErrorFor(direction: ConnectorDirection): ConnectorExecutionError {
  return new ConnectorExecutionError('CONNECTOR_RESULT_INVALID', { outcomeUnknown: direction === 'outbound' });
}

/** Execute one bounded adapter call without exposing database or process capabilities. */
export async function executeConnector(
  adapter: ConnectorAdapter,
  config: unknown,
  request: ConnectorRunRequest,
  context: ConnectorContext,
  parentSignal?: AbortSignal,
): Promise<ConnectorRunResult> {
  const contract = compileContract(adapter);
  validateContext(context);
  const { descriptor } = contract;

  const requestSnapshot = snapshotJson(request, 'CONNECTOR_REQUEST_INVALID');
  if (!requestSnapshot.value || typeof requestSnapshot.value !== 'object' || Array.isArray(requestSnapshot.value)) {
    throw new ConnectorExecutionError('CONNECTOR_REQUEST_INVALID');
  }
  const validatedRequest = requestSnapshot.value as ConnectorRunRequest;
  if (context.connectorId !== validatedRequest.connectorId || context.tenantId !== validatedRequest.tenantId) {
    throw new ConnectorExecutionError('CONNECTOR_REQUEST_INVALID');
  }
  if (!descriptor.supportedDirections.includes(validatedRequest.direction) || !descriptor.objectTypes.includes(validatedRequest.objectType)) {
    throw new ConnectorExecutionError('CONNECTOR_REQUEST_INVALID');
  }

  const configSnapshot = snapshotJson(config, 'CONNECTOR_CONFIG_INVALID');
  if (!contract.config(configSnapshot.value)) {
    throw new ConnectorExecutionError('CONNECTOR_CONFIG_INVALID', { issues: schemaIssues(contract.config) });
  }
  let configValidation: ConnectorConfigValidation;
  try {
    configValidation = adapter.validateConfig(configSnapshot.value);
  } catch {
    throw new ConnectorExecutionError('CONNECTOR_CONFIG_INVALID');
  }
  if (!configValidation.valid) {
    throw new ConnectorExecutionError('CONNECTOR_CONFIG_INVALID', { issues: configValidation.issues });
  }
  const normalizedConfig = 'normalized' in configValidation
    ? snapshotJson(configValidation.normalized, 'CONNECTOR_CONFIG_INVALID').value
    : configSnapshot.value;

  if (requestSnapshot.bytes > descriptor.maxRequestBytes) {
    throw new ConnectorExecutionError('CONNECTOR_REQUEST_INVALID');
  }
  if (!contract.request(requestSnapshot.value)) {
    throw new ConnectorExecutionError('CONNECTOR_REQUEST_INVALID', { issues: schemaIssues(contract.request) });
  }

  const direction = validatedRequest.direction;
  const deadlineRemaining = Date.parse(context.deadlineAt) - Date.now();
  if (deadlineRemaining <= 0) {
    throw new ConnectorExecutionError('CONNECTOR_DEADLINE_EXCEEDED', { outcomeUnknown: direction === 'outbound' });
  }
  if (parentSignal?.aborted) {
    throw new ConnectorExecutionError('CONNECTOR_CANCELLED', { outcomeUnknown: direction === 'outbound' });
  }

  const controller = new AbortController();
  const safeContext = connectorContext(context, descriptor.requiredSecrets, controller.signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let parentAbortHandler: (() => void) | undefined;
  let rejectCancellation: (error: ConnectorExecutionError) => void = () => {};
  const cancellation = new Promise<never>((_resolve, reject) => { rejectCancellation = reject; });
  const effectiveTimeout = Math.min(descriptor.timeoutMs, deadlineRemaining);
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort('connector deadline exceeded');
      reject(new ConnectorExecutionError('CONNECTOR_DEADLINE_EXCEEDED', { outcomeUnknown: direction === 'outbound' }));
    }, effectiveTimeout);
  });

  try {
    if (parentSignal) {
      parentAbortHandler = () => {
        controller.abort(parentSignal.reason);
        rejectCancellation(new ConnectorExecutionError('CONNECTOR_CANCELLED', { outcomeUnknown: direction === 'outbound' }));
      };
      parentSignal.addEventListener('abort', parentAbortHandler, { once: true });
      if (parentSignal.aborted) parentAbortHandler();
    }
    if (controller.signal.aborted) {
      throw new ConnectorExecutionError('CONNECTOR_CANCELLED', { outcomeUnknown: direction === 'outbound' });
    }
    const run = Promise.resolve().then(() => adapter.run(
      deepFreeze(requestSnapshot.value) as ConnectorRunRequest,
      deepFreeze(normalizedConfig),
      safeContext,
      controller.signal,
    ));
    let result: ConnectorRunResult;
    try {
      result = await Promise.race([run, cancellation, deadline]);
    } catch (error) {
      if (error instanceof ConnectorExecutionError) throw error;
      throw new ConnectorExecutionError('CONNECTOR_ADAPTER_FAILED', { outcomeUnknown: direction === 'outbound' });
    }
    const resultSnapshot = snapshotJson(result, 'CONNECTOR_RESULT_INVALID');
    if (resultSnapshot.bytes > descriptor.maxResultBytes || !contract.result(resultSnapshot.value)) {
      throw resultErrorFor(direction);
    }
    return deepFreeze(resultSnapshot.value) as ConnectorRunResult;
  } finally {
    if (timer) clearTimeout(timer);
    if (parentSignal && parentAbortHandler) parentSignal.removeEventListener('abort', parentAbortHandler);
    if (!controller.signal.aborted) controller.abort('connector run complete');
  }
}
