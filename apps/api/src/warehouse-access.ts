import type { DatabaseSync } from 'node:sqlite';
import { DomainError } from '@squirrel/domain';
import type { UserRole } from './auth.ts';

export type WarehouseAccessMode = 'view' | 'edit';
type Row = Record<string, unknown>;
export type WarehouseActor = { id: string; tenantId: string; role: UserRole };

/** Async policy port so route authorization can move behind the active database adapter. */
export interface WarehouseDirectoryAccess {
  warehouseAccessLevels(actor: WarehouseActor): Promise<Map<string, WarehouseAccessMode>>;
  accessibleWarehouseIds(actor: WarehouseActor, mode?: WarehouseAccessMode): Promise<Set<string>>;
  visibleWarehouseIdByCode(actor: WarehouseActor, warehouseCode: string): Promise<string>;
  firstEditableWarehouseId(actor: WarehouseActor): Promise<string | undefined>;
  requireWarehouseAccess(actor: WarehouseActor, warehouseId: string, mode: WarehouseAccessMode): Promise<void>;
  requireAllWarehouseAccess(actor: WarehouseActor, mode: WarehouseAccessMode): Promise<void>;
  warehouseForLocation(actor: WarehouseActor, locationId: string, mode: WarehouseAccessMode): Promise<string>;
}

export interface WarehouseAccessRepository extends WarehouseDirectoryAccess {
  warehouseForOrder(actor: WarehouseActor, orderId: string, mode: WarehouseAccessMode): Promise<string>;
  warehouseForPurchaseOrder(actor: WarehouseActor, purchaseOrderId: string, mode: WarehouseAccessMode): Promise<string>;
  warehouseForInspection(actor: WarehouseActor, inspectionId: string, mode: WarehouseAccessMode): Promise<string>;
  warehouseForPutawayTask(actor: WarehouseActor, taskId: string, mode: WarehouseAccessMode): Promise<string>;
  warehouseForCycleCount(actor: WarehouseActor, countId: string, mode: WarehouseAccessMode): Promise<string>;
}

/** SQLite adapter for the API's local demo composition. */
export class SqliteWarehouseAccessRepository implements WarehouseAccessRepository {
  constructor(private readonly db: DatabaseSync) {}

  async warehouseAccessLevels(actor: WarehouseActor): Promise<Map<string, WarehouseAccessMode>> {
    return warehouseAccessLevels(this.db, actor);
  }

  async accessibleWarehouseIds(actor: WarehouseActor, mode: WarehouseAccessMode = 'view'): Promise<Set<string>> {
    return accessibleWarehouseIds(this.db, actor, mode);
  }

  async visibleWarehouseIdByCode(actor: WarehouseActor, warehouseCode: string): Promise<string> {
    const allowed = accessibleWarehouseIds(this.db, actor, 'view');
    if (allowed.size === 0) {
      throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have view access to this warehouse.', 403);
    }
    const row = this.db.prepare(`SELECT id FROM warehouses WHERE tenant_id = ? AND upper(code) = ?
      AND id IN (${[...allowed].map(() => '?').join(',')})`)
      .get(actor.tenantId, warehouseCode.trim().toUpperCase(), ...allowed) as Row | undefined;
    if (!row) throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have view access to this warehouse.', 403);
    return String(row.id);
  }

  async firstEditableWarehouseId(actor: WarehouseActor): Promise<string | undefined> {
    const editable = accessibleWarehouseIds(this.db, actor, 'edit');
    return (this.db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? ORDER BY code').all(actor.tenantId) as Row[])
      .map((row) => String(row.id)).find((warehouseId) => editable.has(warehouseId));
  }

  async requireWarehouseAccess(actor: WarehouseActor, warehouseId: string, mode: WarehouseAccessMode): Promise<void> {
    requireWarehouseAccess(this.db, actor, warehouseId, mode);
  }

  async requireAllWarehouseAccess(actor: WarehouseActor, mode: WarehouseAccessMode): Promise<void> {
    requireAllWarehouseAccess(this.db, actor, mode);
  }

  async warehouseForLocation(actor: WarehouseActor, locationId: string, mode: WarehouseAccessMode): Promise<string> {
    return warehouseForLocation(this.db, actor, locationId, mode);
  }

  async warehouseForOrder(actor: WarehouseActor, orderId: string, mode: WarehouseAccessMode): Promise<string> {
    return warehouseForOrder(this.db, actor, orderId, mode);
  }

  async warehouseForPurchaseOrder(actor: WarehouseActor, purchaseOrderId: string, mode: WarehouseAccessMode): Promise<string> {
    return warehouseForPurchaseOrder(this.db, actor, purchaseOrderId, mode);
  }

  async warehouseForInspection(actor: WarehouseActor, inspectionId: string, mode: WarehouseAccessMode): Promise<string> {
    return warehouseForInspection(this.db, actor, inspectionId, mode);
  }

  async warehouseForPutawayTask(actor: WarehouseActor, taskId: string, mode: WarehouseAccessMode): Promise<string> {
    return warehouseForPutawayTask(this.db, actor, taskId, mode);
  }

  async warehouseForCycleCount(actor: WarehouseActor, countId: string, mode: WarehouseAccessMode): Promise<string> {
    return warehouseForRecord(this.db, actor, `SELECT locations.warehouse_id
      FROM cycle_count_adjustments adjustment
      JOIN locations ON locations.tenant_id = adjustment.tenant_id AND locations.id = adjustment.location_id
      WHERE adjustment.tenant_id = ? AND adjustment.id = ?`, countId,
    'CYCLE_COUNT_NOT_FOUND', 'Cycle count was not found.', mode);
  }
}

export function warehouseAccessLevels(db: DatabaseSync, actor: WarehouseActor): Map<string, WarehouseAccessMode> {
  if (actor.role === 'admin') {
    return new Map((db.prepare('SELECT id FROM warehouses WHERE tenant_id = ?').all(actor.tenantId) as Row[])
      .map((row) => [String(row.id), 'edit']));
  }
  const rows = db.prepare(`SELECT warehouse_id, access_level FROM user_warehouse_access
    WHERE tenant_id = ? AND user_id = ?`).all(actor.tenantId, actor.id) as Row[];
  return new Map(rows.map((row) => [String(row.warehouse_id), String(row.access_level) as WarehouseAccessMode]));
}

export function accessibleWarehouseIds(
  db: DatabaseSync,
  actor: WarehouseActor,
  mode: WarehouseAccessMode = 'view',
): Set<string> {
  const levels = warehouseAccessLevels(db, actor);
  return new Set([...levels].filter(([, level]) => mode === 'view' || level === 'edit').map(([warehouseId]) => warehouseId));
}

export function requireWarehouseAccess(
  db: DatabaseSync,
  actor: WarehouseActor,
  warehouseId: string,
  mode: WarehouseAccessMode,
): void {
  const warehouse = db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? AND id = ?')
    .get(actor.tenantId, warehouseId);
  if (!warehouse) throw new DomainError('WAREHOUSE_NOT_FOUND', 'Warehouse was not found.', 404);
  if (!accessibleWarehouseIds(db, actor, mode).has(warehouseId)) {
    throw new DomainError('WAREHOUSE_ACCESS_DENIED', mode === 'edit'
      ? 'You do not have edit access to this warehouse.'
      : 'You do not have view access to this warehouse.', 403);
  }
}

/** Shared tenant catalogs affect every warehouse, so scoped editors cannot change them from one site alone. */
export function requireAllWarehouseAccess(db: DatabaseSync, actor: WarehouseActor, mode: WarehouseAccessMode): void {
  if (actor.role === 'admin') return;
  const allIds = (db.prepare('SELECT id FROM warehouses WHERE tenant_id = ?').all(actor.tenantId) as Row[])
    .map((row) => String(row.id));
  const allowed = accessibleWarehouseIds(db, actor, mode);
  if (allIds.length === 0 || !allIds.every((warehouseId) => allowed.has(warehouseId))) {
    throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'This shared catalog affects every warehouse; edit access to each warehouse is required.', 403);
  }
}

export function warehouseForLocation(db: DatabaseSync, actor: WarehouseActor, locationId: string, mode: WarehouseAccessMode): string {
  const location = db.prepare('SELECT warehouse_id FROM locations WHERE tenant_id = ? AND id = ?')
    .get(actor.tenantId, locationId) as Row | undefined;
  if (!location) throw new DomainError('LOCATION_NOT_FOUND', 'Location was not found.', 404);
  const warehouseId = String(location.warehouse_id);
  requireWarehouseAccess(db, actor, warehouseId, mode);
  return warehouseId;
}

function warehouseForRecord(
  db: DatabaseSync,
  actor: WarehouseActor,
  sql: string,
  id: string,
  notFoundCode: string,
  notFoundMessage: string,
  mode: WarehouseAccessMode,
): string {
  const row = db.prepare(sql).get(actor.tenantId, id) as Row | undefined;
  if (!row) throw new DomainError(notFoundCode, notFoundMessage, 404);
  const warehouseId = String(row.warehouse_id);
  requireWarehouseAccess(db, actor, warehouseId, mode);
  return warehouseId;
}

export function warehouseForOrder(db: DatabaseSync, actor: WarehouseActor, orderId: string, mode: WarehouseAccessMode): string {
  return warehouseForRecord(db, actor,
    'SELECT warehouse_id FROM orders WHERE tenant_id = ? AND id = ?', orderId,
    'ORDER_NOT_FOUND', 'Order was not found.', mode);
}

export function warehouseForPurchaseOrder(db: DatabaseSync, actor: WarehouseActor, purchaseOrderId: string, mode: WarehouseAccessMode): string {
  return warehouseForRecord(db, actor,
    'SELECT warehouse_id FROM purchase_orders WHERE tenant_id = ? AND id = ?', purchaseOrderId,
    'PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', mode);
}

export function warehouseForInspection(db: DatabaseSync, actor: WarehouseActor, inspectionId: string, mode: WarehouseAccessMode): string {
  const row = db.prepare(`SELECT locations.warehouse_id FROM quality_inspections
      JOIN locations ON locations.tenant_id = quality_inspections.tenant_id AND locations.id = quality_inspections.receipt_location_id
      WHERE quality_inspections.tenant_id = ? AND quality_inspections.id = ?`)
    .get(actor.tenantId, inspectionId) as Row | undefined;
  if (!row) throw new DomainError('QUALITY_INSPECTION_NOT_FOUND', 'Quality inspection was not found.', 404);
  const warehouseId = String(row.warehouse_id);
  requireWarehouseAccess(db, actor, warehouseId, mode);
  return warehouseId;
}

export function warehouseForPutawayTask(db: DatabaseSync, actor: WarehouseActor, taskId: string, mode: WarehouseAccessMode): string {
  const row = db.prepare(`SELECT locations.warehouse_id FROM putaway_tasks
      JOIN locations ON locations.tenant_id = putaway_tasks.tenant_id AND locations.id = putaway_tasks.source_location_id
      WHERE putaway_tasks.tenant_id = ? AND putaway_tasks.id = ?`)
    .get(actor.tenantId, taskId) as Row | undefined;
  if (!row) throw new DomainError('PUTAWAY_TASK_NOT_FOUND', 'Putaway task was not found.', 404);
  const warehouseId = String(row.warehouse_id);
  requireWarehouseAccess(db, actor, warehouseId, mode);
  return warehouseId;
}
