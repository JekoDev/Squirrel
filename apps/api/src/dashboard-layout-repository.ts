import { sqliteTransaction } from '@squirrel/db';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import type { DashboardLayout, DashboardLayoutHistoryEntry, DashboardLayoutRevision } from '@squirrel/layouts';

export type DashboardLayoutState = {
  currentVersion: number;
  publishedRevisionId: string | null;
  draftRevisionId: string | null;
};

export type StoredDashboardLayoutRevision = {
  revisionId: string;
  version: number;
  status: string;
  layoutJson: string;
  contentHash: string;
  createdBy: string;
  createdAt: string;
};

export type DashboardLayoutContext = { tenantId: string; actorId: string };
export type DashboardLayoutValidator = (revision: StoredDashboardLayoutRevision) => DashboardLayout;
type StoredDashboardLayoutRevisionResult = Omit<DashboardLayoutRevision, 'revisionId'> & { revisionId: string };

export interface DashboardLayoutRepository {
  getState(tenantId: string): Promise<DashboardLayoutState>;
  getRevision(tenantId: string, revisionId: string): Promise<StoredDashboardLayoutRevision | null>;
  listHistory(tenantId: string): Promise<DashboardLayoutHistoryEntry[]>;
  saveDraft(input: {
    context: DashboardLayoutContext;
    expectedVersion: number;
    layout: DashboardLayout;
    createdAt: string;
    assertEnabled: (layout: DashboardLayout) => void | Promise<void>;
  }): Promise<DashboardLayoutRevision>;
  publishDraft(input: {
    context: DashboardLayoutContext;
    expectedVersion: number;
    draftRevisionId: string;
    createdAt: string;
    validateRevision: DashboardLayoutValidator;
    assertEnabled: (layout: DashboardLayout) => void | Promise<void>;
  }): Promise<DashboardLayoutRevision>;
  restorePublishedAsDraft(input: {
    context: DashboardLayoutContext;
    expectedVersion: number;
    revisionId: string;
    createdAt: string;
    validateRevision: DashboardLayoutValidator;
    assertEnabled: (layout: DashboardLayout) => void | Promise<void>;
  }): Promise<DashboardLayoutRevision>;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function layoutHash(layout: DashboardLayout) {
  return createHash('sha256').update(stable(layout)).digest('hex');
}

/** Local SQLite persistence for versioned dashboard layout revisions. */
export class SqliteDashboardLayoutRepository implements DashboardLayoutRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  initializeTenants(tenantIds: readonly string[], updatedAt: string): void {
    const insert = this.db.prepare(`INSERT OR IGNORE INTO dashboard_layout_state
      (tenant_id, current_version, published_revision_id, draft_revision_id, updated_at) VALUES (?, 0, NULL, NULL, ?)`);
    for (const tenantId of tenantIds) insert.run(tenantId, updatedAt);
  }

  initializeTenantWithinTransaction(tenantId: string, updatedAt: string): void {
    this.db.prepare(`INSERT OR IGNORE INTO dashboard_layout_state
      (tenant_id, current_version, published_revision_id, draft_revision_id, updated_at) VALUES (?, 0, NULL, NULL, ?)`)
      .run(tenantId, updatedAt);
  }

  async getState(tenantId: string): Promise<DashboardLayoutState> {
    const row = this.db.prepare(`SELECT current_version, published_revision_id, draft_revision_id
      FROM dashboard_layout_state WHERE tenant_id = ?`).get(tenantId) as Record<string, unknown> | undefined;
    if (!row) throw new DomainError('LAYOUT_STATE_UNAVAILABLE', 'Dashboard layout state is unavailable.', 500);
    return {
      currentVersion: Number(row.current_version),
      publishedRevisionId: typeof row.published_revision_id === 'string' ? row.published_revision_id : null,
      draftRevisionId: typeof row.draft_revision_id === 'string' ? row.draft_revision_id : null,
    };
  }

  async getRevision(tenantId: string, revisionId: string): Promise<StoredDashboardLayoutRevision | null> {
    const row = this.db.prepare(`SELECT id, version, status, layout_json, content_hash, created_by, created_at
      FROM dashboard_layout_revisions WHERE tenant_id = ? AND id = ?`).get(tenantId, revisionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      revisionId: String(row.id), version: Number(row.version), status: String(row.status),
      layoutJson: String(row.layout_json), contentHash: String(row.content_hash),
      createdBy: String(row.created_by), createdAt: String(row.created_at),
    };
  }

  async listHistory(tenantId: string): Promise<DashboardLayoutHistoryEntry[]> {
    return this.db.prepare(`SELECT id AS revisionId, version, created_at AS createdAt, created_by AS createdBy, status
      FROM dashboard_layout_revisions WHERE tenant_id = ? ORDER BY version DESC LIMIT 20`)
      .all(tenantId) as DashboardLayoutHistoryEntry[];
  }

  async saveDraft(input: {
    context: DashboardLayoutContext;
    expectedVersion: number;
    layout: DashboardLayout;
    createdAt: string;
    assertEnabled: (layout: DashboardLayout) => void | Promise<void>;
  }): Promise<DashboardLayoutRevision> {
    return this.inTransaction(async () => {
      const state = await this.getState(input.context.tenantId);
      this.assertVersion(state.currentVersion, input.expectedVersion, 'saving');
      await input.assertEnabled(input.layout);
      const revision = this.insertRevision(input.context, input.layout, state.currentVersion + 1, input.createdAt, 'draft');
      this.db.prepare(`UPDATE dashboard_layout_state SET current_version = ?, draft_revision_id = ?, updated_at = ? WHERE tenant_id = ?`)
        .run(revision.version, revision.revisionId, input.createdAt, input.context.tenantId);
      this.pruneHistory(input.context.tenantId, revision.version);
      await this.auditEvents.append({
        tenantId: input.context.tenantId, actorId: input.context.actorId,
        action: 'dashboard.layout.draft.save', resourceType: 'dashboard_layout', resourceId: revision.revisionId,
        details: { version: revision.version }, occurredAt: input.createdAt,
      });
      return revision;
    });
  }

  async publishDraft(input: {
    context: DashboardLayoutContext;
    expectedVersion: number;
    draftRevisionId: string;
    createdAt: string;
    validateRevision: DashboardLayoutValidator;
    assertEnabled: (layout: DashboardLayout) => void | Promise<void>;
  }): Promise<DashboardLayoutRevision> {
    return this.inTransaction(async () => {
      const state = await this.getState(input.context.tenantId);
      this.assertVersion(state.currentVersion, input.expectedVersion, 'publishing');
      if (state.draftRevisionId !== input.draftRevisionId) {
        throw new DomainError('LAYOUT_DRAFT_CHANGED', 'The saved draft changed. Reload it before publishing.', 409);
      }
      const stored = await this.getRevision(input.context.tenantId, input.draftRevisionId);
      if (!stored || stored.status !== 'draft') {
        throw new DomainError('LAYOUT_DRAFT_NOT_FOUND', 'No current dashboard draft is available.', 404);
      }
      const layout = input.validateRevision(stored);
      await input.assertEnabled(layout);
      const revision = this.insertRevision(input.context, layout, state.currentVersion + 1, input.createdAt, 'published');
      this.db.prepare(`UPDATE dashboard_layout_state SET current_version = ?, published_revision_id = ?, draft_revision_id = NULL, updated_at = ? WHERE tenant_id = ?`)
        .run(revision.version, revision.revisionId, input.createdAt, input.context.tenantId);
      this.pruneHistory(input.context.tenantId, revision.version);
      await this.auditEvents.append({
        tenantId: input.context.tenantId, actorId: input.context.actorId,
        action: 'dashboard.layout.publish', resourceType: 'dashboard_layout', resourceId: revision.revisionId,
        details: { version: revision.version, draftRevisionId: stored.revisionId }, occurredAt: input.createdAt,
      });
      return revision;
    });
  }

  async restorePublishedAsDraft(input: {
    context: DashboardLayoutContext;
    expectedVersion: number;
    revisionId: string;
    createdAt: string;
    validateRevision: DashboardLayoutValidator;
    assertEnabled: (layout: DashboardLayout) => void | Promise<void>;
  }): Promise<DashboardLayoutRevision> {
    return this.inTransaction(async () => {
      const state = await this.getState(input.context.tenantId);
      this.assertVersion(state.currentVersion, input.expectedVersion, 'restoring');
      const stored = await this.getRevision(input.context.tenantId, input.revisionId);
      if (!stored) throw new DomainError('LAYOUT_REVISION_NOT_FOUND', 'That dashboard revision is no longer available.', 404);
      if (stored.status !== 'published') {
        throw new DomainError('LAYOUT_REVISION_NOT_PUBLISHED', 'Only a published layout can be restored.', 400);
      }
      const layout = input.validateRevision(stored);
      await input.assertEnabled(layout);
      const revision = this.insertRevision(input.context, layout, state.currentVersion + 1, input.createdAt, 'draft');
      this.db.prepare(`UPDATE dashboard_layout_state SET current_version = ?, draft_revision_id = ?, updated_at = ? WHERE tenant_id = ?`)
        .run(revision.version, revision.revisionId, input.createdAt, input.context.tenantId);
      this.pruneHistory(input.context.tenantId, revision.version);
      await this.auditEvents.append({
        tenantId: input.context.tenantId, actorId: input.context.actorId,
        action: 'dashboard.layout.restore_to_draft', resourceType: 'dashboard_layout', resourceId: revision.revisionId,
        details: { version: revision.version, restoredRevisionId: input.revisionId }, occurredAt: input.createdAt,
      });
      return revision;
    });
  }

  private assertVersion(currentVersion: number, expectedVersion: number, action: string): void {
    if (currentVersion !== expectedVersion) {
      const message = action === 'saving'
        ? 'The dashboard layout changed. Reload it before saving.'
        : action === 'publishing'
          ? 'The dashboard layout changed. Reload it before publishing.'
          : 'The dashboard layout changed. Reload it before restoring a revision.';
      throw new DomainError('LAYOUT_VERSION_CONFLICT', message, 409);
    }
  }

  private insertRevision(
    context: DashboardLayoutContext,
    layout: DashboardLayout,
    version: number,
    createdAt: string,
    status: 'draft' | 'published',
  ): StoredDashboardLayoutRevisionResult {
    const revisionId = randomUUID();
    const contentHash = layoutHash(layout);
    this.db.prepare(`INSERT INTO dashboard_layout_revisions
      (id, tenant_id, version, layout_json, content_hash, created_by, created_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(revisionId, context.tenantId, version, JSON.stringify(layout), contentHash, context.actorId, createdAt, status);
    return { revisionId, version, status, layout, createdAt, createdBy: context.actorId };
  }

  private pruneHistory(tenantId: string, currentVersion: number): void {
    this.db.prepare(`DELETE FROM dashboard_layout_revisions
      WHERE tenant_id = ? AND version <= ? AND id != COALESCE((SELECT published_revision_id FROM dashboard_layout_state WHERE tenant_id = ?), '')
        AND id != COALESCE((SELECT draft_revision_id FROM dashboard_layout_state WHERE tenant_id = ?), '')`)
      .run(tenantId, currentVersion - 50, tenantId, tenantId);
  }

  private async inTransaction<T>(work: () => Promise<T>): Promise<T> {
    return sqliteTransaction(this.db, async () => {
      const result = await work();
      return result;
    });
  }
}
