import { sqliteTransaction } from './sqlite-transaction.ts';
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AuditEventRepository } from "./audit.ts";

export type WarehouseRequestRole = "admin" | "warehouse_manager" | "operator" | "viewer";
export type WarehouseRequestAccessLevel = "view" | "edit";
export type WarehouseAccessRequestStatus = "pending" | "approved" | "denied";
export type WarehouseAccessRequestDecision = "approved" | "denied";

export type WarehouseAccessRequestContext = {
  tenantId: string;
  actorId: string;
  role: WarehouseRequestRole;
};

export type WarehouseAccessRequestRecord = {
  id: string;
  requesterId: string;
  requesterName: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  requestedAccessLevel: WarehouseRequestAccessLevel;
  status: WarehouseAccessRequestStatus;
  note: string | null;
  decisionByName: string | null;
  decisionReason: string | null;
  createdAt: string;
  decidedAt: string | null;
};

export type WarehouseAccessRequestOption = {
  id: string;
  code: string;
  name: string;
  accessLevel: WarehouseRequestAccessLevel | null;
  pendingAccessLevel: WarehouseRequestAccessLevel | null;
};

export type WarehouseAccessRequestErrorCode =
  | "WAREHOUSE_NOT_FOUND"
  | "REQUESTER_NOT_FOUND"
  | "ACCESS_ALREADY_GRANTED"
  | "ACCESS_REQUEST_ALREADY_PENDING"
  | "ACCESS_REQUEST_NOT_FOUND"
  | "ACCESS_REQUEST_ALREADY_DECIDED"
  | "ACCESS_REQUEST_FORBIDDEN"
  | "ACCESS_REQUEST_SELF_DECISION"
  | "ACCESS_REQUEST_REASON_REQUIRED"
  | "ACCESS_REQUESTER_INACTIVE";

const errorInfo: Record<WarehouseAccessRequestErrorCode, { status: number; message: string }> = {
  WAREHOUSE_NOT_FOUND: { status: 404, message: "That warehouse was not found." },
  REQUESTER_NOT_FOUND: { status: 404, message: "The requesting account was not found." },
  ACCESS_ALREADY_GRANTED: { status: 409, message: "This account already has the requested warehouse access." },
  ACCESS_REQUEST_ALREADY_PENDING: { status: 409, message: "There is already a pending request for this warehouse." },
  ACCESS_REQUEST_NOT_FOUND: { status: 404, message: "The access request was not found." },
  ACCESS_REQUEST_ALREADY_DECIDED: { status: 409, message: "This access request has already been decided." },
  ACCESS_REQUEST_FORBIDDEN: { status: 404, message: "The access request was not found." },
  ACCESS_REQUEST_SELF_DECISION: { status: 403, message: "You cannot decide your own warehouse access request." },
  ACCESS_REQUEST_REASON_REQUIRED: { status: 400, message: "Give a short reason when denying an access request." },
  ACCESS_REQUESTER_INACTIVE: { status: 409, message: "An inactive account cannot receive warehouse access." },
};

export class WarehouseAccessRequestError extends Error {
  readonly status: number;
  constructor(readonly code: WarehouseAccessRequestErrorCode) {
    super(errorInfo[code].message);
    this.name = "WarehouseAccessRequestError";
    this.status = errorInfo[code].status;
  }
}

type SqliteRow = Record<string, unknown>;

const requestSelect = [
  "SELECT request.id, request.requester_id, requester.display_name AS requester_name, request.warehouse_id,",
  "warehouse.code AS warehouse_code, warehouse.name AS warehouse_name, request.requested_access_level,",
  "request.status, request.note, decision_user.display_name AS decision_by_name, request.decision_reason,",
  "request.created_at, request.decided_at FROM warehouse_access_requests request",
  "JOIN user_accounts requester ON requester.tenant_id = request.tenant_id AND requester.id = request.requester_id",
  "JOIN warehouses warehouse ON warehouse.tenant_id = request.tenant_id AND warehouse.id = request.warehouse_id",
  "LEFT JOIN user_accounts decision_user ON decision_user.tenant_id = request.tenant_id AND decision_user.id = request.decision_by",
].join(" ");

function requestFromRow(row: SqliteRow): WarehouseAccessRequestRecord {
  return {
    id: String(row.id),
    requesterId: String(row.requester_id),
    requesterName: String(row.requester_name),
    warehouseId: String(row.warehouse_id),
    warehouseCode: String(row.warehouse_code),
    warehouseName: String(row.warehouse_name),
    requestedAccessLevel: String(row.requested_access_level) as WarehouseRequestAccessLevel,
    status: String(row.status) as WarehouseAccessRequestStatus,
    note: row.note === null || row.note === undefined ? null : String(row.note),
    decisionByName: row.decision_by_name === null || row.decision_by_name === undefined ? null : String(row.decision_by_name),
    decisionReason: row.decision_reason === null || row.decision_reason === undefined ? null : String(row.decision_reason),
    createdAt: String(row.created_at),
    decidedAt: row.decided_at === null || row.decided_at === undefined ? null : String(row.decided_at),
  };
}

export interface WarehouseAccessRequestRepository {
  listVisible(context: WarehouseAccessRequestContext): Promise<WarehouseAccessRequestRecord[]>;
  listWarehouseOptions(context: WarehouseAccessRequestContext): Promise<WarehouseAccessRequestOption[]>;
  create(context: WarehouseAccessRequestContext, input: {
    warehouseId: string; accessLevel: WarehouseRequestAccessLevel; note?: string;
  }): Promise<WarehouseAccessRequestRecord>;
  decide(context: WarehouseAccessRequestContext, requestId: string,
    decision: WarehouseAccessRequestDecision, reason?: string): Promise<WarehouseAccessRequestRecord>;
}

/** SQLite adapter; a decision and its grant/revocation commit together. */
export class SqliteWarehouseAccessRequestRepository implements WarehouseAccessRequestRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  async listVisible(context: WarehouseAccessRequestContext): Promise<WarehouseAccessRequestRecord[]> {
    const visibility = context.role === "admin"
      ? "(request.requester_id = ? OR request.status = 'pending')"
      : context.role === "warehouse_manager"
        ? "(request.requester_id = ? OR (request.status = 'pending' AND EXISTS (SELECT 1 FROM user_warehouse_access grant_row WHERE grant_row.tenant_id = request.tenant_id AND grant_row.user_id = ? AND grant_row.warehouse_id = request.warehouse_id AND grant_row.access_level = 'edit')))"
        : "request.requester_id = ?";
    const values = context.role === "warehouse_manager"
      ? [context.tenantId, context.actorId, context.actorId]
      : [context.tenantId, context.actorId];
    const rows = this.db.prepare(requestSelect + " WHERE request.tenant_id = ? AND " + visibility
      + " ORDER BY CASE WHEN request.status = 'pending' THEN 0 ELSE 1 END, request.created_at DESC, request.id")
      .all(...values) as SqliteRow[];
    return rows.map(requestFromRow);
  }

  async listWarehouseOptions(context: WarehouseAccessRequestContext): Promise<WarehouseAccessRequestOption[]> {
    const rows = this.db.prepare([
      "SELECT warehouse.id, warehouse.code, warehouse.name,",
      "CASE WHEN ? = 'admin' THEN 'edit' ELSE grant_row.access_level END AS access_level,",
      "(SELECT request.requested_access_level FROM warehouse_access_requests request",
      "WHERE request.tenant_id = warehouse.tenant_id AND request.warehouse_id = warehouse.id",
      "AND request.requester_id = ? AND request.status = 'pending' LIMIT 1) AS pending_access_level",
      "FROM warehouses warehouse LEFT JOIN user_warehouse_access grant_row",
      "ON grant_row.tenant_id = warehouse.tenant_id AND grant_row.warehouse_id = warehouse.id AND grant_row.user_id = ?",
      "WHERE warehouse.tenant_id = ? ORDER BY warehouse.code",
    ].join(" ")).all(context.role, context.actorId, context.actorId, context.tenantId) as SqliteRow[];
    return rows.map((row) => ({
      id: String(row.id),
      code: String(row.code),
      name: String(row.name),
      accessLevel: row.access_level === "view" || row.access_level === "edit" ? row.access_level : null,
      pendingAccessLevel: row.pending_access_level === "view" || row.pending_access_level === "edit"
        ? row.pending_access_level
        : null,
    }));
  }

  async create(context: WarehouseAccessRequestContext, input: {
    warehouseId: string; accessLevel: WarehouseRequestAccessLevel; note?: string;
  }): Promise<WarehouseAccessRequestRecord> {
    return sqliteTransaction(this.db, async () => {
      const warehouse = this.db.prepare("SELECT id FROM warehouses WHERE tenant_id = ? AND id = ?")
        .get(context.tenantId, input.warehouseId);
      if (!warehouse) throw new WarehouseAccessRequestError("WAREHOUSE_NOT_FOUND");
      const requester = this.db.prepare("SELECT role, active FROM user_accounts WHERE tenant_id = ? AND id = ?")
        .get(context.tenantId, context.actorId) as SqliteRow | undefined;
      if (!requester || Number(requester.active) !== 1) throw new WarehouseAccessRequestError("REQUESTER_NOT_FOUND");
      const current = this.db.prepare("SELECT access_level FROM user_warehouse_access WHERE tenant_id = ? AND user_id = ? AND warehouse_id = ?")
        .get(context.tenantId, context.actorId, input.warehouseId) as SqliteRow | undefined;
      const currentLevel = String(current?.access_level ?? "");
      if (String(requester.role) === "admin" || currentLevel === "edit"
        || (currentLevel === "view" && input.accessLevel === "view")) {
        throw new WarehouseAccessRequestError("ACCESS_ALREADY_GRANTED");
      }
      const pending = this.db.prepare("SELECT id FROM warehouse_access_requests WHERE tenant_id = ? AND requester_id = ? AND warehouse_id = ? AND status = 'pending'")
        .get(context.tenantId, context.actorId, input.warehouseId);
      if (pending) throw new WarehouseAccessRequestError("ACCESS_REQUEST_ALREADY_PENDING");

      const createdAt = new Date().toISOString();
      const id = randomUUID();
      const note = input.note?.trim() || null;
      this.db.prepare("INSERT INTO warehouse_access_requests (id, tenant_id, requester_id, warehouse_id, requested_access_level, status, note, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)")
        .run(id, context.tenantId, context.actorId, input.warehouseId, input.accessLevel, note, createdAt);
      await this.auditEvents.append({
        tenantId: context.tenantId, actorId: context.actorId, action: "warehouse_access.request",
        resourceType: "warehouse_access_request", resourceId: id,
        details: { warehouseId: input.warehouseId, requestedAccessLevel: input.accessLevel, note },
        occurredAt: createdAt,
      });
      const row = this.db.prepare(requestSelect + " WHERE request.tenant_id = ? AND request.id = ?")
        .get(context.tenantId, id) as SqliteRow;
      return requestFromRow(row);
    });
  }

  async decide(context: WarehouseAccessRequestContext, requestId: string,
    decision: WarehouseAccessRequestDecision, reason?: string): Promise<WarehouseAccessRequestRecord> {
    return sqliteTransaction(this.db, async () => {
      const current = this.db.prepare("SELECT requester_id, warehouse_id, requested_access_level, status FROM warehouse_access_requests WHERE tenant_id = ? AND id = ?")
        .get(context.tenantId, requestId) as SqliteRow | undefined;
      if (!current) throw new WarehouseAccessRequestError("ACCESS_REQUEST_NOT_FOUND");
      const requesterId = String(current.requester_id);
      const warehouseId = String(current.warehouse_id);
      if (context.role !== "admin") {
        if (context.role !== "warehouse_manager") throw new WarehouseAccessRequestError("ACCESS_REQUEST_FORBIDDEN");
        const authority = this.db.prepare("SELECT 1 FROM user_warehouse_access WHERE tenant_id = ? AND user_id = ? AND warehouse_id = ? AND access_level = 'edit'")
          .get(context.tenantId, context.actorId, warehouseId);
        if (!authority) throw new WarehouseAccessRequestError("ACCESS_REQUEST_FORBIDDEN");
      }
      if (requesterId === context.actorId) throw new WarehouseAccessRequestError("ACCESS_REQUEST_SELF_DECISION");
      if (String(current.status) !== "pending") throw new WarehouseAccessRequestError("ACCESS_REQUEST_ALREADY_DECIDED");
      const decisionReason = reason?.trim() || null;
      if (decision === "denied" && !decisionReason) throw new WarehouseAccessRequestError("ACCESS_REQUEST_REASON_REQUIRED");

      const decidedAt = new Date().toISOString();
      let grantedAccessLevel: string | null = null;
      if (decision === "approved") {
        const requester = this.db.prepare("SELECT role, active FROM user_accounts WHERE tenant_id = ? AND id = ?")
          .get(context.tenantId, requesterId) as SqliteRow | undefined;
        if (!requester) throw new WarehouseAccessRequestError("REQUESTER_NOT_FOUND");
        if (Number(requester.active) !== 1) throw new WarehouseAccessRequestError("ACCESS_REQUESTER_INACTIVE");
        const requestedLevel = String(current.requested_access_level) as WarehouseRequestAccessLevel;
        const existing = this.db.prepare("SELECT access_level FROM user_warehouse_access WHERE tenant_id = ? AND user_id = ? AND warehouse_id = ?")
          .get(context.tenantId, requesterId, warehouseId) as SqliteRow | undefined;
        const previousLevel = String(existing?.access_level ?? "");
        grantedAccessLevel = String(requester.role) === "admin"
          ? "edit"
          : previousLevel === "edit" || requestedLevel === "edit" ? "edit" : "view";
        const accessChanged = String(requester.role) !== "admin" && previousLevel !== grantedAccessLevel;
        if (String(requester.role) !== "admin") {
          this.db.prepare("INSERT INTO user_warehouse_access (tenant_id, user_id, warehouse_id, access_level, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, user_id, warehouse_id) DO UPDATE SET access_level = excluded.access_level, updated_at = excluded.updated_at")
            .run(context.tenantId, requesterId, warehouseId, grantedAccessLevel, decidedAt, decidedAt);
          if (accessChanged) {
            this.db.prepare("UPDATE auth_sessions SET revoked_at = ? WHERE tenant_id = ? AND user_id = ? AND revoked_at IS NULL")
              .run(decidedAt, context.tenantId, requesterId);
          }
        }
      }

      this.db.prepare("UPDATE warehouse_access_requests SET status = ?, decision_by = ?, decision_reason = ?, decided_at = ? WHERE tenant_id = ? AND id = ? AND status = 'pending'")
        .run(decision, context.actorId, decisionReason, decidedAt, context.tenantId, requestId);
      await this.auditEvents.append({
        tenantId: context.tenantId,
        actorId: context.actorId,
        action: decision === "approved" ? "warehouse_access.approve" : "warehouse_access.deny",
        resourceType: "warehouse_access_request",
        resourceId: requestId,
        details: {
          requesterId,
          warehouseId,
          requestedAccessLevel: String(current.requested_access_level),
          grantedAccessLevel,
          decisionReason,
        },
        occurredAt: decidedAt,
      });
      const row = this.db.prepare(requestSelect + " WHERE request.tenant_id = ? AND request.id = ?")
        .get(context.tenantId, requestId) as SqliteRow;
      return requestFromRow(row);
    });
  }
}
