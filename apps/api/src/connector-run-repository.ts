import type { DatabaseSync } from 'node:sqlite';
import {
  claimConnectorRuns,
  completeConnectorRun,
  failConnectorRun,
  getConnectorStagingBatch,
  listConnectorRunDeadLetters,
  listConnectorRunUnknownOutcomes,
  listConnectorStagingBatches,
  listConnectorStagingRows,
  replayDeadLetterConnectorRun,
  type ConnectorRun,
  type ConnectorRunDeadLetterView,
  type ConnectorRunQueueOptions,
  type ConnectorRunReplayResult,
  type ConnectorRunResultData,
  type ConnectorRunStatus,
  type ConnectorRunUnknownOutcomeView,
  type ConnectorStagingBatch,
  type ConnectorStagingRow,
} from '@squirrel/db';

export interface ConnectorRunRepository {
  claimReady(workerId: string, options?: ConnectorRunQueueOptions): Promise<ConnectorRun[]>;
  complete(input: { runId: string; workerId: string; result: ConnectorRunResultData; completedAt?: string }): Promise<ConnectorRunStatus | null>;
  fail(input: {
    runId: string; workerId: string; errorCode: string; errorMessage: string; retryable: boolean;
    outcomeUnknown?: boolean; retryAt: string; failedAt?: string;
  }): Promise<ConnectorRunStatus | null>;
  listDeadLetters(tenantId: string): Promise<ConnectorRunDeadLetterView[]>;
  listUnknownOutcomes(tenantId: string): Promise<ConnectorRunUnknownOutcomeView[]>;
  replayDeadLetter(input: { tenantId: string; runId: string; actorId: string; reason: string; replayedAt?: string; confirmedNotApplied?:boolean }): Promise<ConnectorRunReplayResult>;
  listStagingBatches(tenantId: string): Promise<ConnectorStagingBatch[]>;
  getStagingBatch(tenantId: string, batchId: string): Promise<ConnectorStagingBatch | null>;
  listStagingRows(tenantId: string, batchId: string): Promise<ConnectorStagingRow[]>;
}

/** Async port for the worker; SQLite claims are still transactionally durable. */
export class SqliteConnectorRunRepository implements ConnectorRunRepository {
  constructor(private readonly db: DatabaseSync) {}

  async claimReady(workerId: string, options?: ConnectorRunQueueOptions): Promise<ConnectorRun[]> {
    return claimConnectorRuns(this.db, workerId, options);
  }

  async complete(input: { runId: string; workerId: string; result: ConnectorRunResultData; completedAt?: string }): Promise<ConnectorRunStatus | null> {
    return completeConnectorRun(this.db, input);
  }

  async fail(input: {
    runId: string; workerId: string; errorCode: string; errorMessage: string; retryable: boolean;
    outcomeUnknown?: boolean; retryAt: string; failedAt?: string;
  }): Promise<ConnectorRunStatus | null> {
    return failConnectorRun(this.db, input);
  }

  async listDeadLetters(tenantId: string): Promise<ConnectorRunDeadLetterView[]> {
    return listConnectorRunDeadLetters(this.db, tenantId);
  }

  async listUnknownOutcomes(tenantId: string): Promise<ConnectorRunUnknownOutcomeView[]> {
    return listConnectorRunUnknownOutcomes(this.db, tenantId);
  }

  async replayDeadLetter(input: { tenantId: string; runId: string; actorId: string; reason: string; replayedAt?: string; confirmedNotApplied?:boolean }): Promise<ConnectorRunReplayResult> {
    return replayDeadLetterConnectorRun(this.db, input);
  }

  async listStagingBatches(tenantId: string): Promise<ConnectorStagingBatch[]> {
    return listConnectorStagingBatches(this.db, tenantId);
  }

  async getStagingBatch(tenantId: string, batchId: string): Promise<ConnectorStagingBatch | null> {
    return getConnectorStagingBatch(this.db, tenantId, batchId);
  }

  async listStagingRows(tenantId: string, batchId: string): Promise<ConnectorStagingRow[]> {
    return listConnectorStagingRows(this.db, tenantId, batchId);
  }
}
