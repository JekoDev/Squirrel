import {
  ConnectorExecutionError,
  executeConnector,
  type ConnectorAdapter,
  type ConnectorContext,
  type ConnectorRunRequest,
} from '@squirrel/connectors';
import type { ConnectorRun, ConnectorRunResultData } from '@squirrel/db';
import type { ConnectorRunRepository } from './connector-run-repository.ts';

export type ConnectorRuntimeBinding = {
  adapter: ConnectorAdapter;
  config: unknown;
  allowedHosts: readonly string[];
  allowedSecretNames: readonly string[];
  getSecret: (name: string) => Promise<string | undefined>;
};

export interface ConnectorRuntimeProvider {
  registeredBindings?(): { tenantId: string; connectorId: string }[];
  resolve(run: ConnectorRun): Promise<ConnectorRuntimeBinding | undefined>;
}

export type ConnectorWorkerBatchResult = {
  claimed: number;
  succeeded: number;
  partial: number;
  retried: number;
  deadLettered: number;
  outcomeUnknown: number;
  leaseLost: number;
};

function safeFailure(error: unknown): ConnectorExecutionError {
  return error instanceof ConnectorExecutionError ? error : new ConnectorExecutionError('CONNECTOR_ADAPTER_FAILED');
}

function emptyResult(): ConnectorWorkerBatchResult {
  return { claimed: 0, succeeded: 0, partial: 0, retried: 0, deadLettered: 0, outcomeUnknown: 0, leaseLost: 0 };
}

/** Execute one leased connector batch using the same bounded retry policy as durable workflow jobs. */
export async function runConnectorBatch(
  repository: ConnectorRunRepository,
  runtimeProvider: ConnectorRuntimeProvider | undefined,
  workerId: string,
  options: { now?: string; limit?: number; leaseMs?: number; signal?: AbortSignal } = {},
): Promise<ConnectorWorkerBatchResult> {
  if (!runtimeProvider) return emptyResult();
  const timestamp = options.now ?? new Date().toISOString();
  // SDK adapters have a hard 300 s timeout ceiling; retain a lease cushion beyond it.
  const leaseMs = Math.max(options.leaseMs ?? 330_000, 330_000);
  const bindings = runtimeProvider.registeredBindings?.();
  const runs = await repository.claimReady(workerId, {
    now: timestamp, leaseMs, limit: options.limit ?? 1, ...(bindings === undefined ? {} : { bindings }),
  });
  const result = emptyResult();
  result.claimed = runs.length;

  for (const run of runs) {
    let outboundReturned = false;
    try {
      if (options.signal?.aborted) throw new ConnectorExecutionError('CONNECTOR_CANCELLED');
      const binding = await runtimeProvider.resolve(run);
      if (!binding) throw new ConnectorExecutionError('CONNECTOR_ADAPTER_FAILED');
      // Earlier jobs and runtime resolution consume part of this shared batch lease.
      const expiresAt = Date.parse(run.leaseExpiresAt ?? '');
      const now = Date.now();
      if (!Number.isFinite(expiresAt) || expiresAt <= now) {
        result.leaseLost += 1;
        continue;
      }
      const deadlineAt = new Date(Math.min(expiresAt, now + binding.adapter.descriptor.timeoutMs)).toISOString();
      const context: ConnectorContext = {
        tenantId: run.tenantId,
        connectorId: run.connectorId,
        runId: run.id,
        traceId: run.id,
        deadlineAt,
        allowedHosts: binding.allowedHosts,
        allowedSecretNames: binding.allowedSecretNames,
        getSecret: binding.getSecret,
      };
      const connectorResult = await executeConnector(
        binding.adapter,
        binding.config,
        run.request as ConnectorRunRequest,
        context,
        options.signal,
      );
      outboundReturned = run.request.direction === 'outbound';
      const status = await repository.complete({
        runId: run.id,
        workerId,
        result: connectorResult as ConnectorRunResultData,
        completedAt: new Date().toISOString(),
      });
      if (status === 'succeeded') result.succeeded += 1;
      else if (status === 'partial') result.partial += 1;
      else if (status === 'outcome_unknown') result.outcomeUnknown += 1;
      else result.leaseLost += 1;
    } catch (caught) {
      // A local receipt write failure cannot establish that the remote action failed.
      const error = outboundReturned
        ? new ConnectorExecutionError('CONNECTOR_REMOTE_OUTCOME_UNKNOWN')
        : safeFailure(caught);
      const delayMs = Math.min(60_000, 1_000 * (2 ** Math.max(0, run.attempts - 1)));
      const failedAt = new Date().toISOString();
      const retryAt = new Date(Date.parse(failedAt) + delayMs).toISOString();
      const status = await repository.fail({
        runId: run.id,
        workerId,
        errorCode: error.code,
        errorMessage: error.message,
        retryable: error.retryable,
        outcomeUnknown: error.outcomeUnknown,
        retryAt,
        failedAt,
      });
      if (status === 'pending') result.retried += 1;
      else if (status === 'dead_lettered') result.deadLettered += 1;
      else if (status === 'outcome_unknown') result.outcomeUnknown += 1;
      else result.leaseLost += 1;
    }
  }
  return result;
}
