import { withPostgresTenantTransaction, type PostgresConnectionPool } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import type { WarehouseActor, WarehouseAccessMode, WarehouseDirectoryAccess } from './warehouse-access.ts';

type Site = { id: string; code: string; level: WarehouseAccessMode | null };

function denied(mode: WarehouseAccessMode): never {
  throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have ' + mode + ' access to this warehouse.', 403);
}

function permits(site: Site, mode: WarehouseAccessMode): boolean {
  return site.level === 'edit' || (mode === 'view' && site.level === 'view');
}

/** Resolve the active account and its current grants together under tenant RLS. */
export class PostgresWarehouseDirectory implements WarehouseDirectoryAccess {
  constructor(private readonly pool: PostgresConnectionPool) {}

  private sites(actor: WarehouseActor, filter: { location?: string; warehouse?: string; order?: string; inspection?: string; task?: string; count?: string; purchase?: string } = {}): Promise<Site[]> {
    return withPostgresTenantTransaction(this.pool, actor.tenantId, async (client) => {
      const result = await client.query(`SELECT w.id, w.code,
          CASE WHEN u.role = 'admin' THEN 'edit' ELSE g.access_level END AS level
        FROM public.warehouses w
        JOIN public.user_accounts u ON u.tenant_id = w.tenant_id AND u.id = $2 AND u.active AND u.role = $3
        LEFT JOIN public.user_warehouse_access g ON g.tenant_id = w.tenant_id AND g.user_id = u.id AND g.warehouse_id = w.id
        WHERE w.tenant_id = $1 AND ($4::text IS NULL OR w.id = $4)
          AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM public.locations l
            WHERE l.tenant_id = w.tenant_id AND l.warehouse_id = w.id AND l.id = $5))
          AND ($6::text IS NULL OR EXISTS (SELECT 1 FROM public.orders o
            WHERE o.tenant_id = w.tenant_id AND o.warehouse_id = w.id AND o.id = $6))
          AND ($7::text IS NULL OR EXISTS (SELECT 1 FROM public.quality_inspections q JOIN public.locations l
            ON l.tenant_id=q.tenant_id AND l.id=q.receipt_location_id WHERE q.tenant_id=w.tenant_id AND l.warehouse_id=w.id AND q.id=$7))
          AND ($8::text IS NULL OR EXISTS (SELECT 1 FROM public.putaway_tasks t JOIN public.locations l
            ON l.tenant_id=t.tenant_id AND l.id=t.source_location_id WHERE t.tenant_id=w.tenant_id AND l.warehouse_id=w.id AND t.id=$8))
          AND ($9::text IS NULL OR EXISTS (SELECT 1 FROM public.cycle_count_adjustments a JOIN public.locations l
            ON l.tenant_id=a.tenant_id AND l.id=a.location_id WHERE a.tenant_id=w.tenant_id AND l.warehouse_id=w.id AND a.id=$9))
          AND ($10::text IS NULL OR EXISTS (SELECT 1 FROM public.purchase_orders po
            WHERE po.tenant_id=w.tenant_id AND po.warehouse_id=w.id AND po.id=$10))
        ORDER BY w.code COLLATE "C"`, [actor.tenantId, actor.id, actor.role, filter.warehouse ?? null, filter.location ?? null,
          filter.order ?? null, filter.inspection ?? null, filter.task ?? null, filter.count ?? null, filter.purchase ?? null]);
      return (result as { rows: Site[] }).rows;
    });
  }

  async warehouseAccessLevels(actor: WarehouseActor) {
    const levels = new Map<string, WarehouseAccessMode>();
    for (const site of await this.sites(actor)) {
      if (site.level === 'edit' || site.level === 'view') levels.set(site.id, site.level);
    }
    return levels;
  }

  async accessibleWarehouseIds(actor: WarehouseActor, mode: WarehouseAccessMode = 'view') {
    return new Set((await this.sites(actor)).filter(site => permits(site, mode)).map(site => site.id));
  }

  async visibleWarehouseIdByCode(actor: WarehouseActor, warehouseCode: string) {
    const code = warehouseCode.trim().toUpperCase();
    return (await this.sites(actor)).find(site => site.code.toUpperCase() === code && permits(site, 'view'))?.id ?? denied('view');
  }

  async firstEditableWarehouseId(actor: WarehouseActor) {
    return (await this.sites(actor)).find(site => permits(site, 'edit'))?.id;
  }

  async requireWarehouseAccess(actor: WarehouseActor, warehouseId: string, mode: WarehouseAccessMode) {
    const [site] = await this.sites(actor, { warehouse: warehouseId });
    if (!site) throw new DomainError('WAREHOUSE_NOT_FOUND', 'Warehouse was not found.', 404);
    if (!permits(site, mode)) denied(mode);
  }

  async requireAllWarehouseAccess(actor: WarehouseActor, mode: WarehouseAccessMode) {
    const sites = await this.sites(actor);
    if (!sites.length || !sites.every(site => permits(site, mode))) denied(mode);
  }

  async warehouseForPurchaseOrder(actor: WarehouseActor, purchase: string, mode: WarehouseAccessMode) {
    const [site] = await this.sites(actor, { purchase });
    if (!site) throw new DomainError('PURCHASE_ORDER_NOT_FOUND', 'Purchase order was not found.', 404);
    if (!permits(site, mode)) denied(mode);
    return site.id;
  }

  async warehouseForCycleCount(actor: WarehouseActor, count: string, mode: WarehouseAccessMode) {
    const [site] = await this.sites(actor, { count });
    if (!site) throw new DomainError('CYCLE_COUNT_NOT_FOUND', 'Cycle count was not found.', 404);
    if (!permits(site, mode)) denied(mode);
    return site.id;
  }

  async warehouseForInspection(actor: WarehouseActor, inspection: string, mode: WarehouseAccessMode) {
    const [site] = await this.sites(actor, { inspection });
    if (!site) throw new DomainError('QUALITY_INSPECTION_NOT_FOUND', 'Quality inspection was not found.', 404);
    if (!permits(site, mode)) denied(mode);
    return site.id;
  }

  async warehouseForPutawayTask(actor: WarehouseActor, task: string, mode: WarehouseAccessMode) {
    const [site] = await this.sites(actor, { task });
    if (!site) throw new DomainError('PUTAWAY_TASK_NOT_FOUND', 'Putaway task was not found.', 404);
    if (!permits(site, mode)) denied(mode);
    return site.id;
  }

  async warehouseForOrder(actor: WarehouseActor, orderId: string, mode: WarehouseAccessMode) {
    const [site] = await this.sites(actor, { order: orderId });
    if (!site) throw new DomainError('ORDER_NOT_FOUND', 'Order was not found.', 404);
    if (!permits(site, mode)) denied(mode);
    return site.id;
  }

  async warehouseForLocation(actor: WarehouseActor, locationId: string, mode: WarehouseAccessMode) {
    const [site] = await this.sites(actor, { location: locationId });
    if (!site) throw new DomainError('LOCATION_NOT_FOUND', 'Location was not found.', 404);
    if (!permits(site, mode)) denied(mode);
    return site.id;
  }
}
