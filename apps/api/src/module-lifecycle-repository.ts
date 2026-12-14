import { sqliteTransaction } from '@squirrel/db';
import type { DatabaseSync } from 'node:sqlite';
import type { AuditEventRepository } from '@squirrel/db';
import { DomainError } from '@squirrel/domain';
import type { ModuleDescriptor } from '@squirrel/modules/renderers';

type Row = Record<string, unknown>;
export type ModuleLifecycleContext = { tenantId: string; actorId: string };
export type ModuleLifecycleState = ModuleDescriptor & {
  enabled: boolean;
  lifecycleState: 'enabled' | 'disabled' | 'not_enabled' | 'version_changed';
  stateVersion: number;
  recordedVersion: string | null;
};

export interface ModuleLifecycleRepository {
  list(tenantId: string, modules: readonly ModuleDescriptor[]): ModuleLifecycleState[] | Promise<ModuleLifecycleState[]>;
  setEnabled(
    context: ModuleLifecycleContext,
    modules: readonly ModuleDescriptor[],
    moduleId: string,
    enabled: boolean,
    expectedVersion: number,
    isModuleInUse?: () => Promise<boolean>,
  ): Promise<ModuleLifecycleState>;
}

function isoNow(): string {
  return new Date().toISOString();
}

// A package cannot opt itself into new tenants by declaring a trust tier.
export function isDefaultModule(module:ModuleDescriptor):boolean {
  return module.publisher==='leafypaw' && module.trustTier==='core' && module.version==='1.0.0' && (
    (module.moduleId==='leafypaw.inventory.stock-data' && module.kind==='logic') ||
    (module.moduleId==='leafypaw.inventory.stock-overview' && module.kind==='visual')
  );
}

export function toState(module: ModuleDescriptor, row?: Row): ModuleLifecycleState {
  const recordedVersion = row ? String(row.module_version) : null;
  const stateVersion = row ? Number(row.version) : 0;
  const versionChanged = recordedVersion !== null && recordedVersion !== module.version;
  const enabled = !!row && Number(row.enabled) === 1 && !versionChanged;
  return {
    ...module,
    enabled,
    lifecycleState: versionChanged ? 'version_changed' : enabled ? 'enabled' : row ? 'disabled' : 'not_enabled',
    stateVersion,
    recordedVersion,
  };
}

export async function checkModuleChange(module: ModuleDescriptor, modules: readonly ModuleDescriptor[],
  rows: Map<string,Row>, enabled: boolean, expectedVersion: number, isModuleInUse?: () => Promise<boolean>) {
  const moduleId = module.moduleId;
  const current = rows.get(moduleId);
  const currentVersion = current ? Number(current.version) : 0;
  if (currentVersion !== expectedVersion) {
    throw new DomainError('MODULE_STATE_CONFLICT', 'The module activation state changed. Reload the module list before updating it.', 409);
  }
  if (!enabled && isModuleInUse && await isModuleInUse()) {
    throw new DomainError('MODULE_IN_USE', 'Remove this module from the active dashboard before disabling it.', 409);
  }
  if (enabled && current && String(current.module_version) !== module.version) {
    throw new DomainError('MODULE_VERSION_MIGRATION_REQUIRED', 'This module version cannot be enabled until its configuration migration is supported.', 409);
  }

  const currentStates = modules.map(item => toState(item, rows.get(item.moduleId)));
  const stateById = new Map(currentStates.map((item) => [item.moduleId, item]));
  if (enabled) {
    for (const dependency of module.dependencies) {
      if (dependency.optional) continue;
      const dependencyState = stateById.get(dependency.moduleId);
      if (!dependencyState?.enabled) {
        throw new DomainError('MODULE_DEPENDENCY_DISABLED', 'Enable every required module dependency first.', 409);
      }
    }
  } else {
    const dependent = modules.find((candidate) => stateById.get(candidate.moduleId)?.enabled
      && candidate.dependencies.some((dependency) => dependency.moduleId === moduleId && !dependency.optional));
    if (dependent) {
      throw new DomainError('MODULE_REQUIRED_BY_ENABLED_MODULE', 'Another enabled module requires this module.', 409);
    }
  }

  const currentState = toState(module, current);
  // A changed package is already inactive. Disabling it must not record a migration.
  if (current && currentState.enabled === enabled) {
    return currentState;
  }
  if (!current && !enabled) {
    return toState(module);
  }

  return null;
}

/** Local SQLite lifecycle adapter. Package discovery stays separate from tenant activation state. */
export class SqliteModuleLifecycleRepository implements ModuleLifecycleRepository {
  constructor(private readonly db: DatabaseSync, private readonly auditEvents: AuditEventRepository) {}

  initializeTenant(tenantId: string, modules: readonly ModuleDescriptor[]): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.initializeTenantWithinTransaction(tenantId, modules);
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* Preserve the initialization error. */ }
      throw error;
    }
  }

  /** Seed first-boot module state inside a larger tenant-provisioning transaction. */
  initializeTenantWithinTransaction(tenantId: string, modules: readonly ModuleDescriptor[]): void {
    const initialized = this.db.prepare('SELECT tenant_id FROM module_registry_tenants WHERE tenant_id = ?').get(tenantId);
    if (initialized) return;
    const createdAt = isoNow();
    this.db.prepare('INSERT INTO module_registry_tenants (tenant_id, initialized_at) VALUES (?, ?)').run(tenantId, createdAt);
    const insert = this.db.prepare(`INSERT OR IGNORE INTO tenant_modules
      (tenant_id, module_id, module_version, enabled, version, updated_by, created_at, updated_at)
      VALUES (?, ?, ?, 1, 1, NULL, ?, ?)`);
    for (const module of modules.filter(isDefaultModule)) insert.run(tenantId, module.moduleId, module.version, createdAt, createdAt);
  }

  list(tenantId: string, modules: readonly ModuleDescriptor[]): ModuleLifecycleState[] {
    const rows = this.db.prepare(`SELECT module_id, module_version, enabled, version
      FROM tenant_modules WHERE tenant_id = ?`).all(tenantId) as Row[];
    const byId = new Map(rows.map((row) => [String(row.module_id), row]));
    return modules.map((module) => toState(module, byId.get(module.moduleId)))
      .sort((left, right) => left.moduleId.localeCompare(right.moduleId));
  }

  async setEnabled(
    context: ModuleLifecycleContext,
    modules: readonly ModuleDescriptor[],
    moduleId: string,
    enabled: boolean,
    expectedVersion: number,
    isModuleInUse?: () => Promise<boolean>,
  ): Promise<ModuleLifecycleState> {
    const module = modules.find((item) => item.moduleId === moduleId);
    if (!module) throw new DomainError('MODULE_NOT_INSTALLED', 'That module is not present in the local package directory.', 404);

    return sqliteTransaction(this.db, async () => {
      const rows = new Map((this.db.prepare('SELECT module_id, module_version, enabled, version FROM tenant_modules WHERE tenant_id = ?')
        .all(context.tenantId) as Row[]).map(row => [String(row.module_id), row]));
      const current = rows.get(moduleId);
      const unchanged = await checkModuleChange(module, modules, rows, enabled, expectedVersion, isModuleInUse);
      if (unchanged) return unchanged;

      const updatedAt = isoNow();
      if (current) {
        this.db.prepare(`UPDATE tenant_modules SET module_version = ?, enabled = ?, version = version + 1,
          updated_by = ?, updated_at = ? WHERE tenant_id = ? AND module_id = ? AND version = ?`)
          .run(module.version, enabled ? 1 : 0, context.actorId, updatedAt, context.tenantId, moduleId, expectedVersion);
      } else {
        this.db.prepare(`INSERT INTO tenant_modules
          (tenant_id, module_id, module_version, enabled, version, updated_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, ?, ?, ?)`)
          .run(context.tenantId, moduleId, module.version, enabled ? 1 : 0, context.actorId, updatedAt, updatedAt);
      }

      await this.auditEvents.append({
        tenantId: context.tenantId,
        actorId: context.actorId,
        action: enabled ? 'module.enable' : 'module.disable',
        resourceType: 'module',
        resourceId: moduleId,
        details: {
          enabled,
          installedVersion: module.version,
          previousRecordedVersion: current ? String(current.module_version) : null,
          previousEnabled: current ? Number(current.enabled) === 1 : false,
        },
        occurredAt: updatedAt,
      });
      const updated = this.db.prepare(`SELECT module_id, module_version, enabled, version
        FROM tenant_modules WHERE tenant_id = ? AND module_id = ?`).get(context.tenantId, moduleId) as Row | undefined;
      return toState(module, updated);
    });
  }
}
