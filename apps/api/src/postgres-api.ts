import {
  PostgresAuthRepository, PostgresAuditEventRepository, PostgresBrainProviderSettingsRepository, postgresResetPreview,
  PostgresWarehouseAccessRequestRepository, withPostgresTenantTransaction,
} from '@squirrel/db';
import type { ModuleDescriptor } from '@squirrel/modules/renderers';
import type { databaseConfig } from './database-config.ts';
import {postgresHistory} from './brain-history.ts';
import {postgresConfirmations} from './order-confirmations.ts';
import {postgresReorders} from './reorders.ts';
import {postgresMessages} from './messages.ts';
import { openPostgresPool } from './postgres-pool.ts';
import { PostgresDashboardRepository } from './postgres-dashboard.ts';
import { PostgresWarehouseDirectory } from './postgres-warehouse-directory.ts';
import { PostgresOrderCreationRepository } from './postgres-order-creation-repository.ts';
import { PostgresCatalogRepository } from './postgres-catalog-repository.ts';
import { PostgresCustomerRepository } from './postgres-customer-repository.ts';
import { PostgresProductSupplierRepository } from './postgres-product-suppliers.ts';
import { PostgresInventoryReadRepository } from './postgres-inventory-read.ts';
import { PostgresProcurementRepository } from './postgres-procurement.ts';
import { PostgresCountRepository } from './postgres-counts.ts';
import { PostgresTransferRepository } from './postgres-transfers.ts';
import { PostgresQualityRepository } from './postgres-quality.ts';
import { PostgresReceiptRepository } from './postgres-receipts.ts';
import { PostgresWorkflowDefinitionRepository } from './postgres-workflow-definitions.ts';
import { PostgresWorkflowQueueRepository } from './postgres-workflow-queue.ts';
import { PostgresWorkflowRuntimeRepository } from './postgres-workflow-runtime.ts';
import { PostgresConnectorRunRepository } from './postgres-connector-runs.ts';
import { PostgresTenantProvisioningRepository } from './postgres-tenant-provisioning.ts';
import { PostgresRecallTraceRepository } from './recall-trace-repository.ts';
import { PostgresInventoryRepairRepository } from './inventory-projection-repair.ts';

export async function postgresApi(config: Extract<ReturnType<typeof databaseConfig>, {driver:'postgres'}>,
  modules: readonly ModuleDescriptor[]) {
  const { adapter: pool, close } = await openPostgresPool(config, 'api');
  try {
    const dashboard = new PostgresDashboardRepository(pool);
    await dashboard.initializeTenant(config.tenantId, modules);
    const procurement = new PostgresProcurementRepository(pool);
    return {
      driver: config.driver, close,
      historyStore:postgresHistory(pool),
      confirmations:postgresConfirmations(pool),
      reorders:postgresReorders(pool),
      messages:postgresMessages(pool),
      resetPreview: (tenantId: string) => postgresResetPreview(pool, tenantId),
      async health() {
        await withPostgresTenantTransaction(pool, config.tenantId, async client => {
          const result = await client.query('SELECT id FROM public.tenants WHERE id=$1', [config.tenantId]) as {rows:unknown[]};
          if (!result.rows.length) throw new Error('Configured tenant unavailable.');
        });
        return { status: 'ok', mode: 'tenant-scoped-postgres', database: 'postgres' };
      },
      warehouseAccess: new PostgresWarehouseDirectory(pool),
      auditEvents: new PostgresAuditEventRepository(pool),
      brainProviderSettings: new PostgresBrainProviderSettingsRepository(pool),
      dashboardLayoutRepository: dashboard,
      moduleLifecycle: dashboard,
      authRepository: new PostgresAuthRepository(pool),
      warehouseAccessRequests: new PostgresWarehouseAccessRequestRepository(pool),
      inventoryReadRepository: new PostgresInventoryReadRepository(pool),
      catalogRepository: new PostgresCatalogRepository(pool),
      procurementRepository: procurement,
      productSupplierRepository: new PostgresProductSupplierRepository(pool),
      customerRepository: new PostgresCustomerRepository(pool),
      workflowQueue: (tenant: string) => new PostgresWorkflowQueueRepository(pool, tenant),
      connectorRuns: (tenant: string) => new PostgresConnectorRunRepository(pool, tenant),
      recallTraceRepository: new PostgresRecallTraceRepository(pool),
      workflowDefinitions: new PostgresWorkflowDefinitionRepository(pool),
      workflowRuntime: (tenant: string) => new PostgresWorkflowRuntimeRepository(pool, tenant),
      tenantProvisioning: new PostgresTenantProvisioningRepository(pool, modules),
      orders: new PostgresOrderCreationRepository(pool),
      purchaseMutations: procurement,
      quality: new PostgresQualityRepository(pool),
      counts: new PostgresCountRepository(pool),
      receipts: new PostgresReceiptRepository(pool),
      transfers: new PostgresTransferRepository(pool),
      repair: new PostgresInventoryRepairRepository(pool),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
