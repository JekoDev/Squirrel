import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { appendAuditEvent, PostgresAuditEventWriter, sqliteTransaction, withPostgresTenantTransaction, type PostgresConnectionPool, type PostgresQueryClient } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';

type BalanceRow = Record<string, unknown>;
type Balance = { onHandMilli: bigint; reservedMilli: bigint };
type ProjectionScope = 'aggregate' | 'lot';

export type InventoryProjectionRepairContext = {
  tenantId: string;
  actorId: string;
  apply: boolean;
};

export type InventoryProjectionRepairReport = {
  safe: boolean;
  applied: boolean;
  verified: boolean;
  blockers: string[];
  mismatchesBefore: { aggregate: number; lot: number };
  updates: { aggregate: number; lot: number };
  mismatchesAfter: { aggregate: number; lot: number };
};

function rows(db: DatabaseSync, sql: string, ...parameters: Array<string | number>): BalanceRow[] {
  const statement: StatementSync = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement.all(...parameters) as BalanceRow[];
}

function asBigInt(value: unknown): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  throw new Error('INVENTORY_PROJECTION_INTEGER_INVALID');
}

function key(parts: string[]): string {
  return JSON.stringify(parts);
}

function keyedBalanceRows(
  input: BalanceRow[],
  dimensions: string[],
  onHandColumn: string,
  reservedColumn: string,
): Map<string, { dimensions: string[]; balance: Balance }> {
  return new Map(input.map((row) => {
    const values = dimensions.map((column) => String(row[column]));
    return [key(values), {
      dimensions: values,
      balance: {
        onHandMilli: asBigInt(row[onHandColumn]),
        reservedMilli: asBigInt(row[reservedColumn]),
      },
    }];
  }));
}

function metricMapFromTotals(
  input: BalanceRow[],
  dimensions: string[],
  column: string,
  metric: 'onHandMilli' | 'reservedMilli',
): Map<string, { dimensions: string[]; balance: Balance }> {
  return new Map(input.map((row) => {
    const values = dimensions.map((dimension) => String(row[dimension]));
    const balance: Balance = { onHandMilli: 0n, reservedMilli: 0n };
    balance[metric] = asBigInt(row[column]);
    return [key(values), { dimensions: values, balance }];
  }));
}

function mergeBalances(
  onHand: Map<string, { dimensions: string[]; balance: Balance }>,
  reserved: Map<string, { dimensions: string[]; balance: Balance }>,
): Map<string, { dimensions: string[]; balance: Balance }> {
  const merged = new Map<string, { dimensions: string[]; balance: Balance }>();
  for (const [balanceKey, value] of onHand) {
    merged.set(balanceKey, { dimensions: value.dimensions, balance: { ...value.balance } });
  }
  for (const [balanceKey, value] of reserved) {
    const current = merged.get(balanceKey) ?? {
      dimensions: value.dimensions,
      balance: { onHandMilli: 0n, reservedMilli: 0n },
    };
    current.balance.reservedMilli = value.balance.reservedMilli;
    merged.set(balanceKey, current);
  }
  return merged;
}

function sameBalance(left: Balance | undefined, right: Balance): boolean {
  return (left?.onHandMilli ?? 0n) === right.onHandMilli
    && (left?.reservedMilli ?? 0n) === right.reservedMilli;
}

function compareExpected(
  expected: Map<string, { dimensions: string[]; balance: Balance }>,
  actual: Map<string, { dimensions: string[]; balance: Balance }>,
): { mismatchCount: number; differences: Map<string, { dimensions: string[]; balance: Balance }> } {
  const differences = new Map<string, { dimensions: string[]; balance: Balance }>();
  for (const [balanceKey, value] of expected) {
    if (!sameBalance(actual.get(balanceKey)?.balance, value.balance)) differences.set(balanceKey, value);
  }
  for (const [balanceKey, value] of actual) {
    if (!expected.has(balanceKey) && !sameBalance(undefined, value.balance)) {
      differences.set(balanceKey, { dimensions: value.dimensions, balance: { onHandMilli: 0n, reservedMilli: 0n } });
    }
  }
  return { mismatchCount: differences.size, differences };
}

function inventoryChecks(postgres: boolean): Array<[string,string]> {
  return [
    ['MOVEMENT_ENDPOINT_SHAPE_INVALID', `SELECT 1 FROM inventory_movements movement
      WHERE movement.tenant_id = ? AND (
        (movement.kind IN ('opening_balance', 'receipt')
          AND (movement.source_location_id IS NOT NULL OR movement.destination_location_id IS NULL))
        OR (movement.kind = 'transfer'
          AND (movement.source_location_id IS NULL OR movement.destination_location_id IS NULL
            OR movement.source_location_id = movement.destination_location_id))
        OR (movement.kind = 'shipment'
          AND (movement.source_location_id IS NULL OR movement.destination_location_id IS NOT NULL))
        OR (movement.kind = 'count_adjustment'
          AND ((movement.source_location_id IS NULL AND movement.destination_location_id IS NULL)
            OR (movement.source_location_id IS NOT NULL AND movement.destination_location_id IS NOT NULL)))
      ) LIMIT 1`],
    ['MOVEMENT_LOCATION_NOT_LEAF', `SELECT 1 FROM inventory_movements movement
      WHERE movement.tenant_id = ? AND (
        (movement.source_location_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM locations child
          WHERE child.tenant_id = movement.tenant_id AND child.parent_id = movement.source_location_id
        ))
        OR (movement.destination_location_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM locations child
          WHERE child.tenant_id = movement.tenant_id AND child.parent_id = movement.destination_location_id
        ))
      ) LIMIT 1`],
    ['MOVEMENT_IDENTITY_INVALID', `SELECT 1 FROM inventory_movements movement
      LEFT JOIN lots lot ON lot.id = movement.lot_id
      WHERE movement.tenant_id = ? AND (
        movement.lot_id IS NULL OR lot.id IS NULL
        OR lot.tenant_id <> movement.tenant_id OR lot.product_id <> movement.product_id
      ) LIMIT 1`],
    ['LOT_PROJECTION_IDENTITY_INVALID', `SELECT 1 FROM lot_balances balance
      LEFT JOIN lots lot ON lot.id = balance.lot_id
      WHERE balance.tenant_id = ? AND (
        lot.id IS NULL OR lot.tenant_id <> balance.tenant_id OR lot.product_id <> balance.product_id
      ) LIMIT 1`],
    ['RESERVATION_IDENTITY_INVALID', `SELECT 1 FROM reservations reservation
      LEFT JOIN order_lines line ON line.tenant_id = reservation.tenant_id AND line.id = reservation.order_line_id
      LEFT JOIN lots lot ON lot.id = reservation.lot_id
      WHERE reservation.tenant_id = ? AND (
        line.id IS NULL OR line.product_id <> reservation.product_id
        OR reservation.lot_id IS NULL OR lot.id IS NULL
        OR lot.tenant_id <> reservation.tenant_id OR lot.product_id <> reservation.product_id
      ) LIMIT 1`],
    ['PICK_IDENTITY_INVALID', postgres ? `SELECT 1 FROM pick_confirmations pick
      LEFT JOIN reservations reservation ON reservation.tenant_id = pick.tenant_id AND reservation.id = pick.reservation_id
      LEFT JOIN inventory_movements m ON m.tenant_id=pick.tenant_id AND m.id=pick.movement_id
      WHERE pick.tenant_id = ? AND (
        reservation.id IS NULL OR reservation.order_line_id <> pick.order_line_id
        OR reservation.product_id <> pick.product_id OR reservation.location_id <> pick.location_id
        OR m.id IS NULL OR m.kind <> 'transfer' OR m.lot_id <> reservation.lot_id
        OR m.destination_location_id <> pick.location_id OR m.product_id <> pick.product_id OR m.quantity_milli <> pick.quantity_milli
      ) LIMIT 1` : `SELECT 1 FROM pick_confirmations pick
      LEFT JOIN reservations reservation ON reservation.tenant_id = pick.tenant_id AND reservation.id = pick.reservation_id
      WHERE pick.tenant_id = ? AND (
        reservation.id IS NULL OR reservation.order_line_id <> pick.order_line_id
        OR reservation.product_id <> pick.product_id OR reservation.location_id <> pick.location_id
        OR reservation.lot_id IS NULL OR pick.lot_id IS NULL OR reservation.lot_id <> pick.lot_id
      ) LIMIT 1`],
    ['PICK_QUANTITY_EXCEEDS_RESERVATION', `SELECT 1 FROM reservations reservation
      JOIN (SELECT tenant_id, reservation_id, SUM(quantity_milli) AS picked_milli
        FROM pick_confirmations GROUP BY tenant_id, reservation_id) pick
        ON pick.tenant_id = reservation.tenant_id AND pick.reservation_id = reservation.id
      WHERE reservation.tenant_id = ? AND pick.picked_milli > reservation.quantity_milli LIMIT 1`],
  ];
}

const snapshotSql = {
  movementTotals: `WITH deltas AS (
      SELECT tenant_id, product_id, source_location_id AS location_id, -quantity_milli AS delta
        FROM inventory_movements WHERE tenant_id = ? AND source_location_id IS NOT NULL
      UNION ALL
      SELECT tenant_id, product_id, destination_location_id AS location_id, quantity_milli AS delta
        FROM inventory_movements WHERE tenant_id = ? AND destination_location_id IS NOT NULL
    )
    SELECT product_id, location_id, SUM(delta) AS on_hand_milli FROM deltas
    GROUP BY product_id, location_id`,
  lotMovementTotals: `WITH deltas AS (
      SELECT tenant_id, product_id, lot_id, source_location_id AS location_id, -quantity_milli AS delta
        FROM inventory_movements WHERE tenant_id = ? AND source_location_id IS NOT NULL
      UNION ALL
      SELECT tenant_id, product_id, lot_id, destination_location_id AS location_id, quantity_milli AS delta
        FROM inventory_movements WHERE tenant_id = ? AND destination_location_id IS NOT NULL
    )
    SELECT product_id, lot_id, location_id, SUM(delta) AS on_hand_milli FROM deltas
    GROUP BY product_id, lot_id, location_id`,
  reservationTotals: `SELECT reservation.product_id, reservation.location_id,
      SUM(reservation.quantity_milli - COALESCE(picks.shipped_milli, 0)) AS reserved_milli
    FROM reservations reservation
    LEFT JOIN (SELECT tenant_id, reservation_id, SUM(shipped_milli) AS shipped_milli
      FROM pick_confirmations GROUP BY tenant_id, reservation_id) picks
      ON picks.tenant_id = reservation.tenant_id AND picks.reservation_id = reservation.id
    WHERE reservation.tenant_id = ? AND reservation.status = 'active'
    GROUP BY reservation.product_id, reservation.location_id`,
  lotReservationTotals: `SELECT reservation.product_id, reservation.lot_id, reservation.location_id,
      SUM(reservation.quantity_milli - COALESCE(picks.shipped_milli, 0)) AS reserved_milli
    FROM reservations reservation
    LEFT JOIN (SELECT tenant_id, reservation_id, SUM(shipped_milli) AS shipped_milli
      FROM pick_confirmations GROUP BY tenant_id, reservation_id) picks
      ON picks.tenant_id = reservation.tenant_id AND picks.reservation_id = reservation.id
    WHERE reservation.tenant_id = ? AND reservation.status = 'active'
    GROUP BY reservation.product_id, reservation.lot_id, reservation.location_id`,
  currentAggregate: `SELECT product_id, location_id, on_hand_milli, reserved_milli
    FROM stock_balances WHERE tenant_id = ?`,
  currentLot: `SELECT product_id, lot_id, location_id, on_hand_milli, reserved_milli
    FROM lot_balances WHERE tenant_id = ?`,
};

type SnapshotData = Record<keyof typeof snapshotSql, BalanceRow[]>;

function readSnapshot(db: DatabaseSync, tenantId: string) {
  const blockers: string[] = [];
  for (const [code, sql] of inventoryChecks(false)) {
    if (db.prepare(sql).get(tenantId)) blockers.push(code);
  }
  const data = {} as SnapshotData;
  for (const name of Object.keys(snapshotSql) as (keyof SnapshotData)[]) {
    const sql = snapshotSql[name];
    data[name] = rows(db, sql, ...Array(sql.split('?').length - 1).fill(tenantId));
  }
  return compareSnapshot(blockers, data);
}

function compareSnapshot(blockers: string[], data: SnapshotData) {
  const { movementTotals, lotMovementTotals, reservationTotals, lotReservationTotals } = data;
  const aggregateOnHand = metricMapFromTotals(movementTotals, ['product_id', 'location_id'], 'on_hand_milli', 'onHandMilli');
  const lotOnHand = metricMapFromTotals(lotMovementTotals, ['product_id', 'lot_id', 'location_id'], 'on_hand_milli', 'onHandMilli');
  const aggregateReserved = metricMapFromTotals(reservationTotals, ['product_id', 'location_id'], 'reserved_milli', 'reservedMilli');
  const lotReserved = metricMapFromTotals(lotReservationTotals, ['product_id', 'lot_id', 'location_id'], 'reserved_milli', 'reservedMilli');
  const expectedAggregate = mergeBalances(aggregateOnHand, aggregateReserved);
  const expectedLot = mergeBalances(lotOnHand, lotReserved);

  const sumLotBalances = new Map<string, Balance>();
  for (const value of expectedLot.values()) {
    const aggregateKey = key([value.dimensions[0]!, value.dimensions[2]!]);
    const total = sumLotBalances.get(aggregateKey) ?? { onHandMilli: 0n, reservedMilli: 0n };
    total.onHandMilli += value.balance.onHandMilli;
    total.reservedMilli += value.balance.reservedMilli;
    sumLotBalances.set(aggregateKey, total);
  }
  const aggregateKeys = new Set([...expectedAggregate.keys(), ...sumLotBalances.keys()]);
  for (const aggregateKey of aggregateKeys) {
    const expected = expectedAggregate.get(aggregateKey)?.balance ?? { onHandMilli: 0n, reservedMilli: 0n };
    const lots = sumLotBalances.get(aggregateKey) ?? { onHandMilli: 0n, reservedMilli: 0n };
    if (expected.onHandMilli !== lots.onHandMilli || expected.reservedMilli !== lots.reservedMilli) {
      blockers.push('AGGREGATE_LOT_LEDGER_MISMATCH');
      break;
    }
  }

  for (const expected of [...expectedAggregate.values(), ...expectedLot.values()]) {
    if (expected.balance.onHandMilli > 9223372036854775807n) blockers.push('LEDGER_BALANCE_OVERFLOW');
    if (expected.balance.onHandMilli < 0n) blockers.push('NEGATIVE_LEDGER_BALANCE');
    if (expected.balance.reservedMilli < 0n) blockers.push('NEGATIVE_ACTIVE_RESERVATION');
    if (expected.balance.reservedMilli > expected.balance.onHandMilli) blockers.push('RESERVATIONS_EXCEED_LEDGER_BALANCE');
  }

  const currentAggregate = keyedBalanceRows(data.currentAggregate, ['product_id', 'location_id'], 'on_hand_milli', 'reserved_milli');
  const currentLot = keyedBalanceRows(data.currentLot, ['product_id', 'lot_id', 'location_id'], 'on_hand_milli', 'reserved_milli');
  const aggregateComparison = compareExpected(expectedAggregate, currentAggregate);
  const lotComparison = compareExpected(expectedLot, currentLot);

  return {
    blockers: [...new Set(blockers)],
    expectedAggregate,
    expectedLot,
    aggregateComparison,
    lotComparison,
  };
}

function writeDifferences(
  db: DatabaseSync,
  tenantId: string,
  targetTable: ProjectionScope,
  dimensions: string[],
  differences: Map<string, { dimensions: string[]; balance: Balance }>,
  now: string,
): number {
  const table = targetTable === 'aggregate' ? 'stock_balances' : 'lot_balances';
  const insertDimensions = targetTable === 'aggregate' ? 'product_id, location_id' : 'product_id, lot_id, location_id';
  const dimensionCount = dimensions.length;
  const placeholders = Array(dimensionCount + 5).fill('?').join(', ');
  const statement = db.prepare(`INSERT INTO ${table}
    (tenant_id, ${insertDimensions}, on_hand_milli, reserved_milli, version, updated_at)
    VALUES (${placeholders})
    ON CONFLICT DO UPDATE SET
      on_hand_milli = excluded.on_hand_milli,
      reserved_milli = excluded.reserved_milli,
      version = ${table}.version + 1,
      updated_at = excluded.updated_at
    WHERE ${table}.on_hand_milli <> excluded.on_hand_milli
      OR ${table}.reserved_milli <> excluded.reserved_milli`);
  for (const entry of differences.values()) {
    statement.run(tenantId, ...entry.dimensions, entry.balance.onHandMilli, entry.balance.reservedMilli, 1, now);
  }
  return differences.size;
}

function report(snapshot: ReturnType<typeof readSnapshot>, applied = false, verified = false): InventoryProjectionRepairReport {
  return {
    safe: snapshot.blockers.length === 0,
    applied,
    verified,
    blockers: snapshot.blockers,
    mismatchesBefore: {
      aggregate: snapshot.aggregateComparison.mismatchCount,
      lot: snapshot.lotComparison.mismatchCount,
    },
    updates: { aggregate: 0, lot: 0 },
    mismatchesAfter: {
      aggregate: snapshot.aggregateComparison.mismatchCount,
      lot: snapshot.lotComparison.mismatchCount,
    },
  };
}

function repairEvent(context: InventoryProjectionRepairContext, result: InventoryProjectionRepairReport, changedAt: string) {
  return {
    tenantId: context.tenantId,
    actorId: context.actorId,
    action: 'inventory.projections.rebuild',
    resourceType: 'inventory_projection',
    resourceId: context.tenantId,
    details: {
      aggregateRows: result.updates.aggregate,
      lotRows: result.updates.lot,
      mismatchRows: result.mismatchesBefore.aggregate + result.mismatchesBefore.lot,
    },
    occurredAt: changedAt,
  };
}

function verifiedReport(result: InventoryProjectionRepairReport, after: ReturnType<typeof readSnapshot>) {
  if (after.blockers.length > 0 || after.aggregateComparison.mismatchCount > 0 || after.lotComparison.mismatchCount > 0) {
    throw new Error('INVENTORY_PROJECTION_REPAIR_VERIFICATION_FAILED');
  }
  result.applied = result.updates.aggregate + result.updates.lot > 0;
  result.verified = true;
  result.mismatchesAfter = { aggregate: 0, lot: 0 };
  return result;
}

function repairWithinTransaction(db: DatabaseSync, context: InventoryProjectionRepairContext) {
  const before = readSnapshot(db, context.tenantId);
  const result = report(before);
  if (!context.apply || !result.safe) return result;

  const changedAt = new Date().toISOString();
  result.updates.aggregate = writeDifferences(db, context.tenantId, 'aggregate', ['product_id', 'location_id'],
    before.aggregateComparison.differences, changedAt);
  result.updates.lot = writeDifferences(db, context.tenantId, 'lot', ['product_id', 'lot_id', 'location_id'],
    before.lotComparison.differences, changedAt);

  if (result.updates.aggregate + result.updates.lot > 0) {
    appendAuditEvent(db, repairEvent(context,result,changedAt));
  }
  return verifiedReport(result,readSnapshot(db,context.tenantId));
}

/** Rebuild only aggregate and lot balance projections from the tenant's movement and reservation history. */
export function repairInventoryProjections(
  db: DatabaseSync,
  context: InventoryProjectionRepairContext,
): InventoryProjectionRepairReport {
  db.exec(context.apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
  try {
    const result = repairWithinTransaction(db,context);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export interface InventoryRepairRepository {
  rebuild(context: InventoryProjectionRepairContext): Promise<InventoryProjectionRepairReport>;
}

export class SqliteInventoryRepairRepository implements InventoryRepairRepository {
  constructor(private readonly db: DatabaseSync) {}

  rebuild(context: InventoryProjectionRepairContext) {
    return sqliteTransaction(this.db, () => {
      const admin = this.db.prepare(`SELECT id FROM user_accounts WHERE tenant_id=? AND id=? AND active=1 AND role='admin'`)
        .get(context.tenantId,context.actorId);
      if (!admin) throw new DomainError('FORBIDDEN','Inventory repair requires an active administrator.',403);
      return repairWithinTransaction(this.db,context);
    }, context.apply ? undefined : 'read-snapshot');
  }
}

export async function postgresSnapshot(client: PostgresQueryClient, tenant: string) {
  // All placeholders in the read-only snapshot statements refer to the same tenant.
  const read = async (sql: string) => (await client.query(sql.replaceAll('?', '$1'), [tenant]) as {rows: BalanceRow[]}).rows;
  const blockers: string[] = [];
  for (const [code,sql] of inventoryChecks(true)) {
    if ((await read(sql)).length) blockers.push(code);
  }
  const data = {} as SnapshotData;
  for (const name of Object.keys(snapshotSql) as (keyof SnapshotData)[]) data[name] = await read(snapshotSql[name]);
  return compareSnapshot(blockers, data);
}

async function postgresWrite(client: PostgresQueryClient, tenant: string, scope: ProjectionScope,
  differences: ReturnType<typeof compareExpected>['differences'], now: string) {
  const aggregate = scope === 'aggregate';
  const table = aggregate ? 'stock_balances' : 'lot_balances';
  const columns = aggregate ? 'product_id, location_id' : 'product_id, lot_id, location_id';
  const target = aggregate ? 'tenant_id, product_id, location_id' : 'tenant_id, lot_id, location_id';
  const slots = aggregate ? '$1,$2,$3,$4,$5,$6' : '$1,$2,$3,$4,$5,$6,$7';
  for (const { dimensions,balance } of differences.values()) {
    await client.query(`INSERT INTO public.${table} AS b
      (tenant_id, ${columns}, on_hand_milli, reserved_milli, updated_at) VALUES (${slots})
      ON CONFLICT (${target}) DO UPDATE SET on_hand_milli=excluded.on_hand_milli,
        reserved_milli=excluded.reserved_milli, version=b.version+1, updated_at=excluded.updated_at`,
    [tenant,...dimensions,balance.onHandMilli.toString(),balance.reservedMilli.toString(),now]);
  }
  return differences.size;
}

export class PostgresInventoryRepairRepository implements InventoryRepairRepository {
  constructor(private readonly pool: PostgresConnectionPool) {}

  async rebuild(context: InventoryProjectionRepairContext) {
    const {tenantId,actorId,apply} = context;
    try {
      return await withPostgresTenantTransaction(this.pool,tenantId,async client => {
        await client.query('SET LOCAL search_path = pg_catalog, public, pg_temp');
        const admin = await client.query(`SELECT id FROM public.user_accounts
          WHERE tenant_id=$1 AND id=$2 AND active AND role='admin'` + (apply ? ' FOR SHARE' : ''),
        [tenantId,actorId]) as {rows: unknown[]};
        if (!admin.rows.length) throw new DomainError('FORBIDDEN','Inventory repair requires an active administrator.',403);
        const before = await postgresSnapshot(client,tenantId);
        const result = report(before);
        if (!apply || !result.safe) return result;
        const now = new Date().toISOString();
        result.updates.aggregate = await postgresWrite(client,tenantId,'aggregate',before.aggregateComparison.differences,now);
        result.updates.lot = await postgresWrite(client,tenantId,'lot',before.lotComparison.differences,now);
        if (result.updates.aggregate + result.updates.lot > 0) {
          await new PostgresAuditEventWriter(client,tenantId).append(repairEvent(context,result,now));
        }
        return verifiedReport(result,await postgresSnapshot(client,tenantId));
      },apply ? 'write-snapshot' : 'read-snapshot');
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && ['40001','40P01'].includes(String(error.code))) {
        throw new DomainError('INVENTORY_REPAIR_CONFLICT','Stock changed during repair. Review a new preview before applying.',409);
      }
      throw error;
    }
  }
}
