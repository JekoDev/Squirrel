import {createBrainHistory,registerBrainHistory,sqliteHistory} from './brain-history.ts';
import {registerAgentTools} from './agent-tools.ts';
import {receivingTool} from './receiving-answer.ts';
import {receivingPage} from './receiving-page.ts';
import {receivingQuestion} from '../../../packages/domain/src/receiving-question.ts';
import {encodeJson} from './json-response.ts';
import {registerConfirmations,sqliteConfirmations} from './order-confirmations.ts';
import { decideReorder, schedule, sqliteReorders, tickReorders, type ReorderApproval, type ScheduleSettings } from './reorders.ts';
import {remoteProfiles,destinationId} from './brain-profiles.ts';
import {registerMessages,sqliteMessages} from './messages.ts';
import type {NoteUpdate} from './context-note.ts';
import {handlingCodes,handlingCommand,type HandlingDraft,type MarkerUpdate} from '../../../packages/domain/src/handling.ts';
import {markerDraft} from './handling.ts';
import { sqliteResetPreview } from '@squirrel/db';
import {suggestDraft} from './workflow-brain.ts';
import type {ModelProvider} from '@squirrel/brain';
import {configuredMailRelay,decideMail,type MailRelay} from './workflow-mail.ts';
import {answerStock,StockEvidence,locationMatches,stockMatches,stockPrompt,StockChoice,handlingSummary} from './stock-answer.ts';
import { helpQuestion, salesMoney, shipmentQuestion, valuationQuestion, traceQuestion, stockQuestion } from '@squirrel/domain';
import { answerTrace } from './trace-answer.ts';
import { journalDraft, salesCsv, salesReport } from './sales-report.ts';
import { stockValuation } from './valuation.ts';
import { taxProfileSchema, type TaxProfile } from './tax-profile.ts';
import { databaseConfig, DatabaseConfigurationError } from './database-config.ts';
import { postgresApi } from './postgres-api.ts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { WarehouseAccessRequestRepository } from '@squirrel/db';
import { hasPermission, principalFor, registerAuth, type AuthPrincipal } from './auth.ts';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { DEMO_TENANT_ID, SqliteAuditEventRepository, SqliteAuthRepository, SqliteBrainProviderSettingsRepository, SqliteWarehouseAccessRequestRepository, WarehouseAccessRequestError, createDatabase, type AuthRepository, type AuditEventRepository } from '@squirrel/db';
import {
  DomainError,
  formatQuantity,
  lineNetMinor,
  parseQuantity,
  taxMinor,
  parseWorkflowDefinition,
  parseWorkflowEvent,
  planWorkflow,
  WorkflowDefinitionError,
  workflowEventPreset,
  workflowTriggerEventType,
} from '@squirrel/domain';
import { validateDashboardLayout, type DashboardLayout, type DashboardLayoutEditorState, type DashboardLayoutHistoryEntry, type DashboardLayoutRevision } from '@squirrel/layouts';
import { loadModuleDirectory } from '@squirrel/modules';
import { CORE_RENDERER_COMPONENTS, type ModuleDescriptor } from '@squirrel/modules/renderers';
import { decideWorkflowApproval } from './workflow-worker.ts';
import { SqliteInventoryMutationRepository, type InventoryMutationRepository } from './inventory-mutation-repository.ts';
import {
  SqliteInventoryReadRepository,
  type DashboardCounts,
  type InventoryReadRepository,
  type StockReadRepository,
} from './inventory-read-repository.ts';
import { normalizeProductTags, parseStockTarget, SqliteCatalogRepository, type CatalogRepository } from './catalog-repository.ts';
import { SqliteCustomerRepository, type CustomerInput, type CustomerRepository, type UpdateCustomerInput } from './customer-repository.ts';
import {
  appendCatalogConflicts,
  exportProductsCsv,
  exportProductsJson,
  parseProductImport,
  type ProductImportFormat,
} from './bridge-product-import.ts';
import { SqliteProcurementRepository, type ProcurementRepository, type CreateAdvanceShipmentNoticeInput, type UpdatePurchaseOrderInput } from './procurement-repository.ts';
import { SqliteProductSupplierRepository, type ProductSupplierInput, type ProductSupplierRepository } from './product-supplier-repository.ts';
import { SqliteWorkflowDefinitionRepository, type WorkflowDefinitionRepository } from './workflow-definition-repository.ts';
import { SqliteWorkflowRuntimeRepository, type WorkflowRuntimeRepository } from './workflow-runtime-repository.ts';
import { SqliteWorkflowQueueRepository, type WorkflowQueueRepository } from './workflow-queue-repository.ts';
import { SqliteConnectorRunRepository, type ConnectorRunRepository } from './connector-run-repository.ts';
import { SqliteModuleLifecycleRepository, type ModuleLifecycleRepository } from './module-lifecycle-repository.ts';
import { SqliteDashboardLayoutRepository, type DashboardLayoutRepository, type StoredDashboardLayoutRevision, layoutHash } from './dashboard-layout-repository.ts';
import { SqliteRecallTraceRepository, type RecallTraceRepository, type RecallTraceQuery } from './recall-trace-repository.ts';
import { SqliteInventoryRepairRepository, type InventoryRepairRepository } from './inventory-projection-repair.ts';
import { SqliteTenantProvisioningRepository } from './tenant-provisioning-repository.ts';
import { parseTenantProvisionerTenantIds, registerTenantProvisioningRoutes } from './tenant-provisioning.ts';
import { parseAllowedHostnames, parseAllowedOrigins, parseProxyPeers } from './request-origin.ts';
import { environmentMayUseRemoteProvider, providerFromEnvironment, providerFromLocalConfiguration, BrainProviderError, searchSquirrelHelp, squirrelHelpGuides, type LocalBrainProviderConfiguration, type ProviderSetup } from '@squirrel/brain';
import { answerWithReadTools, selectedClarificationContext, type BrainConversationMessage, type BrainProposal, type BrainProposalTool, type BrainReadTool } from './brain-service.ts';
import { SqliteWarehouseAccessRepository, type WarehouseAccessRepository } from './warehouse-access.ts';

type Row = Record<string, unknown>;


const quantitySchema = { type: 'string', pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$', maxLength: 32 } as const;
const reasonSchema = { type: 'string', minLength: 3, maxLength: 240 } as const;
const moduleCapabilities = ['inventory.read', 'orders.read', 'dashboard.read'] as const;
const modulePermissions = ['dashboard.read', 'stock.read', 'orders.read'] as const;
const packOrderBodySchema = {
  type: 'object', additionalProperties: false, required: ['packageCode', 'lines'],
  properties: {
    packageCode: { type: 'string', minLength: 1, maxLength: 120 },
    lines: {
      type: 'array', minItems: 1, maxItems: 100,
      items: {
        type: 'object', additionalProperties: false, required: ['lineId', 'quantity'],
        properties: {
          lineId: { type: 'string', minLength: 1, maxLength: 80 },
          quantity: quantitySchema,
          serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        },
      },
    },
  },
} as const;
const shipPackagesBodySchema = {
  type: 'object', additionalProperties: false, required: ['packageIds'],
  properties: { packageIds: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 80 } } },
} as const;
const pickBodySchema = {
  type: 'object', additionalProperties: false,
  properties: {
    lines: {
      type: 'array', minItems: 1, maxItems: 100,
      items: {
        type: 'object', additionalProperties: false, required: ['lineId', 'quantity'],
        properties: {
          lineId: { type: 'string', minLength: 1, maxLength: 80 },
          quantity: quantitySchema,
          serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        },
      },
    },
    locationScans: {
      type: 'array', maxItems: 100,
      items: { type: 'object', additionalProperties: false, required: ['locationId', 'locationScanCode'], properties: {
        locationId: { type: 'string', minLength: 1, maxLength: 80 },
        locationScanCode: { type: 'string', maxLength: 80 },
      } },
    },
  },
} as const;

function isoNow(): string {
  return new Date().toISOString();
}

async function runAccessRequest<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof WarehouseAccessRequestError) {
      throw new DomainError(error.code, error.message, error.status);
    }
    throw error;
  }
}

function accessRequestContext(actor: AuthPrincipal) {
  return { tenantId: actor.tenantId, actorId: actor.id, role: actor.role };
}

const reorderReferenceSchema={type:'object',additionalProperties:false,required:['batchId','productId'],properties:{
  batchId:{type:'string',minLength:36,maxLength:36},productId:{type:'string',minLength:1,maxLength:100},
}};

function businessDate(): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function idempotencyKey(request: FastifyRequest): string {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw new DomainError('IDEMPOTENCY_KEY_REQUIRED', 'Send a unique Idempotency-Key header (8–128 safe characters).');
  }
  return key;
}

const connectorProductRequiredFields = ['sku', 'name', 'category', 'uom', 'reorderPoint'] as const;
const connectorProductOptionalFields = ['safetyStock', 'maxStock', 'rotationPolicy', 'barcode', 'tags', 'unitVolumeCm3'] as const;
type ConnectorProductField = typeof connectorProductRequiredFields[number] | typeof connectorProductOptionalFields[number];
type ConnectorProductMapping = Record<typeof connectorProductRequiredFields[number], string>
  & Partial<Record<typeof connectorProductOptionalFields[number], string>>;

function normalizeConnectorProductMapping(input: Record<string, string>): ConnectorProductMapping {
  const allowedFields = new Set<ConnectorProductField>([...connectorProductRequiredFields, ...connectorProductOptionalFields]);
  const mapping: Partial<Record<ConnectorProductField, string>> = Object.create(null);
  if (Object.keys(input).some(field=>!allowedFields.has(field as ConnectorProductField))) {
    throw new DomainError('CONNECTOR_STAGING_MAPPING_INVALID', 'The mapping contains an unsupported product field.', 400);
  }
  for (const field of allowedFields) {
    if (!Object.hasOwn(input,field)) continue;
    const rawPath = input[field]!;
    const path = rawPath.trim();
    if (!path && connectorProductOptionalFields.includes(field as typeof connectorProductOptionalFields[number])) continue;
    const segments = path.split('.');
    if (path.length > 160 || !/^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*){0,7}$/.test(path)
      || segments.some((segment) => ['__proto__', 'prototype', 'constructor'].includes(segment))) {
      throw new DomainError('CONNECTOR_STAGING_MAPPING_INVALID', `The source path for ${field} is invalid.`, 400);
    }
    mapping[field] = path;
  }
  for (const field of connectorProductRequiredFields) {
    if (!mapping[field]) throw new DomainError('CONNECTOR_STAGING_MAPPING_INVALID', `Map ${field} to a source field before previewing.`, 400);
  }
  return mapping as ConnectorProductMapping;
}

function resolveConnectorSourceValue(record: unknown, path: string): unknown {
  let value: unknown = record;
  for (const segment of path.split('.')) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, segment);
    if (!descriptor || !('value' in descriptor)) return undefined;
    value = descriptor.value;
  }
  return value;
}

function mapConnectorProductRecord(record: unknown, mapping: ConnectorProductMapping): Record<string, unknown> {
  const product: Record<string, unknown> = {};
  for (const [field, path] of Object.entries(mapping) as Array<[ConnectorProductField, string]>) {
    const value = resolveConnectorSourceValue(record, path);
    if ((value === undefined || value === null || value === '') && connectorProductOptionalFields.includes(field as typeof connectorProductOptionalFields[number])) continue;
    product[field] = field === 'unitVolumeCm3' && typeof value === 'number' ? value
      : typeof value === 'string' || typeof value === 'number' ? String(value) : value;
  }
  return product;
}

function audit(events: AuditEventRepository, tenantId: string, action: string, resourceType: string, resourceId: string, details: Row, actorId: string): Promise<void> {
  return events.append({
    tenantId,
    actorId,
    action,
    resourceType,
    resourceId,
    details,
    occurredAt: isoNow(),
  });
}

function parseWorkflowDefinitionInput(value: unknown) {
  try {
    return parseWorkflowDefinition(value);
  } catch (error) {
    if (error instanceof WorkflowDefinitionError) throw new DomainError('WORKFLOW_DEFINITION_INVALID', error.message, 400);
    throw error;
  }
}

function parseWorkflowEventInput(value: unknown) {
  try {
    return parseWorkflowEvent(value);
  } catch (error) {
    if (error instanceof WorkflowDefinitionError) throw new DomainError('WORKFLOW_EVENT_INVALID', error.message, 400);
    throw error;
  }
}

function lotCodeSchema() {
  return { type: 'string', minLength: 1, maxLength: 64, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$' } as const;
}

function rowsForWarehouses<T extends { warehouseId?: unknown }>(rows: T[], warehouseIds: Set<string>): T[] {
  return rows.filter((row) => typeof row.warehouseId === 'string' && warehouseIds.has(row.warehouseId));
}

function scopedDashboardSummary(inventory: Row[], counts: DashboardCounts): Row {
  const products = new Map<string, { reorderPoint: number; safetyStock: number; available: number }>();
  let onHand = 0;
  let reserved = 0;
  for (const row of inventory) {
    onHand += parseQuantity(String(row.onHand), { allowZero: true });
    reserved += parseQuantity(String(row.reserved), { allowZero: true });
    const productId = String(row.productId);
    const summary = products.get(productId) ?? {
      reorderPoint: parseQuantity(String(row.reorderPoint), { allowZero: true }),
      safetyStock: parseQuantity(String(row.safetyStock ?? '0'), { allowZero: true }), available: 0,
    };
    summary.available += parseQuantity(String(row.available), { allowZero: true });
    products.set(productId, summary);
  }
  return {
    productCount: products.size,
    onHand: formatQuantity(onHand),
    reserved: formatQuantity(reserved),
    lowStockCount: [...products.values()].filter((item) => item.available <= item.reorderPoint + item.safetyStock).length,
    ...counts,
    updatedAt: isoNow(),
  };
}

async function readableMovements(inventoryReadRepository: StockReadRepository, actor: AuthPrincipal, warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds'>): Promise<Row[]> {
  const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
  return inventoryReadRepository.listMovements(actor.tenantId, [...allowed], 500);
}

type MovementReportFilters = { from: string; to: string; warehouseId?: string };

function movementReportBounds(from: string, to: string): { start: string; endExclusive: string } {
  const isCalendarDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  if (!isCalendarDate(from) || !isCalendarDate(to)) {
    throw new DomainError('INVALID_REPORT_DATE', 'Use valid UTC calendar dates in YYYY-MM-DD format.', 400);
  }
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const finalDay = Date.parse(`${to}T00:00:00.000Z`);
  if (finalDay < start) throw new DomainError('INVALID_REPORT_RANGE', 'The report end date must be on or after the start date.', 400);
  if ((finalDay - start) / 86_400_000 > 365) {
    throw new DomainError('REPORT_RANGE_TOO_LARGE', 'Movement reports are limited to 366 calendar days.', 400);
  }
  return { start: new Date(start).toISOString(), endExclusive: new Date(finalDay + 86_400_000).toISOString() };
}

async function queryMovementReport(inventoryReadRepository: StockReadRepository, actor: AuthPrincipal, filters: MovementReportFilters, warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds'>) {
  const bounds = movementReportBounds(filters.from, filters.to);
  const allowed = [...await warehouseAccess.accessibleWarehouseIds(actor, 'view')];
  if (filters.warehouseId && !allowed.includes(filters.warehouseId)) {
    throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have view access to this warehouse.', 403);
  }
  const rows = await inventoryReadRepository.getMovementReportRows({
    tenantId: actor.tenantId,
    start: bounds.start, endExclusive: bounds.endExclusive,
    warehouseIds: allowed,
    ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
  });
  const daily = rows.map((row) => ({
    date: String(row.report_date), kind: String(row.kind), uom: String(row.uom), movementCount: Number(row.movement_count),
    quantity: formatQuantity(Number(row.quantity_milli)),
  }));
  const totals = new Map<string, { kind: string; uom: string; movementCount: number; quantityMilli: number }>();
  for (const row of rows) {
    const kind = String(row.kind);
    const uom = String(row.uom);
    const key = JSON.stringify([kind, uom]);
    const total = totals.get(key) ?? { kind, uom, movementCount: 0, quantityMilli: 0 };
    total.movementCount += Number(row.movement_count);
    total.quantityMilli += Number(row.quantity_milli);
    totals.set(key, total);
  }
  return {
    from: filters.from,
    to: filters.to,
    daily,
    byKind: [...totals.values()].sort((left, right) => left.kind.localeCompare(right.kind) || left.uom.localeCompare(right.uom)).map((total) => ({
      kind: total.kind, uom: total.uom, movementCount: total.movementCount, quantity: formatQuantity(total.quantityMilli),
    })),
  };
}

function movementReportCsv(report: Awaited<ReturnType<typeof queryMovementReport>>): string {
  const cell = (value: string) => {
    const spreadsheetSafe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${spreadsheetSafe.replaceAll('"', '""')}"`;
  };
  const rows = [
    ['date_utc', 'movement_kind', 'unit', 'movement_count', 'quantity'],
    ...report.daily.map((row) => [row.date, row.kind, row.uom, String(row.movementCount), row.quantity]),
  ];
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

type CapacityReportFilters = { warehouseId?: string };

function formatMilliCubicCentimetres(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / 1000n;
  const fraction = String(absolute % 1000n).padStart(3, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

function formatKnownCapacityPercent(occupiedMilliCm3: bigint, capacityCm3: bigint): string {
  const hundredths = (occupiedMilliCm3 * 10n) / capacityCm3;
  const whole = hundredths / 100n;
  const fraction = String(hundredths % 100n).padStart(2, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''}`;
}

async function queryCapacityReport(inventoryReadRepository: StockReadRepository, actor: AuthPrincipal, filters: CapacityReportFilters, warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds'>) {
  const allowed = [...await warehouseAccess.accessibleWarehouseIds(actor, 'view')];
  if (filters.warehouseId && !allowed.includes(filters.warehouseId)) {
    throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have view access to this warehouse.', 403);
  }
  const emptyReport = {
    warehouseId: filters.warehouseId ?? null,
    summary: { locationCount: 0, completeLocationCount: 0, unknownVolumeLocationCount: 0, overCapacityLocationCount: 0 },
    locations: [] as Array<{
      locationId: string; warehouseId: string; warehouseCode: string; warehouseName: string;
      locationCode: string; locationName: string; kind: string; capacityCm3: string;
      knownOccupiedCm3: string; knownRemainingMaxCm3: string; knownUtilizationPercent: string;
      status: 'complete' | 'unknown_volume' | 'over_capacity';
      unknownItems: Array<{ sku: string; name: string; quantity: string; uom: string }>;
    }>,
  };
  if (allowed.length === 0) return emptyReport;

  const rows = await inventoryReadRepository.getCapacityReportRows({
    tenantId: actor.tenantId,
    warehouseIds: allowed,
    ...(filters.warehouseId ? { warehouseId: filters.warehouseId } : {}),
  });

  type CapacityLocation = {
    locationId: string; warehouseId: string; warehouseCode: string; warehouseName: string;
    locationCode: string; locationName: string; kind: string; capacityCm3: string;
    capacityMilliCm3: bigint; knownOccupiedMilliCm3: bigint;
    unknownItems: Array<{ sku: string; name: string; quantity: string; uom: string }>;
  };
  const locationsById = new Map<string, CapacityLocation>();
  for (const row of rows) {
    const locationId = String(row.location_id);
    let location = locationsById.get(locationId);
    if (!location) {
      const capacityCm3 = BigInt(String(row.capacity_cm3));
      location = {
        locationId,
        warehouseId: String(row.warehouse_id),
        warehouseCode: String(row.warehouse_code),
        warehouseName: String(row.warehouse_name),
        locationCode: String(row.location_code),
        locationName: String(row.location_name),
        kind: String(row.kind),
        capacityCm3: String(row.capacity_cm3),
        capacityMilliCm3: capacityCm3 * 1000n,
        knownOccupiedMilliCm3: 0n,
        unknownItems: [],
      };
      locationsById.set(locationId, location);
    }
    if (row.product_id === null || row.product_id === undefined) continue;
    const quantityMilli = BigInt(String(row.on_hand_milli));
    if (row.unit_volume_cm3 === null || row.unit_volume_cm3 === undefined) {
      location.unknownItems.push({
        sku: String(row.sku), name: String(row.product_name),
        quantity: formatQuantity(Number(row.on_hand_milli)), uom: String(row.uom),
      });
      continue;
    }
    location.knownOccupiedMilliCm3 += quantityMilli * BigInt(String(row.unit_volume_cm3));
  }

  const reportLocations = [...locationsById.values()].map((location) => {
    const status = location.knownOccupiedMilliCm3 > location.capacityMilliCm3
      ? 'over_capacity' as const
      : location.unknownItems.length > 0 ? 'unknown_volume' as const : 'complete' as const;
    return {
      locationId: location.locationId,
      warehouseId: location.warehouseId,
      warehouseCode: location.warehouseCode,
      warehouseName: location.warehouseName,
      locationCode: location.locationCode,
      locationName: location.locationName,
      kind: location.kind,
      capacityCm3: location.capacityCm3,
      knownOccupiedCm3: formatMilliCubicCentimetres(location.knownOccupiedMilliCm3),
      knownRemainingMaxCm3: formatMilliCubicCentimetres(location.capacityMilliCm3 - location.knownOccupiedMilliCm3),
      knownUtilizationPercent: formatKnownCapacityPercent(location.knownOccupiedMilliCm3, BigInt(location.capacityCm3)),
      status,
      unknownItems: location.unknownItems,
    };
  });

  return {
    warehouseId: filters.warehouseId ?? null,
    summary: {
      locationCount: reportLocations.length,
      completeLocationCount: reportLocations.filter((location) => location.status === 'complete').length,
      unknownVolumeLocationCount: reportLocations.filter((location) => location.unknownItems.length > 0).length,
      overCapacityLocationCount: reportLocations.filter((location) => location.status === 'over_capacity').length,
    },
    locations: reportLocations,
  };
}

function capacityReportCsv(report: Awaited<ReturnType<typeof queryCapacityReport>>): string {
  const cell = (value: string) => {
    const spreadsheetSafe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${spreadsheetSafe.replaceAll('"', '""')}"`;
  };
  const rows = [
    ['warehouse_code', 'warehouse_name', 'location_code', 'location_name', 'capacity_cm3', 'known_occupied_cm3',
      'known_utilization_percent', 'known_remaining_max_cm3', 'status', 'unmeasured_sku_count', 'unmeasured_items'],
    ...report.locations.map((location) => [
      location.warehouseCode, location.warehouseName, location.locationCode, location.locationName, location.capacityCm3,
      location.knownOccupiedCm3, location.knownUtilizationPercent, location.knownRemainingMaxCm3, location.status,
      String(location.unknownItems.length),
      location.unknownItems.map((item) => `${item.sku}: ${item.quantity} ${item.uom}`).join('; '),
    ]),
  ];
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

function errorHandler(error: Error & { statusCode?: number; code?: string }, _request: FastifyRequest, reply: FastifyReply): void {
  if (error.code==='SQ001' || (error.code==='ERR_SQLITE_ERROR' && error.message==='WORKSPACE_MAINTENANCE')) {
    reply.status(503).send({error:{code:'WORKSPACE_MAINTENANCE',message:'Workspace maintenance in progress.',correlationId:randomUUID()}});
    return;
  }
  const status = error instanceof DomainError ? error.statusCode : error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
  const code = error instanceof DomainError ? error.code : status === 500 ? 'INTERNAL_ERROR' : error.code ?? 'REQUEST_FAILED';
  if (status >= 500) reply.log.error({ status, code }, 'Request failed');
  reply.status(status).send({ error: { code, message: error instanceof DomainError ? error.message : status === 500 ? 'The request could not be completed.' : error.message, correlationId: randomUUID() } });
}

export function registerWorkflowDefinitionRoutes(
  app: FastifyInstance,
  workflowDefinitions: WorkflowDefinitionRepository,
): void {
  app.get('/api/v1/workflows', async (request) => {
    const actor = principalFor(request);
    return workflowDefinitions.list(actor.tenantId);
  });
  app.post<{ Body: { definition: unknown; active?: boolean } }>('/api/v1/workflows', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['definition'], properties: {
      definition: { type: 'object' }, active: { type: 'boolean' },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const definition = parseWorkflowDefinitionInput(request.body.definition);
    const created = await workflowDefinitions.create({ tenantId: actor.tenantId, actorId: actor.id }, {
      definition, active: request.body.active ?? false,
    });
    return reply.code(201).send(created);
  });

  app.put<{ Params: { workflowId: string }; Body: { expectedVersion: number; definition: unknown; active: boolean } }>('/api/v1/workflows/:workflowId', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['workflowId'], properties: { workflowId: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,99}$' } } },
      body: { type: 'object', additionalProperties: false, required: ['expectedVersion', 'definition', 'active'], properties: {
        expectedVersion: { type: 'integer', minimum: 1, maximum: 2_147_483_646 }, definition: { type: 'object' }, active: { type: 'boolean' },
      } },
    },
  }, async (request) => {
    const actor = principalFor(request);
    const definition = parseWorkflowDefinitionInput(request.body.definition);
    if (definition.id !== request.params.workflowId) throw new DomainError('WORKFLOW_ID_MISMATCH', 'The workflow ID in the path and definition must match.', 400);
    return workflowDefinitions.update({ tenantId: actor.tenantId, actorId: actor.id }, request.params.workflowId, request.body.expectedVersion, {
      definition, active: request.body.active,
    });
  });

  app.post<{ Params:{workflowId:string}; Body:{expectedVersion:number;confirmArchive:boolean} }>('/api/v1/workflows/:workflowId/archive',{
    schema:{
      params:{type:'object',additionalProperties:false,required:['workflowId'],properties:{
        workflowId:{type:'string',pattern:'^[a-z0-9][a-z0-9._-]{0,99}$'},
      }},
      body:{type:'object',additionalProperties:false,required:['expectedVersion','confirmArchive'],properties:{
        expectedVersion:{type:'integer',minimum:1,maximum:2147483647},confirmArchive:{const:true},
      }},
    },
  },async request=>{
    const actor=principalFor(request);
    await workflowDefinitions.archive({tenantId:actor.tenantId,actorId:actor.id},request.params.workflowId,request.body.expectedVersion);
    return {status:'archived',id:request.params.workflowId,version:request.body.expectedVersion};
  });

  app.post<{ Body: { definition: unknown; event: unknown } }>('/api/v1/workflows/dry-run', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['definition', 'event'], properties: {
      definition: { type: 'object' }, event: { type: 'object' },
    } } },
  }, async (request) => {
    const actor = principalFor(request);
    const definition = parseWorkflowDefinitionInput(request.body.definition);
    const event = parseWorkflowEventInput(request.body.event);
    if (event.tenantId !== actor.tenantId) throw new DomainError('WORKFLOW_TENANT_MISMATCH', 'The sample event is outside your tenant.', 403);
    return { status: 'dry_run', workflowId: definition.id, eventId: event.id, plan: planWorkflow(definition, event) };
  });

  app.post<{ Body: { definition: unknown; details: Record<string, unknown> } }>('/api/v1/workflows/dry-run/sample', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['definition', 'details'], properties: {
      definition: { type: 'object' }, details: { type: 'object', additionalProperties: true },
    } } },
  }, async (request) => {
    const actor = principalFor(request);
    const definition = parseWorkflowDefinitionInput(request.body.definition);
    const occurredAt = isoNow();
    const event = parseWorkflowEventInput({
      id: randomUUID(),
      tenantId: actor.tenantId,
      eventType: workflowTriggerEventType(definition.trigger),
      aggregateType: 'eventType' in definition.trigger ? workflowEventPreset(definition.trigger)?.aggregateType ?? 'workflow_sample' : 'workflow_schedule',
      aggregateId: 'eventType' in definition.trigger ? randomUUID() : definition.id,
      payload: { actorId: actor.id, details: request.body.details },
      occurredAt,
    });
    return { status: 'dry_run', workflowId: definition.id, eventId: event.id, plan: planWorkflow(definition, event) };
  });

}

export function registerWorkflowRuntimeRoutes(app: FastifyInstance, workflowRuntime: (tenant: string) => WorkflowRuntimeRepository, relay?:MailRelay, localProvider?:(tenant:string)=>Promise<ModelProvider|null>): void {
  app.get('/api/v1/workflow-runs', async (request) => {
    const actor = principalFor(request);
    return workflowRuntime(actor.tenantId).listRuns(actor.tenantId);
  });

  app.get('/api/v1/workflow-approvals', async (request) => {
    const actor = principalFor(request);
    return workflowRuntime(actor.tenantId).listPendingApprovals(actor.tenantId);
  });

  app.post<{ Params: { approvalId: string }; Body: { decision: 'approve' | 'reject'; actionDigest: string } }>('/api/v1/workflow-approvals/:approvalId', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['approvalId'], properties: { approvalId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['decision', 'actionDigest'], properties: {
        decision: { type: 'string', enum: ['approve', 'reject'] }, actionDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const result = await decideWorkflowApproval(workflowRuntime(actor.tenantId), {
      tenantId: actor.tenantId, actorId: actor.id, approvalId: request.params.approvalId,
      decision: request.body.decision, actionDigest: request.body.actionDigest,
    });
    return reply.code(result.status === 'expired' ? 409 : 200).send(result);
  });

  app.post<{ Params:{draftId:string}; Body:{decision:'suggest'|'apply'|'discard';actionDigest:string} }>('/api/v1/workflow-email-drafts/:draftId/rewrite',{
    schema:{
      params:{type:'object',required:['draftId'],properties:{draftId:{type:'string',minLength:1,maxLength:100}}},
      body:{type:'object',additionalProperties:false,required:['decision','actionDigest'],properties:{
        decision:{type:'string',enum:['suggest','apply','discard']},actionDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},
      }},
    },
  },async request=>{
    const actor=principalFor(request);
    const {decision,actionDigest}=request.body;
    const repository=workflowRuntime(actor.tenantId);
    const change={tenantId:actor.tenantId,actorId:actor.id,id:request.params.draftId,actionDigest};
    if (decision==='suggest') {
      const draft=(await repository.listEmailDrafts(actor.tenantId)).find(item=>item.id===change.id);
      if (!draft?.brainTone || !draft.current || draft.suggestion || draft.originalMessage ||
          draft.actionDigest!==actionDigest || !['pending','draft'].includes(draft.delivery)) {
        throw new DomainError('DRAFT_CHANGED','Refresh the draft before requesting a suggestion.',409);
      }
      const suggestion=await suggestDraft(await localProvider?.(actor.tenantId),draft.message,draft.brainTone);
      await repository.transitionMail({...change,state:'suggested',suggestion});
    } else {
      await repository.transitionMail({...change,state:decision==='apply'?'applied':'discarded'});
    }
    return {status:'updated'};
  });

  app.post<{ Params:{draftId:string}; Body:{decision:'send'|'reject';actionDigest:string} }>('/api/v1/workflow-email-drafts/:draftId/decision',{
    schema:{
      params:{type:'object',required:['draftId'],properties:{draftId:{type:'string',minLength:1,maxLength:100}}},
      body:{type:'object',additionalProperties:false,required:['decision','actionDigest'],properties:{
        decision:{type:'string',enum:['send','reject']},actionDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},
      }},
    },
  },async request=>{
    const actor=principalFor(request);
    return decideMail(workflowRuntime(actor.tenantId),relay,actor,request.params.draftId,request.body.actionDigest,request.body.decision);
  });

  app.get('/api/v1/workflow-email-drafts', async (request) => {
    const actor = principalFor(request);
    const drafts=await workflowRuntime(actor.tenantId).listEmailDrafts(actor.tenantId);
    return drafts.map(draft=>({...draft,enabled:relay?.allows(actor.tenantId,draft.recipient) ?? false}));
  });

  app.get('/api/v1/workflow-notifications', async (request) => {
    const actor = principalFor(request);
    return workflowRuntime(actor.tenantId).listNotifications(actor.tenantId);
  });
}

export function registerOutboxRoutes(app: FastifyInstance, workflowQueue: (tenant: string) => WorkflowQueueRepository): void {
  app.get('/api/v1/outbox/dead-letters', async (request) => {
    const actor = principalFor(request);
    return workflowQueue(actor.tenantId).listDeadLetters(actor.tenantId);
  });

  app.post<{ Params: { eventId: string }; Body: { reason: string } }>('/api/v1/outbox/dead-letters/:eventId/replay', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['eventId'], properties: { eventId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 240 } } },
    },
  }, async (request) => {
    const actor = principalFor(request);
    const reason = request.body.reason.trim();
    if (reason.length < 3) throw new DomainError('OUTBOX_REPLAY_REASON_INVALID', 'Provide a replay reason of at least 3 characters.', 400);
    const result = await workflowQueue(actor.tenantId).replayDeadLetter({
      tenantId: actor.tenantId, eventId: request.params.eventId, actorId: actor.id, reason, replayedAt: isoNow(),
    });
    if (result.status === 'not_found') throw new DomainError('OUTBOX_EVENT_NOT_FOUND', 'Outbox event was not found.', 404);
    if (result.status === 'not_dead_lettered') {
      throw new DomainError('OUTBOX_EVENT_NOT_DEAD_LETTERED', 'Only dead-lettered events can be replayed.', 409);
    }
    return { status: 'pending', eventId: result.eventId, previousAttempts: result.previousAttempts, replayedAt: result.replayedAt };
  });

  app.get('/api/v1/background-jobs/dead-letters', async (request) => {
    const actor = principalFor(request);
    return workflowQueue(actor.tenantId).listDeadLetterJobs(actor.tenantId);
  });

  app.post<{ Params: { jobId: string }; Body: { reason: string } }>('/api/v1/background-jobs/dead-letters/:jobId/replay', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['jobId'], properties: { jobId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 240 } } },
    },
  }, async (request) => {
    const actor = principalFor(request);
    const reason = request.body.reason.trim();
    if (reason.length < 3) throw new DomainError('BACKGROUND_JOB_REPLAY_REASON_INVALID', 'Provide a replay reason of at least 3 characters.', 400);
    const result = await workflowQueue(actor.tenantId).replayDeadLetterJob({
      tenantId: actor.tenantId, jobId: request.params.jobId, actorId: actor.id, reason, replayedAt: isoNow(),
    });
    if (result.status === 'not_found') throw new DomainError('BACKGROUND_JOB_NOT_FOUND', 'Background job was not found.', 404);
    if (result.status === 'not_dead_lettered') {
      throw new DomainError('BACKGROUND_JOB_NOT_DEAD_LETTERED', 'Only dead-lettered background jobs can be replayed.', 409);
    }
    return { status: 'pending', jobId: result.jobId, previousAttempts: result.previousAttempts, replayedAt: result.replayedAt };
  });
}

export function registerHandlingRoute(app: FastifyInstance, catalogRepository: CatalogRepository,
  warehouseAccess: Pick<WarehouseAccessRepository, 'requireAllWarehouseAccess'|'requireWarehouseAccess'>) {
  app.put<{Body:NoteUpdate}>('/api/v1/inventory/note',{
    schema:{body:{type:'object',additionalProperties:false,required:['target','id','text','version'],properties:{
      target:{type:'string',enum:['product','lot','location']},id:{type:'string',minLength:1,maxLength:256},
      text:{type:'string',maxLength:1000},version:{type:'integer',minimum:0,maximum:2147483646},
    }}},
  },async request=>{
    const actor=principalFor(request);
    if(request.body.target==='location'){
      const warehouse=await catalogRepository.getLocationWarehouseId(actor.tenantId,request.body.id);
      if(!warehouse) throw new DomainError('NOTE_TARGET_NOT_FOUND','Note target not found.',404);
      await warehouseAccess.requireWarehouseAccess(actor,warehouse,'edit');
    }else await warehouseAccess.requireAllWarehouseAccess(actor,'edit');
    return catalogRepository.setNote({tenantId:actor.tenantId,actorId:actor.id},request.body,actor.displayName);
  });
  app.put<{Params:{productId:string};Body:MarkerUpdate}>('/api/v1/products/:productId/handling',{
    schema:{
      params:{type:'object',additionalProperties:false,required:['productId'],properties:{productId:{type:'string',minLength:1,maxLength:80}}},
      body:{type:'object',additionalProperties:false,required:['markers','markerVersion'],properties:{
        markers:{type:'array',uniqueItems:true,maxItems:handlingCodes.length,items:{type:'string',enum:[...handlingCodes]}},
        markerVersion:{type:'integer',minimum:1,maximum:2147483646},lotId:{type:'string',minLength:1,maxLength:256},
      }},
    },
  },async request=>{
    const actor=principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor,'edit');
    return catalogRepository.setHandling({tenantId:actor.tenantId,actorId:actor.id},request.params.productId,request.body);
  });
}

export function registerProductImportRoutes(app: FastifyInstance, connectorRuns: (tenant: string) => ConnectorRunRepository,
  catalogRepository: CatalogRepository, warehouseAccess: Pick<WarehouseAccessRepository, 'requireAllWarehouseAccess'>) {
  app.put<{Body:{allowDuplicates:boolean;revision:string}}>('/api/v1/admin/product-names',{
    schema:{body:{type:'object',additionalProperties:false,required:['allowDuplicates','revision'],properties:{
      allowDuplicates:{type:'boolean'},revision:{type:'string',minLength:1,maxLength:36},
    }}},
  },async request=>{
    const actor=principalFor(request);
    return catalogRepository.setNamePolicy({tenantId:actor.tenantId,actorId:actor.id},request.body);
  });
  const productImportBodySchema = {
    type: 'object', additionalProperties: false, required: ['format', 'content'],
    properties: {
      format: { type: 'string', enum: ['csv', 'json'] },
      content: { type: 'string', minLength: 1, maxLength: 120_000 },
    },
  } as const;
  const productImportPreview = async (tenantId: string, format: ProductImportFormat, content: string) => {
    const parsed = parseProductImport(format, content);
    const rows = appendCatalogConflicts(parsed.rows, await catalogRepository.listProductIdentities(tenantId),
      (await catalogRepository.namePolicy(tenantId)).allowDuplicates);
    const validRows = rows.filter((row) => row.issues.length === 0 && row.input).length;
    return {
      valid: parsed.fileIssues.length === 0 && validRows === rows.length && rows.length > 0,
      totalRows: rows.length,
      validRows,
      invalidRows: rows.length - validRows,
      fileIssues: parsed.fileIssues,
      rows: rows.map(({ rowNumber, input, issues }) => ({ rowNumber, ...(input ? { sku: input.sku } : {}), valid: issues.length === 0, issues })),
      candidates: rows.flatMap((row) => row.input && row.issues.length === 0 ? [{ rowNumber: row.rowNumber, input: row.input }] : []),
    };
  };
  const connectorStagingMappingSchema = {
    type: 'object', additionalProperties: false,
    required: [...connectorProductRequiredFields],
    properties: Object.fromEntries([...connectorProductRequiredFields, ...connectorProductOptionalFields]
      .map((field) => [field, { type: 'string', maxLength: 160 }])),
  } as const;
  const connectorStagingProductContent = async (
    tenantId: string,
    batchId: string,
    mapping: ConnectorProductMapping,
    allowCommitted = false,
  ) => {
    const batch = await connectorRuns(tenantId).getStagingBatch(tenantId, batchId);
    if (!batch) throw new DomainError('CONNECTOR_STAGING_BATCH_NOT_FOUND', 'Staging batch was not found.', 404);
    if (batch.objectType !== 'products') throw new DomainError('CONNECTOR_STAGING_OBJECT_TYPE_UNSUPPORTED', 'Only product staging batches can be imported into the product catalog.', 409);
    if (batch.status !== 'pending_review' && !(allowCommitted && batch.status === 'committed')) {
      throw new DomainError('CONNECTOR_STAGING_BATCH_NOT_PENDING', 'Only a pending staging batch can be previewed or imported.', 409);
    }
    if (batch.issues.length > 0) throw new DomainError('CONNECTOR_STAGING_REQUIRES_REVIEW', 'Resolve the batch-level connector issues before importing.', 409);
    const rows = await connectorRuns(tenantId).listStagingRows(tenantId, batchId);
    if (rows.length === 0 || rows.length > 500 || rows.length !== batch.rowCount) {
      throw new DomainError('CONNECTOR_STAGING_ROW_COUNT_INVALID', 'The staging batch must contain between 1 and 500 complete rows.', 409);
    }
    if (rows.some((row) => row.status !== 'ready' || row.issues.length > 0)) {
      throw new DomainError('CONNECTOR_STAGING_REQUIRES_REVIEW', 'Resolve every connector row issue before importing.', 409);
    }
    return JSON.stringify(rows.map((row) => mapConnectorProductRecord(row.record, mapping)));
  };
  const connectorStagingPreview = async (tenantId: string, batchId: string, mapping: ConnectorProductMapping) => {
    const content = await connectorStagingProductContent(tenantId, batchId, mapping);
    return productImportPreview(tenantId, 'json', content);
  };
  app.post<{ Params: { batchId: string }; Body: Record<string, string> }>('/api/v1/bridge/connector-staging/batches/:batchId/preview', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['batchId'], properties: { batchId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: connectorStagingMappingSchema,
    },
  }, async (request) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    const mapping = normalizeConnectorProductMapping(request.body);
    const preview = await connectorStagingPreview(actor.tenantId, request.params.batchId, mapping);
    const { candidates: _candidates, ...publicPreview } = preview;
    return publicPreview;
  });
  app.post<{ Params: { batchId: string }; Body: Record<string, string> }>('/api/v1/bridge/connector-staging/batches/:batchId/commit', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['batchId'], properties: { batchId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: connectorStagingMappingSchema,
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    const mapping = normalizeConnectorProductMapping(request.body);
    const batch = await connectorRuns(actor.tenantId).getStagingBatch(actor.tenantId, request.params.batchId);
    if (!batch) throw new DomainError('CONNECTOR_STAGING_BATCH_NOT_FOUND', 'Staging batch was not found.', 404);
    const content = await connectorStagingProductContent(actor.tenantId, request.params.batchId, mapping, batch.status === 'committed');
    const parsed = parseProductImport('json', content);
    const inputPreview = await productImportPreview(actor.tenantId, 'json', content);
    if (parsed.fileIssues.length > 0 || parsed.rows.some((row) => row.issues.length > 0 || !row.input)) {
      return reply.code(422).send({ error: {
        code: 'CONNECTOR_STAGING_IMPORT_INVALID',
        message: 'Fix every product mapping issue in the preview before importing.',
        fileIssues: inputPreview.fileIssues,
        rows: inputPreview.rows.filter((row) => !row.valid),
      } });
    }
    if (batch.status !== 'committed' && !inputPreview.valid) {
      return reply.code(422).send({ error: {
        code: 'CONNECTOR_STAGING_IMPORT_INVALID',
        message: 'Fix every catalog conflict in the preview before importing.',
        fileIssues: inputPreview.fileIssues,
        rows: inputPreview.rows.filter((row) => !row.valid),
      } });
    }
    const candidates = batch.status === 'committed'
      ? parsed.rows.map((row) => ({ rowNumber: row.rowNumber, input: row.input! }))
      : inputPreview.candidates;
    let imported: Awaited<ReturnType<typeof catalogRepository.importProducts>>;
    try {
      imported = await catalogRepository.importProducts(
        { tenantId: actor.tenantId, actorId: actor.id },
        `connector.staging.commit:${request.params.batchId}`,
        candidates,
        { batchId: request.params.batchId, mapping },
      );
    } catch (error) {
      if (error instanceof DomainError && error.code === 'PRODUCT_IMPORT_CONFLICT') {
        const current = await connectorStagingPreview(actor.tenantId, request.params.batchId, mapping);
        return reply.code(422).send({ error: {
          code: error.code,
          message: 'The catalog changed after preview. Review the current row issues before importing.',
          rows: current.rows.filter((row) => !row.valid),
        } });
      }
      if (error instanceof Error && error.message === 'CONNECTOR_STAGING_COMMIT_IDEMPOTENCY_CONFLICT') {
        throw new DomainError('CONNECTOR_STAGING_COMMIT_MAPPING_CONFLICT', 'This batch was already imported with a different field mapping.', 409);
      }
      throw error;
    }
    return reply.code(imported.replayed ? 200 : 201).send({
      status: 'committed', imported: imported.result.length, products: imported.result,
      replayed: imported.replayed,
    });
  });
  app.post<{ Body: { format: ProductImportFormat; content: string } }>('/api/v1/bridge/products/import/preview', {
    schema: { body: productImportBodySchema },
  }, async (request) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    const { candidates: _candidates, ...preview } = await productImportPreview(actor.tenantId, request.body.format, request.body.content);
    return preview;
  });
  app.post<{ Body: { format: ProductImportFormat; content: string } }>('/api/v1/bridge/products/import', {
    schema: { body: productImportBodySchema },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    const parsed = parseProductImport(request.body.format, request.body.content);
    const hasInputIssues = parsed.fileIssues.length > 0 || parsed.rows.some((row) => row.issues.length > 0 || !row.input);
    if (hasInputIssues) {
      const preview = await productImportPreview(actor.tenantId, request.body.format, request.body.content);
      return reply.code(422).send({ error: {
        code: 'PRODUCT_IMPORT_INVALID',
        message: 'Fix every file and row issue in the preview before importing.',
        fileIssues: preview.fileIssues,
        rows: preview.rows.filter((row) => !row.valid),
      } });
    }
    let imported: Awaited<ReturnType<typeof catalogRepository.importProducts>>;
    try {
      imported = await catalogRepository.importProducts(
        { tenantId: actor.tenantId, actorId: actor.id },
        idempotencyKey(request),
        parsed.rows.map((row) => ({ rowNumber: row.rowNumber, input: row.input! })),
      );
    } catch (error) {
      if (!(error instanceof DomainError) || error.code !== 'PRODUCT_IMPORT_CONFLICT') throw error;
      const preview = await productImportPreview(actor.tenantId, request.body.format, request.body.content);
      return reply.code(422).send({ error: {
        code: error.code,
        message: 'The catalog changed after preview. Review the current row issues before importing.',
        rows: preview.rows.filter((row) => !row.valid),
      } });
    }
    if (imported.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(imported.replayed ? 200 : 201).send({ imported: imported.result.length, products: imported.result });
  });
}

export function registerConnectorRunRoutes(app: FastifyInstance, connectorRuns: (tenant: string) => ConnectorRunRepository): void {
  app.get('/api/v1/bridge/connector-runs/dead-letters', async (request) => {
    const actor = principalFor(request);
    return connectorRuns(actor.tenantId).listDeadLetters(actor.tenantId);
  });

  app.get('/api/v1/bridge/connector-runs/outcome-unknown', async (request) => {
    const actor = principalFor(request);
    return connectorRuns(actor.tenantId).listUnknownOutcomes(actor.tenantId);
  });

  app.post<{ Params: { runId: string }; Body: { reason: string; confirmedNotApplied?:boolean } }>('/api/v1/bridge/connector-runs/dead-letters/:runId/replay', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['runId'], properties: { runId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 240 }, confirmedNotApplied:{const:true} } },
    },
  }, async (request) => {
    const actor = principalFor(request);
    const reason = request.body.reason.trim();
    if (reason.length < 3) throw new DomainError('CONNECTOR_RUN_REPLAY_REASON_INVALID', 'Provide a replay reason of at least 3 characters.', 400);
    const result = await connectorRuns(actor.tenantId).replayDeadLetter({
      tenantId: actor.tenantId, runId: request.params.runId, actorId: actor.id, reason, replayedAt: isoNow(),
      confirmedNotApplied:request.body.confirmedNotApplied===true,
    });
    if(result.status==='restore_review_required') throw new DomainError('RESTORE_REVIEW_REQUIRED','Verify that the destination did not apply this operation before retrying.',409);
    if (result.status === 'not_found') throw new DomainError('CONNECTOR_RUN_NOT_FOUND', 'Connector run was not found.', 404);
    if (result.status === 'not_dead_lettered') {
      throw new DomainError('CONNECTOR_RUN_NOT_DEAD_LETTERED', 'Only dead-lettered connector runs can be replayed.', 409);
    }
    return { status: 'pending', runId: result.runId, previousAttempts: result.previousAttempts, replayedAt: result.replayedAt };
  });

  app.get('/api/v1/bridge/connector-staging/batches', async (request) => {
    const actor = principalFor(request);
    return connectorRuns(actor.tenantId).listStagingBatches(actor.tenantId);
  });

  app.get<{ Params: { batchId: string } }>('/api/v1/bridge/connector-staging/batches/:batchId/rows', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['batchId'], properties: {
      batchId: { type: 'string', minLength: 1, maxLength: 80 },
    } } },
  }, async (request) => {
    const actor = principalFor(request);
    return connectorRuns(actor.tenantId).listStagingRows(actor.tenantId, request.params.batchId);
  });
}

function productLookupSchema() {
  return { type: 'string', minLength: 1, maxLength: 80 } as const;
}

function dashboardProposalRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  const asksForChange = /\b(create|make|build|design|customi[sz]e|configure|change|update|arrange|rearrange|add|remove|move|resize|replace|clear|set up|erstelle|erstell\w*|mache|mach|baue|bauen|gestalte|konfigurier\w*|aendere|fuege|hinzufuegen|entferne|verschiebe|anordne|anpassen|ersetze|loesche|moechte|will|haette gern)\b/.test(normalized);
  return asksForChange && /\b(dashboard|overview|uebersicht|layout|widgets?|kacheln|startseite)\b/.test(normalized);
}

const AI_WORKFLOW_EVENT_TYPES = [
  'inventory.receipt.post', 'inventory.quality.inspect', 'inventory.quality.release', 'inventory.putaway.complete',
  'inventory.transfer.post', 'inventory.count.submit', 'inventory.count.post', 'inventory.pick.post', 'inventory.shipment.post',
  'orders.create_and_reserve', 'orders.cancel', 'orders.pick.confirm', 'orders.ship', 'orders.return.receive', 'orders.backorders.reserve',
  'procurement.purchase_order.create', 'procurement.purchase_order.update', 'procurement.purchase_order.cancel',
  'procurement.purchase_order.discrepancy.report', 'procurement.purchase_order.discrepancy.resolve', 'procurement.asn.announce',
] as const;

function workflowProposalRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  const asksForChange = /\b(create|make|build|design|configure|set up|automate|erstelle|erstell\w*|mache|mach|baue|bauen|gestalte|konfigurier\w*|automatisier\w*|anlegen|erstelle|moechte|will)\b/.test(normalized);
  return asksForChange && /\b(workflow|automation|automate|automatisierung|automatisier\w*|ablauf)\b/.test(normalized);
}

function internalBarcodeProposalRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  const asksToGenerate = /\b(generate|create|make|erzeug\w*|generier\w*|erstell\w*|anleg\w*)\b/.test(normalized);
  return asksToGenerate && /\b(barcode|strichcode|internal code|squirrel code|interner code|squirrel barcode)\b/.test(normalized);
}

function productCreationProposalRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  if (/\b(barcode|strichcode|ean|gs1|internal code|squirrel code|interner code)\b/.test(normalized)) return false;
  const asksToCreate = /\b(create|add|make|new|neu\w*|erstelle\w*|erzeug\w*|anleg\w*|lege|leg|mach\w*|hinzufueg\w*)\b/.test(normalized);
  return asksToCreate && /\b(product|item|article|produkt|artikel)\b/.test(normalized);
}

function productUpdateProposalRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  if (/\b(barcode|strichcode|ean|gs1|internal code|squirrel code|interner code)\b/.test(normalized)) return false;
  const asksToUpdate = /\b(change|edit|update|rename|modify|adjust|set|setz\w*|aender\w*|bearbeit\w*|aktualisier\w*|umbenenn\w*|anpass\w*)\b/.test(normalized);
  return asksToUpdate && /\b(product|item|article|produkt|artikel)\b/.test(normalized);
}

function userCreateProposalRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  if (/\b(tenant|workspace|mandant|arbeitsbereich)\b/.test(normalized) || /\b(where|how|wo|wie)\b/.test(normalized)) return false;
  const asksToCreate = /\b(create|add|make|invite|register|erstelle\w*|erstell\w*|anleg\w*|lege|leg|hinzufueg\w*|einstell\w*)\b/.test(normalized);
  return asksToCreate && /\b(user|account|employee|staff|nutzer|benutzer|konto|mitarbeiter)\b/.test(normalized);
}

function orderCreateProposalRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  if (/\b(purchase|supplier|einkauf|lieferbestell\w*|where|how|wo|wie)\b/.test(normalized)) return false;
  const asksToCreate = /\b(create|make|place|erstelle\w*|erzeug\w*|anleg\w*|lege|leg|mach\w*|hinzufueg\w*)\b/.test(normalized);
  return asksToCreate && /\b(order|sales order|customer order|auftrag|kundenauftrag)\b/.test(normalized);
}

function exactOrderNumberFromMessage(message: string): string | null {
  const matches = [...message.matchAll(/\bSO-[A-Za-z0-9]{8}\b/gi)];
  return matches.length === 1 ? matches[0]![0]!.toUpperCase() : null;
}

function exactPurchaseOrderNumberFromMessage(message: string): string | null {
  const matches = [...message.matchAll(/\bPO-[A-Za-z0-9]{8}\b/gi)];
  return matches.length === 1 ? matches[0]![0]!.toUpperCase() : null;
}

function exactProductSkuFromMessage(message: string): string | null {
  const matches = [...message.matchAll(/\b(?:sku|artikelnummer|item\s+number)\s*(?:[:#]\s*)?([A-Za-z0-9][A-Za-z0-9._/-]{0,47})\b/gi)]
    .map((match) => match[1]!.toUpperCase());
  return matches.length === 1 ? matches[0]! : null;
}

function orderCancelIntentRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  if (/\bPO-[A-Za-z0-9]{8}\b/i.test(message)) return false;
  if (/\b(where|how|what|what is|what's|why|which|tell me|explain|status|state of|wo|wie|was|warum|welche|erkl[aä]r\w*|wurde|ist|hat|hast|did|has)\b/.test(normalized)) return false;
  if (/\b(?:don't|do not|never|should not|must not|bitte nicht|nicht|niemals)\s+(?:cancel|void|stornier\w*|abbrech\w*|annullier\w*)\b/.test(normalized)
    || /\b(?:cancel|void|stornier\w*|abbrech\w*|annullier\w*)\b.{0,32}\b(?:not|nicht|niemals)\b/.test(normalized)) return false;
  const asksToCancel = /\b(cancel|void|stornier\w*|abbrech\w*|annullier\w*)\b/.test(normalized);
  return asksToCancel;
}

function orderCancelProposalRequested(message: string): boolean {
  return orderCancelIntentRequested(message) && exactOrderNumberFromMessage(message) !== null;
}

function purchaseOrderCreateProposalRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  if (/\b(where|how|what|what is|what's|why|which|tell me|explain|wo|wie|was|warum|welche|erkl[aä]r\w*)\b/.test(normalized)
    || /\b(customer order|sales order|kundenauftrag)\b/.test(normalized)) return false;
  const asksToCreate = /\b(create|make|place|erstelle\w*|erzeug\w*|anleg\w*|lege|leg|mach\w*|hinzufueg\w*|bestell(?:e|en)?)\b/.test(normalized);
  const namesAnOrder = /\b(purchase order|supplier order|order|bestellung\w*|bestellauftrag\w*|auftrag\w*|bestell(?:e|en)?)\b/.test(normalized);
  const namesPurchaseContext = /\b(purchase|supplier|einkauf\w*|lieferbestell\w*|lieferant\w*)\b/.test(normalized);
  return asksToCreate && namesAnOrder && namesPurchaseContext;
}

function purchaseOrderCancelIntentRequested(message: string): boolean {
  const normalized = message.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  if (/\bSO-[A-Za-z0-9]{8}\b/i.test(message)) return false;
  if (/\b(where|how|what|what is|what's|why|which|tell me|explain|status|state of|wo|wie|was|warum|welche|erklaer\w*|wurde|ist|hat|hast|did|has)\b/.test(normalized)) return false;
  if (/\b(?:don't|do not|never|should not|must not|bitte nicht|nicht|niemals)\s+(?:cancel|void|stornier\w*|abbrech\w*|annullier\w*)\b/.test(normalized)
    || /\b(?:cancel|void|stornier\w*|abbrech\w*|annullier\w*)\b.{0,32}\b(?:not|nicht|niemals)\b/.test(normalized)) return false;
  const asksToCancel = /\b(cancel|void|stornier\w*|abbrech\w*|annullier\w*)\b/.test(normalized);
  return asksToCancel;
}

function purchaseOrderCancelProposalRequested(message: string): boolean {
  return purchaseOrderCancelIntentRequested(message) && exactPurchaseOrderNumberFromMessage(message) !== null;
}

function buildDashboardProposalTool(input: {
  modules: ModuleDescriptor[];
  expectedVersion: number;
  validateLayout: (value: unknown) => DashboardLayout;
  assertEnabled: (layout: DashboardLayout) => void;
}): BrainProposalTool | undefined {
  if (input.modules.length === 0) return undefined;
  const moduleIds = input.modules.map((module) => module.moduleId);
  return {
    definition: {
      name: 'dashboard.propose_layout',
      description: `Create only an unsaved dashboard layout proposal. Use only these enabled visual module IDs: ${moduleIds.join(', ')}. Module configs are fixed to their validated defaults. This tool cannot save or publish anything.`,
      parameters: {
        type: 'object', additionalProperties: false, required: ['widgets'],
        properties: {
          widgets: {
            type: 'array', maxItems: 12,
            items: {
              type: 'object', additionalProperties: false, required: ['moduleId', 'x', 'y', 'width', 'height'],
              properties: {
                moduleId: { type: 'string', enum: moduleIds },
                x: { type: 'integer', minimum: 0, maximum: 11 },
                y: { type: 'integer', minimum: 0, maximum: 143 },
                width: { type: 'integer', minimum: 1, maximum: 12 },
                height: { type: 'integer', minimum: 1, maximum: 12 },
              },
            },
          },
        },
      },
    },
    permission: 'dashboard.manage',
    kind: 'dashboard.layout',
    create: (args): BrainProposal => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      if (!request || Object.keys(request).length !== 1 || !Array.isArray(request.widgets) || request.widgets.length > 12) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid dashboard layout arguments.', 422);
      }
      const widgets = request.widgets.map((value) => {
        const proposed = value !== null && typeof value === 'object' && !Array.isArray(value)
          ? value as Record<string, unknown> : null;
        const allowed = ['moduleId', 'x', 'y', 'width', 'height'];
        if (!proposed || Object.keys(proposed).length !== allowed.length || Object.keys(proposed).some((key) => !allowed.includes(key))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an unsupported dashboard widget.', 422);
        }
        const moduleId = typeof proposed.moduleId === 'string' ? proposed.moduleId : '';
        const module = input.modules.find((candidate) => candidate.moduleId === moduleId);
        if (!module?.renderer) throw new DomainError('AI_TOOL_NOT_ALLOWED', 'The assistant proposed a dashboard module that is unavailable.', 403);
        return {
          instanceId: `brain-${randomUUID()}`,
          moduleId,
          x: proposed.x as number,
          y: proposed.y as number,
          width: proposed.width as number,
          height: proposed.height as number,
          config: structuredClone(module.renderer.config),
        };
      });
      const layout = input.validateLayout({ schemaVersion: 2, pageId: 'overview', widgets });
      input.assertEnabled(layout);
      return { kind: 'dashboard.layout', expectedVersion: input.expectedVersion, layout };
    },
  };
}

function buildWorkflowProposalTool(): BrainProposalTool {
  const stepSchema = {
    oneOf: [
      {
        type: 'object', additionalProperties: false, required: ['kind', 'field', 'operator', 'value'],
        properties: {
          kind: { const: 'condition' },
          field: { type: 'string', minLength: 1, maxLength: 200 },
          operator: { type: 'string', enum: ['equals', 'not_equals', 'greater_than', 'greater_or_equal', 'less_than', 'less_or_equal', 'contains'] },
          value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }] },
        },
      },
      {
        type: 'object', additionalProperties: false, required: ['kind', 'severity', 'title', 'message'],
        properties: {
          kind: { const: 'notification' },
          severity: { type: 'string', enum: ['info', 'notice', 'warning', 'critical'] },
          title: { type: 'string', minLength: 1, maxLength: 120 },
          message: { type: 'string', minLength: 1, maxLength: 2_000 },
        },
      },
    ],
  };
  return {
    definition: {
      name: 'workflow.propose_definition',
      description: `Create only an unsaved, inactive workflow proposal. Choose one event trigger from this allowlist: ${AI_WORKFLOW_EVENT_TYPES.join(', ')}. Use 1–3 condition/notification steps only. Do not propose approval, external email, inventory changes, schedules or executable code.`,
      parameters: {
        type: 'object', additionalProperties: false, required: ['name', 'eventType', 'steps'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 120 },
          eventType: { type: 'string', enum: [...AI_WORKFLOW_EVENT_TYPES] },
          steps: { type: 'array', minItems: 1, maxItems: 3, items: stepSchema },
        },
      },
    },
    permission: 'workflow.manage',
    kind: 'workflow.definition',
    create: (args): BrainProposal => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      if (!request || Object.keys(request).length !== 3 || !['name', 'eventType', 'steps'].every((key) => key in request)) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid workflow arguments.', 422);
      }
      if (typeof request.eventType !== 'string' || !AI_WORKFLOW_EVENT_TYPES.includes(request.eventType as typeof AI_WORKFLOW_EVENT_TYPES[number])) {
        throw new DomainError('AI_TOOL_NOT_ALLOWED', 'The assistant proposed an unsupported workflow trigger.', 403);
      }
      if (!Array.isArray(request.steps) || request.steps.length < 1 || request.steps.length > 3) {
        throw new DomainError('AI_PLAN_LIMIT', 'An AI workflow proposal must contain between one and three steps.', 422);
      }
      const steps = request.steps.map((value, index) => {
        const step = value !== null && typeof value === 'object' && !Array.isArray(value)
          ? value as Record<string, unknown> : null;
        if (!step || typeof step.kind !== 'string') {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid workflow step.', 422);
        }
        if (step.kind === 'condition') {
          const allowed = ['kind', 'field', 'operator', 'value'];
          if (Object.keys(step).length !== allowed.length || Object.keys(step).some((key) => !allowed.includes(key))) {
            throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an unsupported workflow condition.', 422);
          }
          return { ...step, id: `step-${index + 1}` };
        }
        if (step.kind === 'notification') {
          const allowed = ['kind', 'severity', 'title', 'message'];
          if (Object.keys(step).length !== allowed.length || Object.keys(step).some((key) => !allowed.includes(key))) {
            throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an unsupported workflow notification.', 422);
          }
          return { ...step, id: `step-${index + 1}` };
        }
        throw new DomainError('AI_TOOL_NOT_ALLOWED', 'AI workflow proposals support conditions and in-app notifications only.', 403);
      });
      const definition = parseWorkflowDefinitionInput({
        schemaVersion: 1,
        id: `brain-${randomUUID()}`,
        name: request.name,
        trigger: { eventType: request.eventType },
        steps,
      });
      return { kind: 'workflow.definition', definition };
    },
  };
}

function buildInternalBarcodeProposalTool(input: {
  catalog: CatalogRepository;
  expectedSku: string;
}): BrainProposalTool {
  return {
    definition: {
      name: 'product.propose_internal_barcode',
      description: 'Prepare only an unsaved Squirrel internal Code 39 label for the exact product SKU supplied by the user. The server generates the code. Never invent or change a manufacturer barcode, EAN or GS1 identifier. Saving requires an explicit human confirmation.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['sku'],
        properties: { sku: { type: 'string', minLength: 1, maxLength: 48, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$' } },
      },
    },
    permission: 'catalog.manage',
    kind: 'catalog.internal_barcode',
    create: async (args, actor): Promise<BrainProposal> => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      if (!request || Object.keys(request).length !== 1 || typeof request.sku !== 'string' || !request.sku.trim()) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid product barcode arguments.', 422);
      }
      const sku = request.sku.trim().toUpperCase();
      if (sku !== input.expectedSku) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant must use the exact SKU supplied or selected by the user.', 422);
      }
      const product = await input.catalog.getProductBySku(actor.tenantId, sku);
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'No active product matches that exact SKU.', 404);
      if (product.internalBarcode) throw new DomainError('PRODUCT_INTERNAL_BARCODE_EXISTS', 'This product already has a Squirrel internal barcode.', 409);

      let internalBarcode = '';
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate = `SQ-${randomBytes(8).toString('hex').toUpperCase()}`;
        if (!await input.catalog.internalBarcodeExists(actor.tenantId, candidate)) { internalBarcode = candidate; break; }
      }
      if (!internalBarcode) throw new DomainError('INTERNAL_BARCODE_GENERATION_FAILED', 'Could not generate a unique internal barcode. Try again.', 503);
      return {
        kind: 'catalog.internal_barcode', productId: product.id, sku: product.sku, productName: product.name,
        expectedVersion: product.version, currentInternalBarcode: null, internalBarcode,
      };
    },
  };
}

function buildProductCreateProposalTool(input: { catalog: CatalogRepository }): BrainProposalTool {
  return {
    definition: {
      name: 'product.propose_create',
      description: 'Prepare only an unsaved product draft. Always include all five required fields: sku, name (the product title), category, uom, reorderPoint. Use SKU, name, category, unit, reorder point, safety stock, optional maximum stock, rotation policy and tags explicitly supplied by the user; never invent missing values. Omit safetyStock when it was not specified (it defaults to 0) and omit maxStock unless the user supplied one. Maximum stock must be at least reorder point plus safety stock. Tracking mode defaults to lot and rotation policy defaults to FEFO; show these values in the preview. The user must explicitly review and save the draft through Squirrel.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['sku', 'name', 'category', 'uom', 'reorderPoint'],
        properties: {
          sku: { type: 'string', minLength: 1, maxLength: 48, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$' },
          name: { type: 'string', description: 'Required product title copied exactly from the user.', minLength: 1, maxLength: 120 },
          category: { type: 'string', minLength: 1, maxLength: 80 },
          uom: { type: 'string', minLength: 1, maxLength: 16, pattern: '^[A-Za-z0-9._-]+$' },
          reorderPoint: { type: 'string', minLength: 1, maxLength: 32, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
          safetyStock: { type: 'string', minLength: 1, maxLength: 32, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
          maxStock: { type: 'string', minLength: 1, maxLength: 32, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
          rotationPolicy: { type: 'string', enum: ['fefo', 'fifo', 'lifo'] },
          tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 40 } },
          trackingMode: { type: 'string', enum: ['none', 'lot', 'serial'] },
        },
      },
    },
    permission: 'catalog.manage',
    kind: 'catalog.product_create',
    create: async (args, actor): Promise<BrainProposal> => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      const allowedKeys = ['sku', 'name', 'category', 'uom', 'reorderPoint', 'safetyStock', 'maxStock', 'rotationPolicy', 'tags', 'trackingMode'];
      if (!request || Object.keys(request).length < 5 || Object.keys(request).some((key) => !allowedKeys.includes(key))) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid product fields.', 422);
      }
      const sku = typeof request.sku === 'string' ? request.sku.trim().toUpperCase() : '';
      const name = typeof request.name === 'string' ? request.name.trim() : '';
      const category = typeof request.category === 'string' ? request.category.trim() : '';
      const uom = typeof request.uom === 'string' ? request.uom.trim() : '';
      const reorderPointInput = typeof request.reorderPoint === 'string' ? request.reorderPoint.trim() : '';
      const safetyStockInput = request.safetyStock === undefined ? '0' : typeof request.safetyStock === 'string' ? request.safetyStock.trim() : '';
      const maxStockInput = request.maxStock === undefined ? null : typeof request.maxStock === 'string' ? request.maxStock.trim() : request.maxStock === null ? null : '';
      if (!/^[A-Z0-9][A-Z0-9._/-]{0,47}$/.test(sku) || !name || name.length > 120 || !category || category.length > 80
        || !/^[A-Za-z0-9._-]{1,16}$/.test(uom) || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(reorderPointInput) || reorderPointInput.length > 32
        || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(safetyStockInput) || safetyStockInput.length > 32
        || (maxStockInput !== null && (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(maxStockInput) || maxStockInput.length > 32))) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid product values.', 422);
      }
      const trackingMode = request.trackingMode === undefined ? 'lot' : request.trackingMode;
      if (!['none', 'lot', 'serial'].includes(String(trackingMode))) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid product tracking mode.', 422);
      }
      const rotationPolicy = request.rotationPolicy === undefined ? 'fefo' : request.rotationPolicy;
      if (!['fefo', 'fifo', 'lifo'].includes(String(rotationPolicy))) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid rotation policy.', 422);
      }
      let reorderPoint: string;
      let safetyStock: string;
      let maxStock: string | null;
      try {
        const parsed = parseStockTarget(reorderPointInput, safetyStockInput, maxStockInput);
        reorderPoint = formatQuantity(parsed.reorderPointMilli);
        safetyStock = formatQuantity(parsed.safetyStockMilli);
        maxStock = parsed.maxStockMilli === null ? null : formatQuantity(parsed.maxStockMilli);
      }
      catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid reorder point.', 422); }
      let tags: string[] | undefined;
      if (Object.hasOwn(request, 'tags')) {
        try { tags = normalizeProductTags(request.tags); }
        catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid product tags.', 422); }
      }
      if (await input.catalog.productSkuExists(actor.tenantId, sku)) {
        throw new DomainError('SKU_TAKEN', 'That SKU is already in use.', 409);
      }
      return { kind: 'catalog.product_create', sku, name, category, uom, reorderPoint, safetyStock, ...(maxStock === null ? {} : { maxStock }), trackingMode: trackingMode as 'none' | 'lot' | 'serial', rotationPolicy: rotationPolicy as 'fefo' | 'fifo' | 'lifo', ...(tags === undefined ? {} : { tags }) };
    },
  };
}

function buildProductUpdateProposalTool(input: { catalog: CatalogRepository; expectedSku: string }): BrainProposalTool {
  return {
    definition: {
      name: 'product.propose_update',
      description: 'Prepare only an unsaved update for an exact product SKU. Include only explicitly requested replacement values for name, category, tags, reorder point, safety stock, maximum stock or lot rotation policy. Set maxStock to null to remove an existing maximum. Maximum stock must be at least reorder point plus safety stock. Show current and proposed values; the user must review and save through Squirrel.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['sku'],
        properties: {
          sku: { type: 'string', minLength: 1, maxLength: 48, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$' },
          name: { type: 'string', minLength: 1, maxLength: 120 },
          category: { type: 'string', minLength: 1, maxLength: 80 },
          tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 40 } },
          reorderPoint: { type: 'string', minLength: 1, maxLength: 32, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
          safetyStock: { type: 'string', minLength: 1, maxLength: 32, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
          maxStock: { anyOf: [
            { type: 'string', minLength: 1, maxLength: 32, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
            { type: 'null' },
          ] },
          rotationPolicy: { type: 'string', enum: ['fefo', 'fifo', 'lifo'] },
        },
      },
    },
    permission: 'catalog.manage',
    kind: 'catalog.product_update',
    create: async (args, actor): Promise<BrainProposal> => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      const allowedKeys = ['sku', 'name', 'category', 'tags', 'reorderPoint', 'safetyStock', 'maxStock', 'rotationPolicy'];
      if (!request || Object.keys(request).length < 2 || Object.keys(request).some((key) => !allowedKeys.includes(key))) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid product update fields.', 422);
      }
      const sku = typeof request.sku === 'string' ? request.sku.trim().toUpperCase() : '';
      if (!/^[A-Z0-9][A-Z0-9._/-]{0,47}$/.test(sku)) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid product SKU.', 422);
      }
      if (sku !== input.expectedSku) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant must use the exact SKU supplied or selected by the user.', 422);
      }

      const requested: { name?: string; category?: string; tags?: string[]; reorderPoint?: string; safetyStock?: string; maxStock?: string | null; rotationPolicy?: 'fefo' | 'fifo' | 'lifo' } = {};
      if (Object.hasOwn(request, 'name')) {
        const name = typeof request.name === 'string' ? request.name.trim() : '';
        if (!name || name.length > 120) throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid product name.', 422);
        requested.name = name;
      }
      if (Object.hasOwn(request, 'category')) {
        const category = typeof request.category === 'string' ? request.category.trim() : '';
        if (!category || category.length > 80) throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid product category.', 422);
        requested.category = category;
      }
      if (Object.hasOwn(request, 'tags')) {
        try { requested.tags = normalizeProductTags(request.tags); }
        catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid product tags.', 422); }
      }
      if (Object.hasOwn(request, 'reorderPoint')) {
        const value = typeof request.reorderPoint === 'string' ? request.reorderPoint.trim() : '';
        if (!/^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$/.test(value) || value.length > 32) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid reorder point.', 422);
        }
        try { requested.reorderPoint = formatQuantity(parseQuantity(value, { allowZero: true })); }
        catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid reorder point.', 422); }
      }
      if (Object.hasOwn(request, 'safetyStock')) {
        const value = typeof request.safetyStock === 'string' ? request.safetyStock.trim() : '';
        if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(value) || value.length > 32) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid safety stock.', 422);
        }
        try { requested.safetyStock = formatQuantity(parseStockTarget('0', value).safetyStockMilli); }
        catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid safety stock.', 422); }
      }
      if (Object.hasOwn(request, 'maxStock')) {
        if (request.maxStock === null) requested.maxStock = null;
        else {
          const value = typeof request.maxStock === 'string' ? request.maxStock.trim() : '';
          if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(value) || value.length > 32) {
            throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid maximum stock.', 422);
          }
          try { requested.maxStock = formatQuantity(parseStockTarget('0', '0', value).maxStockMilli ?? 0); }
          catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid maximum stock.', 422); }
        }
      }
      if (Object.hasOwn(request, 'rotationPolicy')) {
        const value = request.rotationPolicy;
        if (value !== 'fefo' && value !== 'fifo' && value !== 'lifo') throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid rotation policy.', 422);
        requested.rotationPolicy = value;
      }

      const product = await input.catalog.getProductBySku(actor.tenantId, sku);
      if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'No active product matches that exact SKU.', 404);
      const changes: { name?: string; category?: string; tags?: string[]; reorderPoint?: string; safetyStock?: string; maxStock?: string | null; rotationPolicy?: 'fefo' | 'fifo' | 'lifo' } = {};
      if (requested.name !== undefined && requested.name !== product.name) changes.name = requested.name;
      if (requested.category !== undefined && requested.category !== product.category) changes.category = requested.category;
      if (requested.tags !== undefined && JSON.stringify(requested.tags) !== JSON.stringify(product.tags)) changes.tags = requested.tags;
      if (requested.reorderPoint !== undefined && requested.reorderPoint !== product.reorderPoint) changes.reorderPoint = requested.reorderPoint;
      if (requested.safetyStock !== undefined && requested.safetyStock !== product.safetyStock) changes.safetyStock = requested.safetyStock;
      if (Object.hasOwn(request, 'maxStock') && requested.maxStock !== product.maxStock) changes.maxStock = requested.maxStock ?? null;
      if (requested.rotationPolicy !== undefined && requested.rotationPolicy !== product.rotationPolicy) changes.rotationPolicy = requested.rotationPolicy;
      try {
        parseStockTarget(changes.reorderPoint ?? product.reorderPoint, changes.safetyStock ?? product.safetyStock,
          Object.hasOwn(changes, 'maxStock') ? changes.maxStock ?? null : product.maxStock);
      } catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The combined reorder point and safety stock are too large.', 422); }
      if (Object.keys(changes).length === 0) {
        throw new DomainError('NO_PRODUCT_CHANGE', 'The requested product values already match the catalog.', 409);
      }
      return {
        kind: 'catalog.product_update', productId: product.id, sku: product.sku, expectedVersion: product.version,
        current: { name: product.name, category: product.category, reorderPoint: product.reorderPoint, safetyStock: product.safetyStock, ...(product.maxStock === null ? {} : { maxStock: product.maxStock }), rotationPolicy: product.rotationPolicy, ...(changes.tags === undefined ? {} : { tags: product.tags }) }, changes,
      };
    },
  };
}

function buildUserCreateProposalTool(input: { auth: AuthRepository; catalog: CatalogRepository }): BrainProposalTool {
  return {
    definition: {
      name: 'users.propose_create',
      description: 'Prepare only an unsaved user-account draft. Use the exact username, display name, role and warehouse codes supplied by the user. Warehouse codes must match exactly. This tool does not accept a password. An administrator enters the initial password locally only after reviewing the proposal and explicitly confirms creation.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['username', 'displayName', 'role', 'warehouseGrants'],
        properties: {
          username: { type: 'string', minLength: 3, maxLength: 48, pattern: '^[A-Za-z0-9._-]{3,48}$' },
          displayName: { type: 'string', minLength: 1, maxLength: 120 },
          role: { type: 'string', enum: ['admin', 'warehouse_manager', 'operator', 'viewer'] },
          warehouseGrants: {
            type: 'array', maxItems: 100,
            items: { type: 'object', additionalProperties: false, required: ['warehouseCode', 'accessLevel'], properties: {
              warehouseCode: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$' },
              accessLevel: { type: 'string', enum: ['view', 'edit'] },
            } },
          },
        },
      },
    },
    permission: 'users.manage',
    kind: 'users.create',
    create: async (args, actor): Promise<BrainProposal> => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      const allowedKeys = ['username', 'displayName', 'role', 'warehouseGrants'];
      if (!request || Object.keys(request).length !== allowedKeys.length || Object.keys(request).some((key) => !allowedKeys.includes(key))) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid user fields.', 422);
      }
      const username = typeof request.username === 'string' ? request.username.trim().toLowerCase() : '';
      const displayName = typeof request.displayName === 'string' ? request.displayName.trim() : '';
      const roleValues = ['admin', 'warehouse_manager', 'operator', 'viewer'] as const;
      if (!/^[a-z0-9._-]{3,48}$/.test(username) || !displayName || displayName.length > 120
        || typeof request.role !== 'string' || !roleValues.includes(request.role as typeof roleValues[number])) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid user values.', 422);
      }
      if (!Array.isArray(request.warehouseGrants) || request.warehouseGrants.length > 100) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid warehouse access.', 422);
      }
      if (await input.auth.findUserByUsername(actor.tenantId, username)) {
        throw new DomainError('USERNAME_TAKEN', 'That username is already in use.', 409);
      }

      const warehouses = await input.catalog.listWarehouses(actor.tenantId);
      const warehousesByCode = new Map(warehouses.map((warehouse) => [warehouse.code, warehouse]));
      const usedCodes = new Set<string>();
      const normalizedGrants: Array<{ warehouseId: string; warehouseCode: string; warehouseName: string; accessLevel: 'view' | 'edit' }> = [];
      for (const grant of request.warehouseGrants) {
        if (grant === null || typeof grant !== 'object' || Array.isArray(grant)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid warehouse access.', 422);
        }
        const values = grant as Record<string, unknown>;
        if (Object.keys(values).length !== 2 || Object.keys(values).some((key) => !['warehouseCode', 'accessLevel'].includes(key))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed unsupported warehouse access fields.', 422);
        }
        const warehouseCode = typeof values.warehouseCode === 'string' ? values.warehouseCode.trim() : '';
        const accessLevel = values.accessLevel;
        if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$/.test(warehouseCode) || (accessLevel !== 'view' && accessLevel !== 'edit')
          || usedCodes.has(warehouseCode)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid or duplicate warehouse access.', 422);
        }
        const warehouse = warehousesByCode.get(warehouseCode);
        if (!warehouse) throw new DomainError('WAREHOUSE_NOT_FOUND', 'A proposed warehouse code does not match this workspace.', 404);
        usedCodes.add(warehouseCode);
        normalizedGrants.push({
          warehouseId: warehouse.id, warehouseCode: warehouse.code, warehouseName: warehouse.name,
          accessLevel,
        });
      }
      return {
        kind: 'users.create', username, displayName, role: request.role as AuthPrincipal['role'],
        warehouseGrants: normalizedGrants,
      };
    },
  };
}

function buildOrderCreateProposalTool(input: { catalog: CatalogRepository; customers: CustomerRepository; warehouseAccess: WarehouseAccessRepository }): BrainProposalTool {
  return {
    definition: {
      name: 'orders.propose_create',
      description: 'Prepare only an unsaved customer-order draft. Use the exact name of an existing active customer, the exact warehouse code and exact active product SKUs supplied by the user. Include 1 to 20 unique SKU lines and explicit positive quantities. Do not create customers or allow backorders. Stock is not reserved until a user reviews and explicitly confirms the proposal through Squirrel.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['customerName', 'warehouseCode', 'lines'],
        properties: {
          customerName: { type: 'string', minLength: 2, maxLength: 160 },
          warehouseCode: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$' },
          lines: { type: 'array', minItems: 1, maxItems: 20, items: {
            type: 'object', additionalProperties: false, required: ['sku', 'quantity'], properties: {
              sku: { type: 'string', minLength: 1, maxLength: 48, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$' },
              quantity: quantitySchema,
            },
          } },
        },
      },
    },
    permission: 'orders.write',
    kind: 'orders.create',
    create: async (args, actor): Promise<BrainProposal> => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      const allowedKeys = ['customerName', 'warehouseCode', 'lines'];
      if (!request || Object.keys(request).length !== allowedKeys.length || Object.keys(request).some((key) => !allowedKeys.includes(key))) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid order fields.', 422);
      }
      const customerName = typeof request.customerName === 'string' ? request.customerName.trim().replace(/\s+/g, ' ') : '';
      const warehouseCode = typeof request.warehouseCode === 'string' ? request.warehouseCode.trim() : '';
      if (customerName.length < 2 || customerName.length > 160
        || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$/.test(warehouseCode)) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid order values.', 422);
      }
      if (!Array.isArray(request.lines) || request.lines.length < 1 || request.lines.length > 20) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'An order proposal must contain between one and twenty lines.', 422);
      }

      const warehouses = await input.catalog.listWarehouses(actor.tenantId);
      const warehouse = warehouses.find((candidate) => candidate.code === warehouseCode);
      if (!warehouse) throw new DomainError('WAREHOUSE_NOT_FOUND', 'No warehouse matches that exact code in this workspace.', 404);
      await input.warehouseAccess.requireWarehouseAccess(actor, warehouse.id, 'edit');
      const shippingLocation = (await input.catalog.listLocations(actor.tenantId))
        .find((location) => location.warehouseId === warehouse.id && location.kind === 'shipping');
      if (!shippingLocation) throw new DomainError('WAREHOUSE_SHIPPING_LOCATION_REQUIRED', 'This warehouse needs an active shipping location before an order can be created.', 409);

      const customer = await input.customers.findCustomerByExactName(actor.tenantId, customerName);
      if (!customer) throw new DomainError('CUSTOMER_NOT_FOUND', 'An order proposal can use only an existing customer with that exact name.', 404);
      if (!customer.active) throw new DomainError('CUSTOMER_INACTIVE', 'This customer is inactive and cannot receive new orders.', 409);

      const seenSkus = new Set<string>();
      const lines: Array<{ sku: string; productName: string; uom: string; quantity: string }> = [];
      for (const value of request.lines) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid order line.', 422);
        }
        const line = value as Record<string, unknown>;
        if (Object.keys(line).length !== 2 || Object.keys(line).some((key) => !['sku', 'quantity'].includes(key))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed unsupported order line fields.', 422);
        }
        const sku = typeof line.sku === 'string' ? line.sku.trim().toUpperCase() : '';
        const quantityValue = typeof line.quantity === 'string' ? line.quantity.trim() : '';
        if (!/^[A-Z0-9][A-Z0-9._/-]{0,47}$/.test(sku) || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(quantityValue)
          || quantityValue.length > 32 || seenSkus.has(sku)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid or duplicate SKU or quantity.', 422);
        }
        let quantity: string;
        try { quantity = formatQuantity(parseQuantity(quantityValue)); }
        catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'Order quantities must be positive valid decimal values.', 422); }
        const product = await input.catalog.getProductBySku(actor.tenantId, sku);
        if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'No active product matches that exact SKU.', 404);
        seenSkus.add(sku);
        lines.push({ sku: product.sku, productName: product.name, uom: product.uom, quantity });
      }
      return {
        kind: 'orders.create', customerId: customer.id, customerName: customer.name,
        warehouseId: warehouse.id, warehouseCode: warehouse.code, warehouseName: warehouse.name, lines,
      };
    },
  };
}

function buildOrderCancelProposalTool(input: { inventoryReadRepository: InventoryReadRepository; expectedOrderNumber: string; warehouseAccess: WarehouseAccessRepository }): BrainProposalTool {
  return {
    definition: {
      name: 'orders.propose_cancel',
      description: 'Prepare only an unsaved cancellation preview for the exact Squirrel order number supplied by the user. Do not select or guess an order. Only open reserved orders with no picked or shipped stock can be cancelled. Confirmation releases active stock reservations through the normal idempotent order command.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['orderNumber'],
        properties: { orderNumber: { type: 'string', pattern: '^SO-[A-Za-z0-9]{8}$', minLength: 11, maxLength: 11 } },
      },
    },
    permission: 'orders.write',
    kind: 'orders.cancel',
    create: async (args, actor): Promise<BrainProposal> => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      if (!request || Object.keys(request).length !== 1 || typeof request.orderNumber !== 'string'
        || !/^SO-[A-Za-z0-9]{8}$/.test(request.orderNumber.trim())
        || request.orderNumber.trim().toUpperCase() !== input.expectedOrderNumber) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant must use the exact Squirrel order number supplied by the user.', 422);
      }
      const orderNumber = request.orderNumber.trim().toUpperCase();
      const order = (await input.inventoryReadRepository.listOrders(actor.tenantId, orderNumber))[0];
      if (!order) throw new DomainError('ORDER_NOT_FOUND', 'No order matches that exact number in this workspace.', 404);
      await input.warehouseAccess.requireWarehouseAccess(actor, String(order.warehouseId), 'edit');
      const lines = Array.isArray(order.lines) ? order.lines as Row[] : [];
      if (lines.some((line) => Number(line.shipped ?? 0) > 0)) {
        throw new DomainError('ORDER_HAS_SHIPPED_STOCK', 'An order with shipped goods needs a return or compensation workflow.', 409);
      }
      if (lines.some((line) => Number(line.picked ?? 0) > 0)) {
        throw new DomainError('ORDER_HAS_PICKED_STOCK', 'Picked stock must be shipped or returned to storage before this order can be cancelled.', 409);
      }
      if (String(order.status) !== 'reserved') {
        throw new DomainError('ORDER_NOT_CANCELLABLE', 'Only an open, unfulfilled order can be cancelled.', 409);
      }
      if (lines.length < 1) throw new DomainError('ORDER_NOT_CANCELLABLE', 'This order has no cancellable lines.', 409);
      return {
        kind: 'orders.cancel', orderId: String(order.id), orderNumber: String(order.orderNumber),
        customerName: String(order.customerName), warehouseId: String(order.warehouseId),
        warehouseCode: String(order.warehouseCode), warehouseName: String(order.warehouseName),
        lines: lines.map((line) => ({
          sku: String(line.sku), productName: String(line.name), uom: String(line.uom),
          ordered: String(line.requested), reserved: String(line.reserved),
        })),
      };
    },
  };
}

function buildOrderStatusTool(input: { inventoryReadRepository: InventoryReadRepository; expectedOrderNumber: string; warehouseAccess: WarehouseAccessRepository }): BrainReadTool {
  return {
    definition: {
      name: 'orders.status',
      description: 'Read the status and quantities for the exact Squirrel order number supplied in the user message. The order must be in a warehouse the user can view. This tool never changes the order. Lies Status und Mengen zur exakten Squirrel-Auftragsnummer aus der Nutzerfrage, nur wenn das Lager sichtbar ist; es ändert nichts am Auftrag.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['orderNumber'],
        properties: { orderNumber: { type: 'string', pattern: '^SO-[A-Za-z0-9]{8}$', minLength: 11, maxLength: 11 } },
      },
    },
    keywords: [
      'order status', 'order status for', 'status of order', 'status for order', 'sales order status',
      'customer order status', 'order details', 'order so', 'so', 'auftrag status', 'status von auftrag',
      'status des auftrags', 'auftragsstatus', 'kundenauftrag status', 'auftrag so',
    ],
    permission: 'orders.read',
    validateArguments: (value) => {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid order-status arguments.', 422);
      }
      const request = value as Record<string, unknown>;
      if (Object.keys(request).length !== 1 || typeof request.orderNumber !== 'string'
        || !/^SO-[A-Za-z0-9]{8}$/.test(request.orderNumber.trim())
        || request.orderNumber.trim().toUpperCase() !== input.expectedOrderNumber) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant must use the exact Squirrel order number supplied by the user.', 422);
      }
      return { orderNumber: input.expectedOrderNumber };
    },
    execute: async (_args, actor) => {
      const allowedWarehouses = await input.warehouseAccess.accessibleWarehouseIds(actor, 'view');
      if (allowedWarehouses.size === 0) return { matchedOrders: 0, order: null };
      const order = (await input.inventoryReadRepository.listOrders(
        actor.tenantId, input.expectedOrderNumber, [...allowedWarehouses],
      ))[0];
      if (!order) return { matchedOrders: 0, order: null };
      const safeLabel = (value: string, maximumLength: number) => value.replace(/["\\\u0000-\u001f]/g, ' ').trim().slice(0, maximumLength);
      return {
        matchedOrders: 1,
        order: {
          orderNumber: safeLabel(String(order.orderNumber), 11),
          status: String(order.status),
          warehouse: safeLabel(String(order.warehouseCode), 32),
          createdAt: String(order.createdAt).slice(0, 24),
          shippedAt: typeof order.shippedAt === 'string' ? order.shippedAt.slice(0, 24) : null,
          lines: (order.lines as Row[]).slice(0, 8).map((line) => ({
            sku: safeLabel(String(line.sku), 48),
            product: safeLabel(String(line.name), 32),
            requested: String(line.requested).slice(0, 16),
            reserved: String(line.reserved).slice(0, 16),
            backordered: String(line.backordered).slice(0, 16),
            picked: String(line.picked).slice(0, 16),
            shipped: String(line.shipped).slice(0, 16),
          })),
          hasMoreLines: (order.lines as Row[]).length > 8,
        },
      };
    },
  };
}

function buildPurchaseOrderCreateProposalTool(input: {
  catalog: CatalogRepository;
  procurement: ProcurementRepository;
  warehouseAccess: WarehouseAccessRepository;
}): BrainProposalTool {
  return {
    definition: {
      name: 'procurement.propose_purchase_order',
      description: 'Prepare only an unsaved purchase-order draft. Use the exact name of an existing active supplier, the exact editable warehouse code and exact active product SKUs supplied by the user. Include 1 to 50 unique SKU lines and explicit positive quantities. Include an expected date only when the user explicitly gives one. Do not create suppliers, send email or receive stock. The user must review and explicitly confirm the draft through Squirrel.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['supplierName', 'warehouseCode', 'lines'],
        properties: {
          supplierName: { type: 'string', minLength: 2, maxLength: 160 },
          warehouseCode: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$' },
          expectedDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          lines: { type: 'array', minItems: 1, maxItems: 50, items: {
            type: 'object', additionalProperties: false, required: ['sku', 'quantity'], properties: {
              sku: { type: 'string', minLength: 1, maxLength: 48, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$' },
              quantity: quantitySchema,
            },
          } },
        },
      },
    },
    permission: 'procurement.manage',
    kind: 'procurement.purchase_order.create',
    create: async (args, actor): Promise<BrainProposal> => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      const allowedKeys = ['supplierName', 'warehouseCode', 'expectedDate', 'lines'];
      if (!request || Object.keys(request).some((key) => !allowedKeys.includes(key))
        || !['supplierName', 'warehouseCode', 'lines'].every((key) => key in request)) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid purchase-order fields.', 422);
      }
      const supplierName = typeof request.supplierName === 'string'
        ? request.supplierName.trim().replace(/\s+/g, ' ') : '';
      const warehouseCode = typeof request.warehouseCode === 'string' ? request.warehouseCode.trim() : '';
      if (supplierName.length < 2 || supplierName.length > 160
        || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$/.test(warehouseCode)) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid purchase-order values.', 422);
      }
      let expectedDate: string | null = null;
      if (request.expectedDate !== undefined) {
        if (typeof request.expectedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(request.expectedDate)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid expected date.', 422);
        }
        const parsed = new Date(`${request.expectedDate}T00:00:00.000Z`);
        if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== request.expectedDate) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid expected date.', 422);
        }
        expectedDate = request.expectedDate;
      }
      if (!Array.isArray(request.lines) || request.lines.length < 1 || request.lines.length > 50) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'A purchase-order proposal must contain between one and fifty lines.', 422);
      }

      const supplierKey = supplierName.normalize('NFKC').toLocaleLowerCase('en');
      const suppliers = await input.procurement.listSuppliers(actor.tenantId);
      const supplier = suppliers.find((candidate) => candidate.name.normalize('NFKC').toLocaleLowerCase('en') === supplierKey);
      if (!supplier) throw new DomainError('SUPPLIER_NOT_FOUND', 'No active supplier matches that exact name in this workspace.', 404);

      const warehouse = (await input.catalog.listWarehouses(actor.tenantId)).find((candidate) => candidate.code === warehouseCode);
      if (!warehouse) throw new DomainError('WAREHOUSE_NOT_FOUND', 'No warehouse matches that exact code in this workspace.', 404);
      await input.warehouseAccess.requireWarehouseAccess(actor, warehouse.id, 'edit');
      const receivingLocation = (await input.catalog.listLocations(actor.tenantId))
        .find((location) => location.warehouseId === warehouse.id && location.kind === 'receiving');
      if (!receivingLocation) throw new DomainError('WAREHOUSE_RECEIVING_LOCATION_REQUIRED', 'This warehouse needs an active receiving location before a purchase order can be created.', 409);

      const seenSkus = new Set<string>();
      const lines: Array<{ sku: string; productName: string; uom: string; quantity: string }> = [];
      for (const value of request.lines) {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid purchase-order line.', 422);
        }
        const line = value as Record<string, unknown>;
        if (Object.keys(line).length !== 2 || Object.keys(line).some((key) => !['sku', 'quantity'].includes(key))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed unsupported purchase-order line fields.', 422);
        }
        const sku = typeof line.sku === 'string' ? line.sku.trim().toUpperCase() : '';
        const quantityValue = typeof line.quantity === 'string' ? line.quantity.trim() : '';
        if (!/^[A-Z0-9][A-Z0-9._/-]{0,47}$/.test(sku) || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,3})?$/.test(quantityValue)
          || quantityValue.length > 32 || seenSkus.has(sku)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid or duplicate SKU or quantity.', 422);
        }
        let quantity: string;
        try { quantity = formatQuantity(parseQuantity(quantityValue)); }
        catch { throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'Purchase-order quantities must be positive valid decimal values.', 422); }
        const product = await input.catalog.getProductBySku(actor.tenantId, sku);
        if (!product) throw new DomainError('PRODUCT_NOT_FOUND', 'No active product matches that exact SKU.', 404);
        seenSkus.add(sku);
        lines.push({ sku: product.sku, productName: product.name, uom: product.uom, quantity });
      }
      return {
        kind: 'procurement.purchase_order.create', supplierId: supplier.id, supplierName: supplier.name,
        warehouseId: warehouse.id, warehouseCode: warehouse.code, warehouseName: warehouse.name,
        expectedDate, lines,
      };
    },
  };
}

function buildPurchaseOrderCancelProposalTool(input: {
  catalog: CatalogRepository;
  procurement: ProcurementRepository;
  warehouseAccess: WarehouseAccessRepository;
  expectedOrderNumber: string;
}): BrainProposalTool {
  return {
    definition: {
      name: 'procurement.propose_cancel_purchase_order',
      description: 'Prepare only an unsaved, version-bound cancellation preview for the exact PO number supplied by the user. Require procurement.manage and edit access to its warehouse. Only open or partially received purchase orders can be cancelled. Show ordered, received and outstanding quantities. Preserve received quantities. Do not send supplier email. The user must explicitly confirm the preview.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['orderNumber'],
        properties: { orderNumber: { type: 'string', pattern: '^PO-[A-Za-z0-9]{8}$', minLength: 11, maxLength: 11 } },
      },
    },
    permission: 'procurement.manage',
    kind: 'procurement.purchase_order.cancel',
    create: async (args, actor): Promise<BrainProposal> => {
      const request = args !== null && typeof args === 'object' && !Array.isArray(args)
        ? args as Record<string, unknown> : null;
      if (!request || Object.keys(request).length !== 1 || typeof request.orderNumber !== 'string'
        || !/^PO-[A-Za-z0-9]{8}$/.test(request.orderNumber.trim())
        || request.orderNumber.trim().toUpperCase() !== input.expectedOrderNumber) {
        throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant must use the exact purchase-order number supplied by the user.', 422);
      }
      const orderNumber = request.orderNumber.trim().toUpperCase();
      const editableWarehouseIds = await input.warehouseAccess.accessibleWarehouseIds(actor, 'edit');
      const result = await input.procurement.searchPurchaseOrders(actor.tenantId, [...editableWarehouseIds], orderNumber);
      const order = result.orders.find((candidate) => candidate.orderNumber.toUpperCase() === orderNumber);
      if (!order) throw new DomainError('PURCHASE_ORDER_NOT_FOUND', 'No purchase order matches that exact number in a warehouse you can edit.', 404);
      if (order.status === 'cancelled') {
        throw new DomainError('PURCHASE_ORDER_CANCELLED', 'This purchase order is already cancelled.', 409);
      }
      if (order.status === 'received') {
        throw new DomainError('PURCHASE_ORDER_RECEIVED', 'A fully received purchase order cannot be cancelled.', 409);
      }
      if (order.status !== 'open' && order.status !== 'partially_received') {
        throw new DomainError('PURCHASE_ORDER_STATE_CHANGED', 'This purchase order is no longer cancellable.', 409);
      }
      const warehouse = (await input.catalog.listWarehouses(actor.tenantId)).find((candidate) => candidate.id === order.warehouseId);
      if (!warehouse) throw new DomainError('PURCHASE_ORDER_NOT_FOUND', 'No purchase order matches that exact number in a warehouse you can edit.', 404);
      return {
        kind: 'procurement.purchase_order.cancel', purchaseOrderId: order.id, orderNumber: order.orderNumber,
        supplierName: order.supplierName, warehouseId: order.warehouseId, warehouseCode: order.warehouseCode,
        warehouseName: warehouse.name, status: order.status, expectedVersion: order.version,
        lines: order.lines.map(({ sku, name, uom, ordered, received, outstanding }) => ({
          sku, productName: name, uom, ordered, received, outstanding,
        })),
      };
    },
  };
}

type BrainMovementPeriod = 'today' | 'yesterday' | 'last_7_days' | 'last_30_days' | 'month_to_date' | 'previous_month' | 'custom';

function movementPeriodRange(period: BrainMovementPeriod, from?: string, to?: string): { from: string; to: string } {
  if (period === 'custom') {
    if (!from || !to) throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'A custom movement report needs both UTC start and end dates.', 422);
    return { from, to };
  }
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const format = (date: Date) => date.toISOString().slice(0, 10);
  const shift = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
  if (period === 'today') return { from: format(today), to: format(today) };
  if (period === 'yesterday') {
    const yesterday = shift(today, -1);
    return { from: format(yesterday), to: format(yesterday) };
  }
  if (period === 'last_7_days') return { from: format(shift(today, -6)), to: format(today) };
  if (period === 'last_30_days') return { from: format(shift(today, -29)), to: format(today) };
  if (period === 'month_to_date') {
    return { from: format(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))), to: format(today) };
  }
  return {
    from: format(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))),
    to: format(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0))),
  };
}

function guideForRole(guide:typeof squirrelHelpGuides[number],role:AuthPrincipal['role'],locale:'de'|'en') {
  return {
    topic:guide.title[locale], audience:guide.audience[locale],
    instruction:hasPermission(role,guide.permission)?guide.instruction[locale]:guide.denied[locale],
  };
}

const helpSearchTool = {
  definition: {
    name: 'help.search',
    description: 'Search the curated bilingual Squirrel user guide and return permission-aware navigation help. Durchsuche die zweisprachige Squirrel-Anleitung und gib rollenbewusste Hilfe zurück.',
    parameters: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string', minLength: 1, maxLength: 100 } } },
  },
  keywords: ['where', 'how to', 'wo', 'wie', 'klicken', 'menu', 'menü', 'page', 'seite', ...squirrelHelpGuides.flatMap((guide) => guide.keywords)],
  permission: 'dashboard.read',
  execute: (args, actor, locale) => {
    const query = String((args as Record<string, unknown>).query);
    const matched = searchSquirrelHelp(query);
    if (matched.length === 0) return [{topic:'',audience:'',instruction:locale==='de'?'Kein passendes Hilfethema gefunden. Öffne das Fragezeichen oben für alle Themen.':'No matching guide. Use the question mark in the top bar to browse all topics.'}];
    return matched.map(guide=>guideForRole(guide,actor.role,locale));
  },
} satisfies BrainReadTool;

function buildBrainTools(
  catalog: CatalogRepository,
  warehouseAccess: WarehouseAccessRepository,
  inventoryReadRepository: InventoryReadRepository,
  recallTraceRepository: RecallTraceRepository,
  procurementRepository: ProcurementRepository,
): BrainReadTool[] {
  return [
    helpSearchTool,
    {
      definition: {
        name: 'inventory.summary',
        description: 'Read warehouse metrics for active products, stock, customers with orders, open orders, open purchase orders, pending quality checks and accessible warehouses. Lies Lagerkennzahlen und offene Vorgänge.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
      },
      keywords: ['stock', 'inventory', 'bestand', 'lagerbestand', 'quantity', 'how many', 'wie viele', 'wieviel', 'menge', 'anzahl', 'auf lager', 'low stock', 'unterbestand', 'open order', 'offene auftraege', 'open orders', 'customer', 'customers', 'kunde', 'kunden', 'quality check', 'quality inspection', 'qualitaet', 'purchase order', 'einkauf', 'lieferantenbestellung', 'warehouse count'],
      permission: 'stock.read',
      execute: async (_args, actor) => {
        const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
        const inventory = rowsForWarehouses((await inventoryReadRepository.listInventory(actor.tenantId, businessDate())), allowed);
        const current = actor.role === 'admin'
          ? await inventoryReadRepository.getAdminDashboard(actor.tenantId, businessDate(), isoNow())
          : scopedDashboardSummary(inventory, await inventoryReadRepository.getDashboardCounts(actor.tenantId, [...allowed]));
        return {
          activeProducts: current.productCount,
          unitsOnHand: current.onHand,
          reservedUnits: current.reserved,
          lowStockItems: current.lowStockCount,
          openOrders: current.openOrderCount,
          customersWithOrders: current.customerCount,
          pendingQualityChecks: current.pendingQualityCount,
          openPurchaseOrders: current.openPurchaseOrderCount,
          warehouses: current.warehouseCount,
        };
      },
    },
    {
      definition: {
        name: 'inventory.search',
        description: 'Read available, reserved and on-hand quantities by SKU, barcode, product name or location. Lies Bestand je Artikel und Lagerplatz.',
        parameters: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string', minLength: 1, maxLength: 100 } } },
      },
      keywords: ['by location', 'je lagerplatz', 'stock barcode', 'bestand barcode', 'stock by', 'stock at', 'by sku', 'per sku', 'stock of', 'product stock', 'produktbestand', 'bestand von', 'bestand je', 'lagerplatz', 'available at', 'auf welchem lagerplatz'],
      permission: 'stock.read',
      execute: async (args, actor, locale) => {
        const query = String((args as Record<string, unknown>).query).trim();
        const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
        const visible=rowsForWarehouses(await inventoryReadRepository.listInventory(actor.tenantId,businessDate(),[...allowed]),allowed);
        const input={mode:'product' as const,query};
        const products=stockMatches(await catalog.listProducts(actor.tenantId),visible,input);
        if (/[\x00-\x1f\x7f]/.test(query))
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID','Invalid stock search.',422);
        if (products.length>1) throw new StockChoice(stockPrompt(products,input,locale));
        if (products.length) return new StockEvidence(visible.filter(row=>row.productId===products[0]!.id));
        return locationMatches(visible.filter(row=>[row.locationCode,row.locationName,row.warehouseCode]
          .some(value=>String(value??'').toLowerCase().includes(query.toLowerCase()))),query);
      },
    },
    {
      definition: {
        name: 'inventory.replenishment',
        description: 'Read existing dashboard replenishment suggestions across warehouses the user can view. Includes available and inbound/inspection quantities, reorder point, safety stock, combined target, suggested amount and an unambiguous preferred supplier with pack-adjusted order quantity; never creates a purchase order. Lies Nachbestellvorschläge aus sichtbaren Lagern, ohne eine Bestellung anzulegen.',
        parameters: { type: 'object', additionalProperties: false, properties: {} },
      },
      keywords: ['replenishment', 'reorder', 'restock', 'reorder suggestion', 'low stock items', 'nachbestellen', 'nachbestellung', 'bestellvorschlag', 'nachschub', 'unterbestand', 'wiederauffuellen', 'auffuellen'],
      permission: 'stock.read',
      execute: async (_args, actor) => {
        const warehouseIds = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
        const inventory = rowsForWarehouses((await inventoryReadRepository.listInventory(actor.tenantId, businessDate())), warehouseIds);
        const suggestions = await inventoryReadRepository.getReplenishmentSuggestions(
          actor.tenantId, inventory, actor.role === 'admin' ? undefined : [...warehouseIds]);
        return {
          totalSuggestions: suggestions.count,
          items: suggestions.items.slice(0, 12).map(({ productId: _productId, supplierId: _supplierId, supplierSku: _supplierSku, ...item }) => item),
          hasMore: suggestions.count > 12,
        };
      },
    },
    {
      definition: {
        name: 'products.search',
        description: 'Find active catalog products by SKU, manufacturer/internal barcode, name or category. Suche aktive Artikel nach SKU, Hersteller-/internem Barcode, Name oder Kategorie.',
        parameters: { type: 'object', additionalProperties: false, required: ['query'], properties: { query: { type: 'string', minLength: 1, maxLength: 100 } } },
      },
      keywords: [
        'product', 'product name', 'product named', 'change product', 'update product', 'rename product',
        'item', 'item name', 'item named', 'change item', 'update item', 'rename item',
        'article', 'article name', 'sku', 'produkt', 'artikel', 'artikelname', 'barcode', 'find', 'search', 'suche', 'finden',
        'reorder point',
      ],
      permission: 'stock.read',
      execute: async (args, actor) => {
        const query = String((args as Record<string, unknown>).query).trim().toLocaleLowerCase();
        return (await catalog.searchProducts(actor.tenantId, query, 5))
          .map((product) => ({ sku: product.sku, name: product.name, category: product.category, unit: product.uom }));
      },
    },
    {
      definition: {
        name: 'procurement.purchase_orders',
        description: 'Read purchase-order status and outstanding quantities only for warehouses the user can view. Search by an exact order number or warehouse code; results are bounded and contain no internal IDs or supplier contact data. Lies Status und offene Mengen von Lieferbestellungen nur aus sichtbaren Lagern. Suche nach exakter Bestellnummer oder Lagercode.',
        parameters: {
          type: 'object', additionalProperties: false,
          properties: {
            orderNumber: { type: 'string', minLength: 1, maxLength: 48, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$' },
            warehouseCode: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$' },
          },
        },
      },
      keywords: [
        'purchase order status', 'purchase order status for', 'purchase order status in', 'list purchase order status',
        'show purchase order', 'purchase order details', 'purchase order number', 'supplier order status',
        'show purchase orders', 'list purchase orders', 'inbound order status', 'po status',
        'lieferbestellung status', 'lieferbestellung anzeigen', 'einkaufsbestellung status',
        'bestellnummer status', 'offene lieferbestellungen', 'wareneingang bestellstatus',
      ],
      permission: 'stock.read',
      validateArguments: (value) => {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid purchase-order filters.', 422);
        }
        const request = value as Record<string, unknown>;
        if (Object.keys(request).some((key) => key !== 'orderNumber' && key !== 'warehouseCode')) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed unsupported purchase-order filters.', 422);
        }
        const orderNumber = typeof request.orderNumber === 'string' ? request.orderNumber.trim().toUpperCase() : undefined;
        const warehouseCode = typeof request.warehouseCode === 'string' ? request.warehouseCode.trim().toUpperCase() : undefined;
        if ((request.orderNumber !== undefined && (!orderNumber || !/^[A-Z0-9][A-Z0-9._/-]{0,47}$/.test(orderNumber)))
          || (request.warehouseCode !== undefined && (!warehouseCode || !/^[A-Z0-9][A-Z0-9._/-]{0,31}$/.test(warehouseCode)))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'Use an exact purchase-order number and/or warehouse code.', 422);
        }
        return { ...(orderNumber ? { orderNumber } : {}), ...(warehouseCode ? { warehouseCode } : {}) };
      },
      execute: async (args, actor) => {
        const request = args as { orderNumber?: string; warehouseCode?: string };
        const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
        let visibleWarehouseIds = [...allowed];
        if (request.warehouseCode) {
          visibleWarehouseIds = [await warehouseAccess.visibleWarehouseIdByCode(actor, request.warehouseCode)];
        }
        const search = await procurementRepository.searchPurchaseOrders(actor.tenantId, visibleWarehouseIds, request.orderNumber);
        const safeLabel = (value: string, maximumLength: number) => value.replace(/["\\\u0000-\u001f]/g, ' ').trim().slice(0, maximumLength);
        const items = search.orders.map((order) => ({
          orderNumber: safeLabel(order.orderNumber, 48),
          status: order.status,
          supplier: safeLabel(order.supplierName, 48),
          warehouse: safeLabel(order.warehouseCode, 32),
          expectedDate: order.expectedDate,
          createdAt: order.createdAt.slice(0, 24),
          lines: order.lines.slice(0, 3).map((line) => ({
            sku: safeLabel(line.sku, 48),
            product: safeLabel(line.name, 32),
            unit: safeLabel(line.uom, 12),
            ordered: line.ordered.slice(0, 16),
            received: line.received.slice(0, 16),
            outstanding: line.outstanding.slice(0, 16),
          })),
          hasMoreLines: order.lines.length > 3,
        }));
        return {
          matchedOrders: search.totalCount,
          orders: items,
          hasMoreOrders: search.totalCount > items.length,
        };
      },
    },
    {
      definition: {
        name: 'inventory.trace',
        description: 'Read warehouse-scoped lot or serial trace evidence. Search by an exact SKU plus lot code, or by exact serial number with an optional SKU. Lies lagerbezogene Chargen- oder Serienrückverfolgung nach exakter SKU plus Charge oder Seriennummer.',
        parameters: {
          type: 'object', additionalProperties: false,
          properties: {
            sku: { type: 'string', minLength: 1, maxLength: 48 },
            lotCode: { type: 'string', minLength: 1, maxLength: 64 },
            serialNumber: { type: 'string', minLength: 1, maxLength: 120 },
          },
          anyOf: [{ required: ['serialNumber'] }, { required: ['sku', 'lotCode'] }],
        },
      },
      keywords: ['recall trace', 'lot trace', 'serial trace', 'batch trace', 'traceability', 'trace', 'lot history', 'serial history', 'lot', 'serial', 'batch', 'charge', 'seriennummer', 'charge verfolgen', 'chargenrueckverfolgung', 'seriennummer zurueckverfolgen', 'rueckverfolgung'],
      permission: 'stock.read',
      validateArguments: (value): RecallTraceQuery => {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid trace arguments.', 422);
        }
        const request = value as Record<string, unknown>;
        const allowed = ['sku', 'lotCode', 'serialNumber'];
        if (Object.keys(request).some((key) => !allowed.includes(key))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed unsupported trace arguments.', 422);
        }
        const sku = typeof request.sku === 'string' ? request.sku.trim().toUpperCase() : undefined;
        const lotCode = typeof request.lotCode === 'string' ? request.lotCode.trim().toUpperCase() : undefined;
        const serialNumber = typeof request.serialNumber === 'string' ? request.serialNumber.trim() : undefined;
        if ((request.sku !== undefined && (!sku || sku.length > 48))
          || (request.lotCode !== undefined && (!lotCode || lotCode.length > 64))
          || (request.serialNumber !== undefined && (!serialNumber || serialNumber.length > 120))
          || (serialNumber !== undefined && lotCode !== undefined)
          || (serialNumber === undefined && (!sku || !lotCode))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'Use an exact serial number, or provide both the exact SKU and lot code.', 422);
        }
        return {
          ...(sku ? { sku } : {}),
          ...(lotCode ? { lotCode } : {}),
          ...(serialNumber ? { serialNumber } : {}),
          limit: 6,
        };
      },
      execute: async (args, actor) => {
        const sites = [...await warehouseAccess.accessibleWarehouseIds(actor,'view')];
        const trace = await recallTraceRepository.getTrace(actor.tenantId, sites, args as RecallTraceQuery).catch(error=>{
          if (sites.length && error instanceof DomainError && error.code==='RECALL_TRACE_NOT_FOUND') return null;
          throw error;
        });
        if (!trace) return {noVisibleEvidence:true};
        return {
          product: { sku: trace.product.sku, name: trace.product.name, unit: trace.product.uom, trackingMode: trace.product.trackingMode },
          lot: trace.lot,
          stock: trace.stock.map((row) => ({
            warehouse: row.warehouseCode, location: row.locationCode, onHand: row.onHand, reserved: row.reserved,
            pendingInspection: row.pendingInspection, available: row.available,
          })),
          stockTotals: trace.stockTotals,
          serial: trace.serial ? {
            serialNumber: trace.serial.serialNumber, state: trace.serial.state,
            currentWarehouse: trace.serial.currentWarehouseCode, currentLocation: trace.serial.currentLocationCode,
            latestMovement: trace.serial.latestMovementKind, latestMovementAt: trace.serial.latestMovementAt,
            qualityStatus: trace.serial.qualityStatus,
          } : null,
          totalEvents: trace.totalEvents,
          recentEvents: trace.events.map((event) => ({
            kind: event.kind, quantity: event.quantity, createdAt: event.createdAt,
            sourceWarehouse: event.sourceWarehouseCode, sourceLocation: event.sourceLocationCode,
            destinationWarehouse: event.destinationWarehouseCode, destinationLocation: event.destinationLocationCode,
            qualityStatus: event.qualityStatus, serialCount: event.serialCount,
          })),
          moreHistory: trace.nextCursor !== null,
        };
      },
    },
    {
      definition: {
        name: 'reports.movements',
        description: 'Read an aggregate UTC warehouse movement report. Choose today, yesterday, last 7/30 days, month to date, previous month, or custom with explicit from/to dates. A warehouse code filter is optional. For custom, provide both dates; never invent a custom date. Lies den Bewegungsbericht mit sicheren UTC-Zeiträumen oder expliziten Datumsangaben.',
        parameters: {
          type: 'object', additionalProperties: false, required: ['period'],
          properties: {
            period: { type: 'string', enum: ['today', 'yesterday', 'last_7_days', 'last_30_days', 'month_to_date', 'previous_month', 'custom'] },
            from: { type: 'string', minLength: 10, maxLength: 10, pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            to: { type: 'string', minLength: 10, maxLength: 10, pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            warehouseCode: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$' },
          },
        },
      },
      keywords: ['movement report', 'stock movement', 'movement history totals', 'inventory movements', 'report movements', 'bewegungsbericht', 'bewegungsverlauf', 'bewegungen', 'movement totals', 'movement', 'movements'],
      permission: 'stock.read',
      validateArguments: (value) => {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid movement report arguments.', 422);
        }
        const request = value as Record<string, unknown>;
        const allowed = ['period', 'from', 'to', 'warehouseCode'];
        if (Object.keys(request).some((key) => !allowed.includes(key))
          || !['today', 'yesterday', 'last_7_days', 'last_30_days', 'month_to_date', 'previous_month', 'custom'].includes(String(request.period))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed unsupported movement report filters.', 422);
        }
        const period = request.period as BrainMovementPeriod;
        if (period === 'custom') {
          const datePattern = /^\d{4}-\d{2}-\d{2}$/;
          if (typeof request.from !== 'string' || typeof request.to !== 'string'
            || !datePattern.test(request.from) || !datePattern.test(request.to)) {
            throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'Custom movement reports need explicit UTC from and to dates in YYYY-MM-DD format.', 422);
          }
        } else if (request.from !== undefined || request.to !== undefined) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'Use explicit dates only with the custom movement report period.', 422);
        }
        const warehouseCode = typeof request.warehouseCode === 'string' ? request.warehouseCode.trim().toUpperCase() : undefined;
        if (request.warehouseCode !== undefined && (!warehouseCode || !/^[A-Z0-9][A-Z0-9._/-]{0,31}$/.test(warehouseCode))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid warehouse code.', 422);
        }
        return {
          period,
          ...(period === 'custom' ? { from: request.from as string, to: request.to as string } : {}),
          ...(warehouseCode ? { warehouseCode } : {}),
        };
      },
      execute: async (args, actor) => {
        const request = args as { period: BrainMovementPeriod; from?: string; to?: string; warehouseCode?: string };
        const dates = movementPeriodRange(request.period, request.from, request.to);
        let warehouseId: string | undefined;
        if (request.warehouseCode) {
          warehouseId = await warehouseAccess.visibleWarehouseIdByCode(actor, request.warehouseCode);
        }
        const reportActor: AuthPrincipal = {
          id: actor.id, tenantId: actor.tenantId, username: '', displayName: '', role: actor.role, sessionId: '',
        };
        const report = await queryMovementReport(inventoryReadRepository, reportActor, { ...dates, ...(warehouseId ? { warehouseId } : {}) }, warehouseAccess);
        return {
          fromUtc: report.from,
          toUtc: report.to,
          warehouse: request.warehouseCode ?? 'all visible warehouses',
          byMovementTypeAndUnit: report.byKind,
          recentDailyTotals: report.daily.slice(0, 12),
          dailyRowsAvailable: report.daily.length,
          dailyRowsOmitted: Math.max(0, report.daily.length - 12),
        };
      },
    },
    {
      definition: {
        name: 'reports.capacity',
        description: 'Read current capacity utilization and locations with unknown or over-capacity stock. Results cover only warehouses the user can view; an exact warehouse code filter is optional. Lies aktuelle Lagerplatzauslastung sowie Plätze mit unbekanntem Volumen oder Überschreitung; nur sichtbare Lager werden berücksichtigt.',
        parameters: {
          type: 'object', additionalProperties: false,
          properties: { warehouseCode: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$' } },
        },
      },
      keywords: [
        'capacity report', 'capacity utilization', 'available capacity', 'over capacity', 'unknown volume',
        'capacity bin', 'kapazitätsbericht', 'kapazität', 'auslastung', 'überlastet', 'unbekanntes volumen',
        'lagerplatzkapazität',
      ],
      permission: 'stock.read',
      validateArguments: (value) => {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed invalid capacity report arguments.', 422);
        }
        const request = value as Record<string, unknown>;
        if (Object.keys(request).some((key) => key !== 'warehouseCode')) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed unsupported capacity report filters.', 422);
        }
        const warehouseCode = typeof request.warehouseCode === 'string' ? request.warehouseCode.trim().toUpperCase() : undefined;
        if (request.warehouseCode !== undefined
          && (!warehouseCode || !/^[A-Z0-9][A-Z0-9._/-]{0,31}$/.test(warehouseCode))) {
          throw new DomainError('AI_TOOL_ARGUMENTS_INVALID', 'The assistant proposed an invalid warehouse code.', 422);
        }
        return warehouseCode ? { warehouseCode } : {};
      },
      execute: async (args, actor) => {
        const request = args as { warehouseCode?: string };
        let warehouseId: string | undefined;
        if (request.warehouseCode) {
          warehouseId = await warehouseAccess.visibleWarehouseIdByCode(actor, request.warehouseCode);
        }
        const reportActor: AuthPrincipal = {
          id: actor.id, tenantId: actor.tenantId, username: '', displayName: '', role: actor.role, sessionId: '',
        };
        const report = await queryCapacityReport(inventoryReadRepository, reportActor, warehouseId ? { warehouseId } : {}, warehouseAccess);
        const locations = [...report.locations]
          .sort((left, right) => {
            const priority = (status: string) => status === 'over_capacity' ? 0 : status === 'unknown_volume' ? 1 : 2;
            return priority(left.status) - priority(right.status)
              || Number.parseFloat(right.knownUtilizationPercent) - Number.parseFloat(left.knownUtilizationPercent)
              || left.warehouseCode.localeCompare(right.warehouseCode)
              || left.locationCode.localeCompare(right.locationCode);
          })
          .slice(0, 12)
          .map((location) => ({
            warehouse: location.warehouseCode,
            location: location.locationCode,
            capacityCm3: location.capacityCm3,
            knownOccupiedCm3: location.knownOccupiedCm3,
            knownRemainingMaxCm3: location.knownRemainingMaxCm3,
            knownUtilizationPercent: location.knownUtilizationPercent,
            status: location.status,
            unknownItems: location.unknownItems.slice(0, 4).map(({ sku, quantity, uom }) => ({ sku, quantity, unit: uom })),
            hasMoreUnknownItems: location.unknownItems.length > 4,
          }));
        return {
          warehouse: request.warehouseCode ?? 'all visible warehouses',
          summary: report.summary,
          locations,
          hasMore: report.locations.length > locations.length,
        };
      },
    },
  ];
}

export function registerQualityRoutes(app: FastifyInstance,
  inventoryMutations: Pick<InventoryMutationRepository, 'listQualityInspections' | 'listPutawayTasks' | 'inspectQuality'
    | 'releaseQualityHold' | 'disposeRejectedQuality' | 'completePutawayTask'>,
  warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds' | 'warehouseForLocation' | 'warehouseForInspection' | 'warehouseForPutawayTask'>) {
  app.get<{Querystring:Record<string,unknown>}>('/api/v1/quality-inspections', async (request) => {
    const actor = principalFor(request);
    const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return receivingPage(request.query,page=>inventoryMutations.listQualityInspections(actor.tenantId,[...allowed],page));
  });
  app.get<{Querystring:Record<string,unknown>}>('/api/v1/putaway-tasks', async (request) => {
    const actor = principalFor(request);
    const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return receivingPage(request.query,page=>inventoryMutations.listPutawayTasks(actor.tenantId,[...allowed],page));
  });
  app.post<{
    Params: { taskId: string };
    Body: { destinationLocationId: string; sourceLocationScanCode?: string; locationScanCode?: string; quantity: string; serialNumbers?: string[]; reason?: string };
  }>('/api/v1/putaway-tasks/:taskId/complete', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['taskId'], properties: {
        taskId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['destinationLocationId', 'quantity'], properties: {
        destinationLocationId: { type: 'string', minLength: 1, maxLength: 80 },
        sourceLocationScanCode: { type: 'string', maxLength: 80 },
        locationScanCode: { type: 'string', maxLength: 80 },
        serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        quantity: quantitySchema, reason: reasonSchema,
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForPutawayTask(actor, request.params.taskId, 'edit');
    await warehouseAccess.warehouseForLocation(actor, request.body.destinationLocationId, 'edit');
    const result = await inventoryMutations.completePutawayTask({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.taskId, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
  app.post<{
    Params: { inspectionId: string };
    Body: { acceptedQuantity: string; heldQuantity: string; rejectedQuantity: string; acceptedSerialNumbers?: string[]; heldSerialNumbers?: string[]; rejectedSerialNumbers?: string[]; reason: string; sourceLocationScanCode?: string; quarantineLocationId?: string; locationScanCode?: string };
  }>('/api/v1/quality-inspections/:inspectionId/inspect', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['inspectionId'], properties: {
        inspectionId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['acceptedQuantity', 'heldQuantity', 'rejectedQuantity', 'reason'], properties: {
        acceptedQuantity: quantitySchema, heldQuantity: quantitySchema, rejectedQuantity: quantitySchema,
        acceptedSerialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        heldSerialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        rejectedSerialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        reason: reasonSchema, sourceLocationScanCode: { type: 'string', maxLength: 80 },
        quarantineLocationId: { type: 'string', minLength: 1, maxLength: 80 }, locationScanCode: { type: 'string', maxLength: 80 },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForInspection(actor, request.params.inspectionId, 'edit');
    if (request.body.quarantineLocationId) await warehouseAccess.warehouseForLocation(actor, request.body.quarantineLocationId, 'edit');
    const result = await inventoryMutations.inspectQuality({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.inspectionId, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
  app.post<{
    Params: { inspectionId: string };
    Body: { acceptedQuantity: string; rejectedQuantity: string; acceptedSerialNumbers?: string[]; rejectedSerialNumbers?: string[]; reason: string; sourceLocationScanCode?: string; receivingLocationId?: string; locationScanCode?: string };
  }>('/api/v1/quality-inspections/:inspectionId/release', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['inspectionId'], properties: {
        inspectionId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['acceptedQuantity', 'rejectedQuantity', 'reason'], properties: {
        acceptedQuantity: quantitySchema, rejectedQuantity: quantitySchema,
        acceptedSerialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        rejectedSerialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        reason: reasonSchema, sourceLocationScanCode: { type: 'string', maxLength: 80 },
        receivingLocationId: { type: 'string', minLength: 1, maxLength: 80 }, locationScanCode: { type: 'string', maxLength: 80 },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForInspection(actor, request.params.inspectionId, 'edit');
    if (request.body.receivingLocationId) await warehouseAccess.warehouseForLocation(actor, request.body.receivingLocationId, 'edit');
    const result = await inventoryMutations.releaseQualityHold({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.inspectionId, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
  app.post<{
    Params: { inspectionId: string };
    Body: { quantity: string; serialNumbers?: string[]; reason: string; sourceLocationScanCode: string };
  }>('/api/v1/quality-inspections/:inspectionId/dispose-rejected', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['inspectionId'], properties: {
        inspectionId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['quantity', 'reason', 'sourceLocationScanCode'], properties: {
        quantity: quantitySchema,
        serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
        reason: reasonSchema,
        sourceLocationScanCode: { type: 'string', minLength: 1, maxLength: 80 },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForInspection(actor, request.params.inspectionId, 'edit');
    const result = await inventoryMutations.disposeRejectedQuality({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.inspectionId, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
}

export function registerInventoryRepairRoute(app: FastifyInstance, repository: InventoryRepairRepository) {
  app.post<{ Body: { apply?: boolean; confirmation?: string } }>('/api/v1/admin/inventory/projections/rebuild', {
    schema: { body: { type: 'object', additionalProperties: false, properties: {
      apply: { type: 'boolean' },
      confirmation: { type: 'string', maxLength: 80 },
    } } },
  }, async (request) => {
    const actor = principalFor(request);
    if (request.body.apply && request.body.confirmation !== 'REBUILD INVENTORY PROJECTIONS') {
      throw new DomainError('INVENTORY_REPAIR_CONFIRMATION_REQUIRED', 'To apply the preview, send the exact confirmation phrase.', 400);
    }
    if (!request.body.apply && request.body.confirmation !== undefined) {
      throw new DomainError('INVENTORY_REPAIR_CONFIRMATION_UNEXPECTED', 'Omit the confirmation phrase for a preview.', 400);
    }
    return repository.rebuild({ tenantId: actor.tenantId, actorId: actor.id, apply: request.body.apply === true });
  });
}

export function registerRecallTraceRoute(app: FastifyInstance, recallTraceRepository: RecallTraceRepository,
  warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds'>) {
  const recallTraceQuerySchema = {
    type: 'object', additionalProperties: false,
    properties: {
      sku: { type: 'string', minLength: 1, maxLength: 48 },
      lotCode: { type: 'string', minLength: 1, maxLength: 64 },
      serialNumber: { type: 'string', minLength: 1, maxLength: 120 },
      cursor: { type: 'string', maxLength: 1024 },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
    },
    anyOf: [{ required: ['serialNumber'] }, { required: ['sku', 'lotCode'] }],
  } as const;
  app.get<{ Querystring: RecallTraceQuery }>('/api/v1/reports/recall-trace', {
    schema: { querystring: recallTraceQuerySchema },
  }, async (request) => {
    const actor = principalFor(request);
    const warehouseIds = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return recallTraceRepository.getTrace(actor.tenantId, [...warehouseIds], request.query);
  });
}

async function valuationFor(repository: InventoryReadRepository,
  warehouseAccess: Pick<WarehouseAccessRepository,'accessibleWarehouseIds'>,
  actor: AuthPrincipal, warehouseId?: string, asOf?: string) {
  const allowed = await warehouseAccess.accessibleWarehouseIds(actor,'view');
  if (warehouseId && !allowed.has(warehouseId))
    throw new DomainError('WAREHOUSE_ACCESS_DENIED','You do not have view access to this warehouse.',403);
  const bounds = asOf === undefined ? null : movementReportBounds(asOf,asOf);
  if (bounds && (bounds.start.startsWith('0000-') || Date.parse(bounds.endExclusive) > Date.now()))
    throw new DomainError('INVALID_VALUATION_DATE','Select a completed UTC day.',400);
  return stockValuation(await repository.getValuationRows({
    tenantId: actor.tenantId, warehouseIds: warehouseId ? [warehouseId] : [...allowed],
    ...(bounds ? { endExclusive:bounds.endExclusive } : {}),
  }),asOf);
}

async function salesFor(inventoryReadRepository: InventoryReadRepository,
warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds'>,
actor: AuthPrincipal, filters: MovementReportFilters) {
  const bounds = movementReportBounds(filters.from, filters.to);
  const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
  if (filters.warehouseId && !allowed.has(filters.warehouseId))
    throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have view access to this warehouse.', 403);
  const rows = await inventoryReadRepository.getSalesReportRows({
    tenantId: actor.tenantId, ...bounds, warehouseIds: filters.warehouseId ? [filters.warehouseId] : [...allowed],
  });
  return salesReport(rows, filters.from, filters.to);
}

export function registerStockReadRoutes(app: FastifyInstance, inventoryReadRepository: StockReadRepository,
  warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds'>) {
  app.get('/api/v1/dashboard', async (request) => {
    const actor = principalFor(request);
    const warehouseIds = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    const date = businessDate();
    const load = async (reader: StockReadRepository) => {
      const inventory = rowsForWarehouses((await reader.listInventory(actor.tenantId, date, [...warehouseIds])), warehouseIds);
      const replenishment = await reader.getReplenishmentSuggestions(
        actor.tenantId, inventory, actor.role === 'admin' ? undefined : [...warehouseIds]);
      const summary = actor.role === 'admin'
        ? await reader.getAdminDashboard(actor.tenantId, date, isoNow())
        : scopedDashboardSummary(inventory, await reader.getDashboardCounts(actor.tenantId, [...warehouseIds]));
      const replenishmentSuggestions = hasPermission(actor.role, 'procurement.manage')
        ? replenishment.items
        : replenishment.items.map((suggestion) => ({ ...suggestion, supplierId: null, supplierSku: null }));
      return {
        ...summary,
        replenishmentSuggestionCount: replenishment.count,
        replenishmentSuggestions,
        movements: await reader.listMovements(actor.tenantId, [...warehouseIds], 8),
        inventory,
      };
    };
    return inventoryReadRepository.withSnapshot
      ? inventoryReadRepository.withSnapshot(actor.tenantId, load) : load(inventoryReadRepository);
  });
  app.get('/api/v1/orders', async (request) => {
    const actor = principalFor(request);
    return inventoryReadRepository.listOrders(actor.tenantId, undefined, [...await warehouseAccess.accessibleWarehouseIds(actor, 'view')]);
  });
  app.get('/api/v1/inventory', async (request) => {
    const actor = principalFor(request);
    const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return rowsForWarehouses(await inventoryReadRepository.listInventory(actor.tenantId, businessDate(), [...allowed]), allowed);
  });
  app.get('/api/v1/movements', async (request) => (await readableMovements(inventoryReadRepository, principalFor(request), warehouseAccess)).slice(0, 100));
  const movementReportQuerySchema = {
    type: 'object', additionalProperties: false, required: ['from', 'to'],
    properties: {
      from: { type: 'string', minLength: 10, maxLength: 10, pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      to: { type: 'string', minLength: 10, maxLength: 10, pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      warehouseId: { type: 'string', minLength: 1, maxLength: 200 },
    },
  } as const;
  app.get<{ Querystring: MovementReportFilters }>('/api/v1/reports/movements', {
    schema: { querystring: movementReportQuerySchema },
  }, async (request) => queryMovementReport(inventoryReadRepository, principalFor(request), request.query, warehouseAccess));
  app.get<{ Querystring: MovementReportFilters }>('/api/v1/reports/movements/export', {
    schema: { querystring: movementReportQuerySchema },
  }, async (request, reply) => {
    const report = await queryMovementReport(inventoryReadRepository, principalFor(request), request.query, warehouseAccess);
    reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="squirrel-movement-report.csv"');
    return reply.send(movementReportCsv(report));
  });
  app.get<{ Querystring: MovementReportFilters }>('/api/v1/reports/sales', {
    schema: { querystring: movementReportQuerySchema },
  }, async (request, reply) => {
    const { lines, ...summary } = await salesFor(inventoryReadRepository, warehouseAccess, principalFor(request), request.query);
    reply.header('Cache-Control', 'no-store');
    return { ...summary, lineCount: lines.length };
  });
  app.get<{ Querystring: MovementReportFilters }>('/api/v1/reports/sales/export', {
    schema: { querystring: movementReportQuerySchema },
  }, async (request, reply) => {
    const report = await salesFor(inventoryReadRepository, warehouseAccess, principalFor(request), request.query);
    reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="squirrel-sales.csv"')
      .header('Cache-Control', 'no-store');
    return reply.send(salesCsv(report));
  });
  app.get<{ Querystring: MovementReportFilters }>('/api/v1/reports/sales/journal', {
    schema: { querystring: movementReportQuerySchema },
  }, async (request, reply) => {
    const actor = principalFor(request);
    reply.header('Cache-Control', 'no-store');
    const report = await salesFor(inventoryReadRepository, warehouseAccess, actor, request.query);
    const draft = journalDraft(report, actor.tenantId);
    reply.header('Content-Disposition', 'attachment; filename="squirrel-shipment-journal.json"');
    return draft;
  });
  const capacityReportQuerySchema = {
    type: 'object', additionalProperties: false,
    properties: { warehouseId: { type: 'string', minLength: 1, maxLength: 200 } },
  } as const;
  app.get<{ Querystring: CapacityReportFilters & { asOf?:string } }>('/api/v1/reports/valuation', {
    schema: { querystring: { ...capacityReportQuerySchema, properties:{
      ...capacityReportQuerySchema.properties, asOf:{type:'string',minLength:10,maxLength:10},
    } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return valuationFor(inventoryReadRepository,warehouseAccess,principalFor(request),request.query.warehouseId,request.query.asOf);
  });
  app.get<{ Querystring: CapacityReportFilters }>('/api/v1/reports/capacity', {
    schema: { querystring: capacityReportQuerySchema },
  }, async (request) => queryCapacityReport(inventoryReadRepository, principalFor(request), request.query, warehouseAccess));
  app.get<{ Querystring: CapacityReportFilters }>('/api/v1/reports/capacity/export', {
    schema: { querystring: capacityReportQuerySchema },
  }, async (request, reply) => {
    const report = await queryCapacityReport(inventoryReadRepository, principalFor(request), request.query, warehouseAccess);
    reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="squirrel-capacity-report.csv"');
    return reply.send(capacityReportCsv(report));
  });
}

export function registerProductSupplierRoutes(app: FastifyInstance,
  productSupplierRepository: ProductSupplierRepository,
  warehouseAccess: Pick<WarehouseAccessRepository, 'requireAllWarehouseAccess'>) {
  app.get<{ Params: { productId: string } }>('/api/v1/products/:productId/suppliers', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['productId'], properties: {
      productId: { type: 'string', minLength: 1, maxLength: 80 },
    } } },
  }, async (request) => {
    const actor = principalFor(request);
    if (!hasPermission(actor.role, 'catalog.manage')) {
      throw new DomainError('CATALOG_PERMISSION_REQUIRED', 'Catalog-management permission is required to view product supplier offers.', 403);
    }
    return productSupplierRepository.listForProduct(actor.tenantId, request.params.productId);
  });
  app.put<{ Params: { productId: string }; Body: { expectedVersion: number; suppliers: ProductSupplierInput[] } }>(
    '/api/v1/products/:productId/suppliers', {
      schema: {
        params: { type: 'object', additionalProperties: false, required: ['productId'], properties: {
          productId: { type: 'string', minLength: 1, maxLength: 80 },
        } },
        body: { type: 'object', additionalProperties: false, required: ['expectedVersion', 'suppliers'], properties: {
          expectedVersion: { type: 'integer', minimum: 1, maximum: 2_147_483_646 },
          suppliers: { type: 'array', maxItems: 20, items: { type: 'object', additionalProperties: false,
            required: ['supplierId'], properties: {
              supplierId: { type: 'string', minLength: 1, maxLength: 80 },
              supplierSku: { anyOf: [{ type: 'string', maxLength: 80 }, { type: 'null' }] },
              unitCost: { anyOf: [{ type: 'string', minLength: 1, maxLength: 16 }, { type: 'null' }] },
              currencyCode: { type: 'string', pattern: '^[A-Za-z]{3}$' },
              orderMultiple: quantitySchema,
              minimumOrderQuantity: quantitySchema,
              leadTimeDays: { anyOf: [{ type: 'integer', minimum: 0, maximum: 3650 }, { type: 'null' }] },
              preferred: { type: 'boolean' },
            } } },
        } },
      },
    }, async (request,reply) => {
      const actor = principalFor(request);
      if (!hasPermission(actor.role, 'catalog.manage')) {
        throw new DomainError('CATALOG_PERMISSION_REQUIRED', 'Catalog-management permission is required to update product supplier offers.', 403);
      }
      await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
      reply.type('application/json; charset=utf-8');
      return encodeJson(await productSupplierRepository.replace(
        { tenantId: actor.tenantId, actorId: actor.id }, request.params.productId,
        request.body.expectedVersion, request.body.suppliers,
      ));
    });
}

export function registerProcurementRoutes(app: FastifyInstance,
  procurementRepository: ProcurementRepository,
  inventoryMutations: Pick<InventoryMutationRepository, 'receivePurchaseOrderLine'>,
  warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds' | 'requireAllWarehouseAccess' | 'warehouseForLocation'
    | 'warehouseForPurchaseOrder' | 'firstEditableWarehouseId' | 'requireWarehouseAccess'>) {
  app.get('/api/v1/advance-shipment-notices', async (request) => {
    const actor = principalFor(request);
    const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return (await procurementRepository.listAdvanceShipmentNotices(actor.tenantId))
      .filter((notice) => allowed.has(notice.warehouseId));
  });
  app.post<{ Params: { purchaseOrderId: string }; Body: CreateAdvanceShipmentNoticeInput }>(
    '/api/v1/purchase-orders/:purchaseOrderId/advance-shipment-notices', {
      schema: { params: { type: 'object', additionalProperties: false, required: ['purchaseOrderId'], properties: {
        purchaseOrderId: { type: 'string', minLength: 1, maxLength: 80 },
      } }, body: { type: 'object', additionalProperties: false, required: ['lines'], properties: {
        expectedArrival: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        trackingReference: { type: 'string', maxLength: 160 },
        lines: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', additionalProperties: false,
          required: ['purchaseOrderLineId', 'expectedQuantity'], properties: {
            purchaseOrderLineId: { type: 'string', minLength: 1, maxLength: 80 }, expectedQuantity: quantitySchema,
          } } },
        packages: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false,
          required: ['code', 'type', 'contents'], properties: {
            code: { type: 'string', minLength: 1, maxLength: 80 },
            type: { type: 'string', enum: ['pallet', 'carton', 'crate', 'bag', 'envelope', 'other'] },
            parentPackageCode: { type: 'string', minLength: 1, maxLength: 80 },
            contents: { type: 'array', maxItems: 50, items: { type: 'object', additionalProperties: false,
              required: ['purchaseOrderLineId', 'quantity'], properties: {
                purchaseOrderLineId: { type: 'string', minLength: 1, maxLength: 80 }, quantity: quantitySchema,
              } } },
          } } },
      } } },
    }, async (request, reply) => {
      const actor = principalFor(request);
      await warehouseAccess.warehouseForPurchaseOrder(actor, request.params.purchaseOrderId, 'edit');
      const result = await procurementRepository.createAdvanceShipmentNotice({ tenantId: actor.tenantId, actorId: actor.id,
        idempotencyKey: idempotencyKey(request) }, request.params.purchaseOrderId, request.body);
      if (result.replayed) reply.header('Idempotency-Replayed', 'true');
      return reply.code(201).send(result.result);
    });
  app.post<{ Params: { noticeId: string }; Body: { expectedVersion: number } }>('/api/v1/advance-shipment-notices/:noticeId/arrive', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['noticeId'], properties: { noticeId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['expectedVersion'], properties: { expectedVersion: { type: 'integer', minimum: 1 } } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const notice = (await procurementRepository.listAdvanceShipmentNotices(actor.tenantId)).find((item) => item.id === request.params.noticeId);
    if (!notice) throw new DomainError('ASN_NOT_FOUND', 'Advance shipment notice was not found.', 404);
    await warehouseAccess.requireWarehouseAccess(actor, notice.warehouseId, 'edit');
    const result = await procurementRepository.arriveAdvanceShipmentNotice({ tenantId: actor.tenantId, actorId: actor.id,
      idempotencyKey: idempotencyKey(request) }, notice.id, request.body.expectedVersion);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(result.result);
  });
  app.post<{ Params: { noticeId: string }; Body: { expectedVersion: number; reason?: string } }>('/api/v1/advance-shipment-notices/:noticeId/cancel', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['noticeId'], properties: { noticeId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['expectedVersion'], properties: {
        expectedVersion: { type: 'integer', minimum: 1 }, reason: { type: 'string', maxLength: 240 },
      } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const notice = (await procurementRepository.listAdvanceShipmentNotices(actor.tenantId)).find((item) => item.id === request.params.noticeId);
    if (!notice) throw new DomainError('ASN_NOT_FOUND', 'Advance shipment notice was not found.', 404);
    await warehouseAccess.requireWarehouseAccess(actor, notice.warehouseId, 'edit');
    const result = await procurementRepository.cancelAdvanceShipmentNotice({ tenantId: actor.tenantId, actorId: actor.id,
      idempotencyKey: idempotencyKey(request) }, notice.id, request.body.expectedVersion, request.body.reason);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(result.result);
  });
  app.get('/api/v1/purchase-order-discrepancies', async (request) => {
    const actor = principalFor(request);
    const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return (await procurementRepository.listPurchaseOrderDiscrepancies(actor.tenantId))
      .filter((discrepancy) => allowed.has(discrepancy.warehouseId));
  });
  app.post<{
    Params: { purchaseOrderId: string; lineId: string };
    Body: { kind: 'shortage' | 'overage' | 'wrong_item' | 'damaged' | 'documentation' | 'other'; observedQuantity: string; note: string };
  }>('/api/v1/purchase-orders/:purchaseOrderId/lines/:lineId/discrepancies', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['purchaseOrderId', 'lineId'], properties: {
        purchaseOrderId: { type: 'string', minLength: 1, maxLength: 80 }, lineId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['kind', 'observedQuantity', 'note'], properties: {
        kind: { type: 'string', enum: ['shortage', 'overage', 'wrong_item', 'damaged', 'documentation', 'other'] },
        observedQuantity: quantitySchema,
        note: { type: 'string', minLength: 3, maxLength: 240 },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForPurchaseOrder(actor, request.params.purchaseOrderId, 'edit');
    const result = await procurementRepository.reportPurchaseOrderDiscrepancy({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.purchaseOrderId, request.params.lineId, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
  app.post<{
    Params: { purchaseOrderId: string; discrepancyId: string };
    Body: { expectedVersion: number; resolutionNote: string; resolutionAction: 'supplier_credit' | 'replacement' | 'refund' | 'no_action' | 'other' };
  }>('/api/v1/purchase-orders/:purchaseOrderId/discrepancies/:discrepancyId/resolve', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['purchaseOrderId', 'discrepancyId'], properties: {
        purchaseOrderId: { type: 'string', minLength: 1, maxLength: 80 }, discrepancyId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['expectedVersion', 'resolutionNote', 'resolutionAction'], properties: {
        expectedVersion: { type: 'integer', minimum: 1, maximum: 2_147_483_646 },
        resolutionNote: { type: 'string', minLength: 3, maxLength: 240 },
        resolutionAction: { type: 'string', enum: ['supplier_credit', 'replacement', 'refund', 'no_action', 'other'] },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForPurchaseOrder(actor, request.params.purchaseOrderId, 'edit');
    const result = await procurementRepository.resolvePurchaseOrderDiscrepancy({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.purchaseOrderId, request.params.discrepancyId, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(result.result);
  });
  app.get('/api/v1/suppliers', async (request) => {
    const actor = principalFor(request);
    const suppliers = await procurementRepository.listSuppliers(actor.tenantId);
    if (hasPermission(actor.role, '*') || (hasPermission(actor.role, 'procurement.manage')
      && (await warehouseAccess.accessibleWarehouseIds(actor, 'edit')).size > 0)) return suppliers;
    return suppliers.map((supplier) => ({ ...supplier, email: null, phone: null }));
  });
  app.post<{ Body: { name: string; email?: string; phone?: string } }>('/api/v1/suppliers', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['name'], properties: {
      name: { type: 'string', minLength: 1, maxLength: 160 },
      email: { type: 'string', maxLength: 254 },
      phone: { type: 'string', maxLength: 48 },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    const result = await procurementRepository.createSupplier({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
  app.get('/api/v1/purchase-orders', async (request) => {
    const actor = principalFor(request);
    const orders = await procurementRepository.listPurchaseOrders(actor.tenantId);
    const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return orders.filter((order) => allowed.has(order.warehouseId));
  });
  app.post<{ Body: { supplierId: string; warehouseId?: string; expectedDate?: string; reorderApproval?:ReorderApproval; lines: Array<{ sku: string; quantity: string }> } }>('/api/v1/purchase-orders', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['supplierId', 'lines'], properties: {
      reorderApproval:reorderReferenceSchema,
      supplierId: { type: 'string', minLength: 1, maxLength: 80 },
      warehouseId: { type: 'string', minLength: 1, maxLength: 80 },
      expectedDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
      lines: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', additionalProperties: false, required: ['sku', 'quantity'], properties: {
        sku: productLookupSchema(), quantity: quantitySchema,
      } } },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const warehouseId = request.body.warehouseId ?? await warehouseAccess.firstEditableWarehouseId(actor);
    if (!warehouseId) throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have edit access to a warehouse.', 403);
    await warehouseAccess.requireWarehouseAccess(actor, warehouseId, 'edit');
    const result = await procurementRepository.createPurchaseOrder({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, { ...request.body, warehouseId });
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
  app.post<{ Params: { purchaseOrderId: string }; Body: { expectedVersion: number } }>('/api/v1/purchase-orders/:purchaseOrderId/cancel', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['purchaseOrderId'], properties: {
        purchaseOrderId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['expectedVersion'], properties: {
        expectedVersion: { type: 'integer', minimum: 1 },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForPurchaseOrder(actor, request.params.purchaseOrderId, 'edit');
    const result = await procurementRepository.cancelPurchaseOrder({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.purchaseOrderId, request.body.expectedVersion);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(result.result);
  });
  app.patch<{ Params: { purchaseOrderId: string }; Body: UpdatePurchaseOrderInput }>('/api/v1/purchase-orders/:purchaseOrderId', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['purchaseOrderId'], properties: {
        purchaseOrderId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['expectedVersion', 'lines'], properties: {
        expectedVersion: { type: 'integer', minimum: 1 },
        supplierId: { type: 'string', minLength: 1, maxLength: 80 },
        warehouseId: { type: 'string', minLength: 1, maxLength: 80 },
        expectedDate: { anyOf: [{ type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, { type: 'null' }] },
        lines: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', additionalProperties: false,
          required: ['sku', 'quantity'], properties: {
            lineId: { type: 'string', minLength: 1, maxLength: 80 }, sku: productLookupSchema(), quantity: quantitySchema,
          } } },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForPurchaseOrder(actor, request.params.purchaseOrderId, 'edit');
    if (request.body.warehouseId) await warehouseAccess.requireWarehouseAccess(actor, request.body.warehouseId, 'edit');
    const result = await procurementRepository.updatePurchaseOrder({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.purchaseOrderId, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(result.result);
  });
  app.post<{
    Params: { purchaseOrderId: string; lineId: string };
    Body: { locationId: string; locationScanCode?: string; quantity: string; lotCode: string; expiryDate?: string; barcode?: string; serialNumbers?: string[] };
  }>('/api/v1/purchase-orders/:purchaseOrderId/lines/:lineId/receive', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['purchaseOrderId', 'lineId'], properties: {
        purchaseOrderId: { type: 'string', minLength: 1, maxLength: 80 }, lineId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['locationId', 'quantity', 'lotCode'], properties: {
        locationId: { type: 'string', minLength: 1, maxLength: 80 }, locationScanCode: { type: 'string', maxLength: 80 }, quantity: quantitySchema,
        lotCode: lotCodeSchema(), expiryDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        barcode: { type: 'string', minLength: 1, maxLength: 80 },
        serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForPurchaseOrder(actor, request.params.purchaseOrderId, 'edit');
    await warehouseAccess.warehouseForLocation(actor, request.body.locationId, 'edit');
    const result = await inventoryMutations.receivePurchaseOrderLine({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, { ...request.body, purchaseOrderId: request.params.purchaseOrderId, lineId: request.params.lineId });
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
}

export function registerCountRoutes(app: FastifyInstance,
  inventoryMutations: Pick<InventoryMutationRepository, 'count' | 'listCycleCountAdjustments' | 'decideCycleCountAdjustment'>,
  warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds' | 'warehouseForLocation' | 'warehouseForCycleCount'>) {
  app.get('/api/v1/cycle-count-adjustments', async (request) => {
    const actor = principalFor(request);
    const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return inventoryMutations.listCycleCountAdjustments(actor.tenantId, [...allowed]);
  });
  app.post<{
    Params: { countId: string };
    Body: { decision: 'approved' | 'rejected'; reason?: string };
  }>('/api/v1/cycle-count-adjustments/:countId/decision', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['countId'], properties: {
        countId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['decision'], properties: {
        decision: { type: 'string', enum: ['approved', 'rejected'] }, reason: reasonSchema,
      } },
    },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForCycleCount(actor, request.params.countId, 'edit');
    const result = await inventoryMutations.decideCycleCountAdjustment({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.params.countId, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.send(result.result);
  });
  app.post<{ Body: { sku: string; locationId: string; locationScanCode?: string; lotId: string; countedQuantity: string; serialNumbers?: string[]; reason: string; expectedBalanceVersion: number } }>('/api/v1/counts', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['sku', 'locationId', 'lotId', 'countedQuantity', 'reason', 'expectedBalanceVersion'], properties: {
      sku: productLookupSchema(), locationId: { type: 'string', minLength: 1 }, locationScanCode: { type: 'string', maxLength: 80 }, lotId: { type: 'string', minLength: 1 },
      countedQuantity: { ...quantitySchema, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' }, reason: reasonSchema,
      serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
      expectedBalanceVersion: { type: 'integer', minimum: 1 },
    } } },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForLocation(principal, request.body.locationId, 'edit');
    const mutation = await inventoryMutations.count({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, request.body);
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(mutation.result);
  });
}

export function registerTransferRoute(app: FastifyInstance, inventoryMutations: Pick<InventoryMutationRepository, 'transfer'>,
  warehouseAccess: Pick<WarehouseAccessRepository, 'warehouseForLocation'>) {
  app.post<{ Body: { sku: string; sourceLocationId: string; sourceLocationScanCode?: string; destinationLocationId: string; locationScanCode?: string; quantity: string; serialNumbers?: string[]; reason?: string } }>('/api/v1/transfers', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['sku', 'sourceLocationId', 'destinationLocationId', 'quantity'], properties: {
      sku: productLookupSchema(), sourceLocationId: { type: 'string', minLength: 1 }, destinationLocationId: { type: 'string', minLength: 1 },
      sourceLocationScanCode: { type: 'string', maxLength: 80 },
      locationScanCode: { type: 'string', maxLength: 80 },
      quantity: quantitySchema,
      serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
      reason: reasonSchema,
    } } },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForLocation(principal, request.body.sourceLocationId, 'edit');
    await warehouseAccess.warehouseForLocation(principal, request.body.destinationLocationId, 'edit');
    const mutation = await inventoryMutations.transfer({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, request.body);
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(mutation.result);
  });
}

export function registerReceiptRoute(app: FastifyInstance, inventoryMutations: Pick<InventoryMutationRepository, 'receive'>,
  warehouseAccess: Pick<WarehouseAccessRepository, 'warehouseForLocation'>) {
  app.post<{ Body: { sku: string; barcode?: string; serialNumbers?: string[]; locationId: string; locationScanCode?: string; quantity: string; lotCode: string; expiryDate?: string; reason?: string } }>('/api/v1/receipts', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['sku', 'locationId', 'quantity', 'lotCode'], properties: {
      sku: productLookupSchema(), barcode: { type: 'string', minLength: 1, maxLength: 80 },
      locationId: { type: 'string', minLength: 1, maxLength: 80 }, locationScanCode: { type: 'string', maxLength: 80 }, quantity: quantitySchema,
      lotCode: lotCodeSchema(), expiryDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, reason: reasonSchema,
      serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
    } } },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForLocation(principal, request.body.locationId, 'edit');
    const mutation = await inventoryMutations.receive({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, request.body);
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(mutation.result);
  });
}

export function registerOrderLifecycleRoutes(app: FastifyInstance,
  inventoryMutations: Pick<InventoryMutationRepository, 'reserveOrderBackorders' | 'cancelOrder' | 'listPickAssignees' | 'assignPickTask' | 'pickOrder' | 'packOrder' | 'voidOrderPackage' | 'shipOrder' | 'receiveCustomerReturn'>,
  warehouseAccess: Pick<WarehouseAccessRepository, 'warehouseForOrder' | 'requireWarehouseAccess' | 'warehouseForLocation'>) {
  app.post<{
    Params: { orderId: string };
    Body: {
      lines?: Array<{ lineId: string; quantity: string; serialNumbers?: string[] }>;
      locationScans?: Array<{ locationId: string; locationScanCode: string }>;
    };
  }>('/api/v1/orders/:orderId/pick', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['orderId'], properties: { orderId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: pickBodySchema,
    },
  }, async (request, reply) => {
    const principal = principalFor(request);
    const input = {
      orderId: request.params.orderId,
      lines: request.body.lines ?? null,
      ...(request.body.locationScans ? { locationScans: request.body.locationScans } : {}),
    };
    await warehouseAccess.warehouseForOrder(principal, request.params.orderId, 'edit');
    const mutation = await inventoryMutations.pickOrder({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, input);
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(mutation.result);
  });
  app.post<{
    Params: { orderId: string };
    Body: { packageCode: string; lines: Array<{ lineId: string; quantity: string; serialNumbers?: string[] }> };
  }>('/api/v1/orders/:orderId/packages', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['orderId'], properties: { orderId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: packOrderBodySchema,
    },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForOrder(principal, request.params.orderId, 'edit');
    const mutation = await inventoryMutations.packOrder({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, { orderId: request.params.orderId, ...request.body });
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(mutation.result);
  });
  app.post<{
    Params: { orderId: string; packageId: string };
    Body: { reason: string };
  }>('/api/v1/orders/:orderId/packages/:packageId/void', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['orderId', 'packageId'], properties: {
        orderId: { type: 'string', minLength: 1, maxLength: 80 }, packageId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['reason'], properties: { reason: reasonSchema } },
    },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForOrder(principal, request.params.orderId, 'edit');
    const mutation = await inventoryMutations.voidOrderPackage({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, { orderId: request.params.orderId, packageId: request.params.packageId, reason: request.body.reason });
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(mutation.result);
  });
  app.post<{ Params: { orderId: string }; Body: { packageIds: string[] } }>('/api/v1/orders/:orderId/ship', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['orderId'], properties: { orderId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: shipPackagesBodySchema,
    },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForOrder(principal, request.params.orderId, 'edit');
    const mutation = await inventoryMutations.shipOrder({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, { orderId: request.params.orderId, packageIds: request.body.packageIds });
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(mutation.result);
  });

  app.post<{ Params: { orderId: string }; Body: {
    lineId: string; lotId: string; locationId: string; locationScanCode: string; barcode?: string; quantity: string; reason: string; serialNumbers?: string[];
  } }>('/api/v1/orders/:orderId/returns', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['orderId'], properties: { orderId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['lineId', 'lotId', 'locationId', 'locationScanCode', 'quantity', 'reason'], properties: {
        lineId: { type: 'string', minLength: 1, maxLength: 80 }, lotId: { type: 'string', minLength: 1, maxLength: 80 },
        locationId: { type: 'string', minLength: 1, maxLength: 80 }, locationScanCode: { type: 'string', minLength: 1, maxLength: 80 },
        barcode: { type: 'string', maxLength: 120 }, quantity: quantitySchema, reason: reasonSchema,
        serialNumbers: { type: 'array', maxItems: 1000, items: { type: 'string', minLength: 1, maxLength: 120 } },
      } },
    },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForOrder(principal, request.params.orderId, 'edit');
    await warehouseAccess.warehouseForLocation(principal, request.body.locationId, 'edit');
    const mutation = await inventoryMutations.receiveCustomerReturn({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, request.params.orderId, request.body);
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(mutation.result);
  });
  app.get<{ Params: { warehouseId: string } }>('/api/v1/warehouses/:warehouseId/pick-assignees', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['warehouseId'], properties: {
      warehouseId: { type: 'string', minLength: 1, maxLength: 80 },
    } } },
  }, async (request) => {
    const actor = principalFor(request);
    await warehouseAccess.requireWarehouseAccess(actor, request.params.warehouseId, 'edit');
    return inventoryMutations.listPickAssignees(actor.tenantId, request.params.warehouseId);
  });
  app.patch<{ Params: { orderId: string }; Body: { assignedUserId: string | null; expectedVersion: number } }>('/api/v1/orders/:orderId/pick-task', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['orderId'], properties: {
        orderId: { type: 'string', minLength: 1, maxLength: 80 },
      } },
      body: { type: 'object', additionalProperties: false, required: ['assignedUserId', 'expectedVersion'], properties: {
        assignedUserId: { anyOf: [{ type: 'string', minLength: 1, maxLength: 80 }, { type: 'null' }] },
        expectedVersion: { type: 'integer', minimum: 1, maximum: 2_147_483_646 },
      } },
    },
  }, async (request) => {
    const actor = principalFor(request);
    return inventoryMutations.assignPickTask({ tenantId: actor.tenantId, actorId: actor.id }, request.params.orderId, {
      assignedUserId: request.body.assignedUserId, expectedVersion: request.body.expectedVersion,
    });
  });
  app.post<{ Params: { orderId: string }; Body: Record<string, never> }>('/api/v1/orders/:orderId/backorders/reserve', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['orderId'], properties: { orderId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false },
    },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForOrder(principal, request.params.orderId, 'edit');
    const mutation = await inventoryMutations.reserveOrderBackorders({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, request.params.orderId);
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(mutation.result);
  });

  app.post<{ Params: { orderId: string }; Body: Record<string, never> }>('/api/v1/orders/:orderId/cancel', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['orderId'], properties: { orderId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false },
    },
  }, async (request, reply) => {
    const principal = principalFor(request);
    await warehouseAccess.warehouseForOrder(principal, request.params.orderId, 'edit');
    const mutation = await inventoryMutations.cancelOrder({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, request.params.orderId);
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(200).send(mutation.result);
  });
}

export function registerOrderCreationRoute(app: FastifyInstance, inventoryMutations: Pick<InventoryMutationRepository, 'createOrder'>,
  warehouseAccess: Pick<WarehouseAccessRepository, 'firstEditableWarehouseId' | 'requireWarehouseAccess' | 'requireAllWarehouseAccess'>,
  customerRepository: Pick<CustomerRepository, 'findCustomerByExactName'>) {
  app.post<{
    Body: {
      customerId?: string; customerName?: string; warehouseId?: string;
      lines: Array<{ sku: string; quantity: string }>; allowBackorder?: boolean;
    };
  }>('/api/v1/orders', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['lines'], anyOf: [{ required: ['customerId'] }, { required: ['customerName'] }], properties: {
      customerId: { type: 'string', minLength: 1, maxLength: 80 },
      customerName: { type: 'string', minLength: 2, maxLength: 160 },
      warehouseId: { type: 'string', minLength: 1, maxLength: 80 },
      allowBackorder: { type: 'boolean' },
      lines: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', additionalProperties: false, required: ['sku', 'quantity'], properties: {
        sku: productLookupSchema(), quantity: quantitySchema,
      } } },
    } } },
  }, async (request, reply) => {
    const principal = principalFor(request);
    const warehouseId = request.body.warehouseId ?? await warehouseAccess.firstEditableWarehouseId(principal);
    if (!warehouseId) throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'You do not have edit access to a warehouse.', 403);
    await warehouseAccess.requireWarehouseAccess(principal, warehouseId, 'edit');
    if (!request.body.customerId && request.body.customerName) {
      const existingCustomer = await customerRepository.findCustomerByExactName(principal.tenantId, request.body.customerName);
      if (!existingCustomer) await warehouseAccess.requireAllWarehouseAccess(principal, 'edit');
    }
    const mutation = await inventoryMutations.createOrder({
      tenantId: principal.tenantId, actorId: principal.id, idempotencyKey: idempotencyKey(request),
    }, { ...request.body, warehouseId });
    if (mutation.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(mutation.result);
  });
}

export function registerCustomerRoutes(app: FastifyInstance, customerRepository: CustomerRepository,
  warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds' | 'requireAllWarehouseAccess'>) {
  app.get('/api/v1/customers', async (request) => {
    const actor = principalFor(request);
    if (hasPermission(actor.role, '*')) return customerRepository.listCustomers(actor.tenantId);
    if (hasPermission(actor.role, 'orders.write')) {
      const editableWarehouses = await warehouseAccess.accessibleWarehouseIds(actor, 'edit');
      if (editableWarehouses.size > 0) {
        return customerRepository.listCustomers(actor.tenantId, { contactWarehouseIds: [...editableWarehouses] });
      }
    }
    const visibleWarehouses = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return customerRepository.listCustomers(actor.tenantId, {
      contactWarehouseIds: [], nameWarehouseIds: [...visibleWarehouses],
    });
  });
  app.post<{ Body: CustomerInput }>('/api/v1/customers', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['name'], properties: {
      name: { type: 'string', minLength: 2, maxLength: 160 }, email: { type: 'string', maxLength: 254 },
      phone: { type: 'string', maxLength: 48 }, addressLine1: { type: 'string', maxLength: 180 },
      addressLine2: { type: 'string', maxLength: 180 }, postalCode: { type: 'string', maxLength: 24 },
      city: { type: 'string', maxLength: 100 }, region: { type: 'string', maxLength: 100 }, country: { type: 'string', maxLength: 80 },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    const result = await customerRepository.createCustomer({
      tenantId: actor.tenantId, actorId: actor.id, idempotencyKey: idempotencyKey(request),
    }, request.body);
    if (result.replayed) reply.header('Idempotency-Replayed', 'true');
    return reply.code(201).send(result.result);
  });
  app.patch<{ Params: { customerId: string }; Body: UpdateCustomerInput }>('/api/v1/customers/:customerId', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['customerId'], properties: { customerId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['version'], minProperties: 2, properties: {
        version: { type: 'integer', minimum: 1, maximum: 2_147_483_646 }, name: { type: 'string', minLength: 2, maxLength: 160 },
        email: { anyOf: [{ type: 'string', maxLength: 254 }, { type: 'null' }] },
        phone: { anyOf: [{ type: 'string', maxLength: 48 }, { type: 'null' }] },
        addressLine1: { anyOf: [{ type: 'string', maxLength: 180 }, { type: 'null' }] },
        addressLine2: { anyOf: [{ type: 'string', maxLength: 180 }, { type: 'null' }] },
        postalCode: { anyOf: [{ type: 'string', maxLength: 24 }, { type: 'null' }] },
        city: { anyOf: [{ type: 'string', maxLength: 100 }, { type: 'null' }] },
        region: { anyOf: [{ type: 'string', maxLength: 100 }, { type: 'null' }] },
        country: { anyOf: [{ type: 'string', maxLength: 80 }, { type: 'null' }] }, active: { type: 'boolean' },
      } } },
  }, async (request) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    return customerRepository.updateCustomer({ tenantId: actor.tenantId, actorId: actor.id }, request.params.customerId, request.body);
  });
}

export function registerWarehouseRequestRoutes(app: FastifyInstance, warehouseAccessRequests: WarehouseAccessRequestRepository) {
  app.get('/api/v1/warehouse-access-requests', async (request) => {
    const actor = principalFor(request);
    return runAccessRequest(() => warehouseAccessRequests.listVisible(accessRequestContext(actor)));
  });
  app.get('/api/v1/warehouse-access-requests/warehouses', async (request) => {
    const actor = principalFor(request);
    return runAccessRequest(() => warehouseAccessRequests.listWarehouseOptions(accessRequestContext(actor)));
  });
  app.post<{ Body: { warehouseId: string; accessLevel: 'view' | 'edit'; note?: string } }>('/api/v1/warehouse-access-requests', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['warehouseId', 'accessLevel'], properties: {
      warehouseId: { type: 'string', minLength: 1, maxLength: 80 },
      accessLevel: { type: 'string', enum: ['view', 'edit'] },
      note: { type: 'string', maxLength: 500 },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const result = await runAccessRequest(() => warehouseAccessRequests.create(accessRequestContext(actor), request.body));
    return reply.code(201).send(result);
  });
  app.post<{ Params: { requestId: string }; Body: { decision: 'approved' | 'denied'; reason?: string } }>('/api/v1/warehouse-access-requests/:requestId/decision', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['requestId'], properties: { requestId: { type: 'string', minLength: 1, maxLength: 64 } } },
      body: { type: 'object', additionalProperties: false, required: ['decision'], properties: {
        decision: { type: 'string', enum: ['approved', 'denied'] },
        reason: { type: 'string', minLength: 3, maxLength: 240 },
      } },
    },
  }, async (request) => {
    const actor = principalFor(request);
    return runAccessRequest(() => warehouseAccessRequests.decide(accessRequestContext(actor), request.params.requestId, request.body.decision, request.body.reason));
  });
}

export function createModuleRegistry(directory = resolve(process.cwd(), 'modules')) {
  return loadModuleDirectory(directory, {
    capabilities: moduleCapabilities,
    permissions: modulePermissions,
    commands: ['inventory.read.summary'],
    renderers: CORE_RENDERER_COMPONENTS,
  });
}

export function registerDashboardRoutes(app: FastifyInstance, moduleRegistry: ReturnType<typeof createModuleRegistry>,
  moduleLifecycle: ModuleLifecycleRepository, dashboardLayoutRepository: DashboardLayoutRepository,
  authRepository: AuthRepository, warehouseAccess: Pick<WarehouseAccessRepository, 'accessibleWarehouseIds'>,
  inventoryReadRepository: InventoryReadRepository, auditEvents: AuditEventRepository) {
  const moduleDescriptors = moduleRegistry.list();
  moduleRegistry.registerCommand('inventory.read.summary', async (_input, context) => {
    const user = await authRepository.findUserById(context.tenantId, context.actorId);
    if (!user?.active) throw new DomainError('USER_NOT_FOUND', 'User account was not found.', 404);
    if (!context.permissions.has('stock.read') || !hasPermission(user.role, 'module.invoke') || !hasPermission(user.role, 'stock.read')) {
      throw new DomainError('MODULE_PERMISSION_DENIED', 'The current account cannot use this module capability.', 403);
    }
    const actor = { id: user.id, tenantId: context.tenantId, role: user.role };
    const warehouseIds = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    const inventory = rowsForWarehouses((await inventoryReadRepository.listInventory(context.tenantId, businessDate())), warehouseIds);
    const summary = actor.role === 'admin'
      ? await inventoryReadRepository.getAdminDashboard(context.tenantId, businessDate(), isoNow())
      : scopedDashboardSummary(inventory, await inventoryReadRepository.getDashboardCounts(context.tenantId, [...warehouseIds]));
    return {
      activeSkus: Number(summary.productCount),
      unitsOnHand: String(summary.onHand),
      lowStockCount: Number(summary.lowStockCount),
      openOrderCount: Number(summary.openOrderCount),
    };
  });
  const defaultLayoutForTenant = async (targetTenantId: string): Promise<DashboardLayout> => {
    const enabledIds = new Set((await moduleLifecycle.list(targetTenantId, moduleDescriptors))
      .filter((module) => module.enabled).map((module) => module.moduleId));
    const visualModule = moduleDescriptors.find((module) => module.moduleId === 'leafypaw.inventory.stock-overview'
      && enabledIds.has(module.moduleId))
      ?? moduleDescriptors.find((module) => module.kind === 'visual' && module.renderer && enabledIds.has(module.moduleId));
    return {
      schemaVersion: 2,
      pageId: 'overview',
      widgets: visualModule?.renderer ? [{
        instanceId: visualModule.moduleId.replace(/[^A-Za-z0-9._-]/g, '-'),
        moduleId: visualModule.moduleId,
        x: 0,
        y: 0,
        width: 6,
        height: 4,
        config: structuredClone(visualModule.renderer.config),
      }] : [],
    };
  };
  const parseLayout = (value: unknown) => validateDashboardLayout(value, moduleDescriptors, (moduleId, config) => moduleRegistry.validateConfig(moduleId, config));
  const parseStoredLayout = (row: StoredDashboardLayoutRevision): DashboardLayout => {
    const layout = parseLayout(JSON.parse(row.layoutJson));
    const contentHash = layoutHash(layout);
    if (contentHash !== row.contentHash) throw new DomainError('LAYOUT_CONTENT_HASH_MISMATCH', 'A saved dashboard revision failed its integrity check.', 500);
    return layout;
  };
  const readRevision = async (targetTenantId: string, revisionId: string): Promise<DashboardLayoutRevision> => {
    const row = await dashboardLayoutRepository.getRevision(targetTenantId, revisionId);
    if (!row) throw new DomainError('LAYOUT_REVISION_NOT_FOUND', 'That dashboard revision is no longer available.', 404);
    return {
      revisionId: row.revisionId, version: row.version, status: row.status as 'draft' | 'published',
      layout: parseStoredLayout(row), createdAt: row.createdAt, createdBy: row.createdBy,
    };
  };
  const defaultPublishedRevision = async (targetTenantId: string): Promise<DashboardLayoutRevision> => ({
    revisionId: null, version: 0, status: 'default', layout: structuredClone(await defaultLayoutForTenant(targetTenantId)), createdAt: null, createdBy: null,
  });
  const getCurrentLayout = async (targetTenantId: string): Promise<DashboardLayoutRevision> => {
    const state = await dashboardLayoutRepository.getState(targetTenantId);
    return state.publishedRevisionId
      ? readRevision(targetTenantId, state.publishedRevisionId)
      : defaultPublishedRevision(targetTenantId);
  };
  const getLayoutEditorState = async (targetTenantId: string): Promise<DashboardLayoutEditorState> => {
    const state = await dashboardLayoutRepository.getState(targetTenantId);
    const [published, draft] = await Promise.all([
      state.publishedRevisionId ? readRevision(targetTenantId, state.publishedRevisionId) : defaultPublishedRevision(targetTenantId),
      state.draftRevisionId ? readRevision(targetTenantId, state.draftRevisionId) : null,
    ]);
    return {
      currentVersion: state.currentVersion,
      published,
      draft,
    };
  };
  const layoutUsesModule = (layout: DashboardLayout, moduleId: string): boolean => layout.widgets.some((widget) => widget.moduleId === moduleId);
  const moduleInUse = async (moduleId: string, targetTenantId: string): Promise<boolean> => {
    const state = await dashboardLayoutRepository.getState(targetTenantId);
    const revisionIds = [state.publishedRevisionId, state.draftRevisionId].filter((id): id is string => id !== null);
    if (state.publishedRevisionId === null && layoutUsesModule(await defaultLayoutForTenant(targetTenantId), moduleId)) return true;
    for (const revisionId of revisionIds) {
      const revision = await readRevision(targetTenantId, revisionId);
      if (layoutUsesModule(revision.layout, moduleId)) return true;
    }
    return false;
  };
  const assertLayoutModulesEnabled = async (layout: DashboardLayout, tenantId: string): Promise<void> => {
    const states = new Map((await moduleLifecycle.list(tenantId, moduleDescriptors)).map((state) => [state.moduleId, state]));
    for (const widget of layout.widgets) {
      if (!states.get(widget.moduleId)?.enabled) {
        throw new DomainError('MODULE_NOT_ENABLED', 'Enable every module used by the dashboard before saving or publishing this layout.', 409);
      }
    }
  };
  app.get('/api/v1/dashboard/layout', async (request) => getCurrentLayout(principalFor(request).tenantId));
  app.get('/api/v1/dashboard/layout/editor', async (request) => getLayoutEditorState(principalFor(request).tenantId));
  app.get('/api/v1/dashboard/layout/history', async (request): Promise<DashboardLayoutHistoryEntry[]> =>
    dashboardLayoutRepository.listHistory(principalFor(request).tenantId));
  app.put<{ Body: { expectedVersion: number; layout: unknown } }>('/api/v1/dashboard/layout', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['expectedVersion', 'layout'], properties: {
      expectedVersion: { type: 'integer', minimum: 0, maximum: 2_147_483_646 }, layout: { type: 'object' },
    } } },
  }, async (request, reply) => {
    const principal = principalFor(request);
    const layout = parseLayout(request.body.layout);
    const revision = await dashboardLayoutRepository.saveDraft({
      context: { tenantId: principal.tenantId, actorId: principal.id },
      expectedVersion: request.body.expectedVersion,
      layout,
      createdAt: isoNow(),
      assertEnabled: (candidate) => assertLayoutModulesEnabled(candidate, principal.tenantId),
    });
    return reply.code(201).send(revision);
  });
  app.post<{ Body: { expectedVersion: number; draftRevisionId: string } }>('/api/v1/dashboard/layout/publish', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['expectedVersion', 'draftRevisionId'], properties: {
      expectedVersion: { type: 'integer', minimum: 0, maximum: 2_147_483_646 }, draftRevisionId: { type: 'string', minLength: 1, maxLength: 80 },
    } } },
  }, async (request, reply) => {
    const principal = principalFor(request);
    const published = await dashboardLayoutRepository.publishDraft({
      context: { tenantId: principal.tenantId, actorId: principal.id },
      expectedVersion: request.body.expectedVersion,
      draftRevisionId: request.body.draftRevisionId,
      createdAt: isoNow(),
      validateRevision: parseStoredLayout,
      assertEnabled: (layout) => assertLayoutModulesEnabled(layout, principal.tenantId),
    });
    return reply.code(201).send(published);
  });
  app.post<{ Params: { revisionId: string }; Body: { expectedVersion: number } }>('/api/v1/dashboard/layout/restore/:revisionId', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['expectedVersion'], properties: {
      expectedVersion: { type: 'integer', minimum: 0, maximum: 2_147_483_646 },
    } } },
  }, async (request, reply) => {
    const principal = principalFor(request);
    const revision = await dashboardLayoutRepository.restorePublishedAsDraft({
      context: { tenantId: principal.tenantId, actorId: principal.id },
      expectedVersion: request.body.expectedVersion,
      revisionId: request.params.revisionId,
      createdAt: isoNow(),
      validateRevision: parseStoredLayout,
      assertEnabled: (layout) => assertLayoutModulesEnabled(layout, principal.tenantId),
    });
    return reply.code(201).send(revision);
  });
  app.get('/api/v1/modules', async (request) => {
    const principal = principalFor(request);
    const states = await moduleLifecycle.list(principal.tenantId, moduleDescriptors);
    const enabledIds = new Set(states.filter((module) => module.enabled).map((module) => module.moduleId));
    return Promise.all(states.map(async (module) => ({
      ...module,
      inUse: await moduleInUse(module.moduleId, principal.tenantId),
      requiredByEnabledModule: moduleDescriptors.some((candidate) => enabledIds.has(candidate.moduleId)
        && candidate.dependencies.some((dependency) => dependency.moduleId === module.moduleId && !dependency.optional)),
    })));
  });
  app.patch<{ Params: { moduleId: string }; Body: { enabled: boolean; expectedVersion: number } }>('/api/v1/modules/:moduleId/lifecycle', {
    schema: {
      params: { type: 'object', additionalProperties: false, required: ['moduleId'], properties: { moduleId: { type: 'string', minLength: 1, maxLength: 160 } } },
      body: { type: 'object', additionalProperties: false, required: ['enabled', 'expectedVersion'], properties: {
        enabled: { type: 'boolean' }, expectedVersion: { type: 'integer', minimum: 0, maximum: 2_147_483_646 },
      } },
    },
  }, async (request) => {
    const principal = principalFor(request);
    const state = await moduleLifecycle.setEnabled(
      { tenantId: principal.tenantId, actorId: principal.id }, moduleDescriptors,
      request.params.moduleId, request.body.enabled, request.body.expectedVersion,
      () => moduleInUse(request.params.moduleId, principal.tenantId),
    );
    const states = await moduleLifecycle.list(principal.tenantId, moduleDescriptors);
    const enabledIds = new Set(states.filter((module) => module.enabled).map((module) => module.moduleId));
    return {
      ...state,
      inUse: await moduleInUse(state.moduleId, principal.tenantId),
      requiredByEnabledModule: moduleDescriptors.some((candidate) => enabledIds.has(candidate.moduleId)
        && candidate.dependencies.some((dependency) => dependency.moduleId === state.moduleId && !dependency.optional)),
    };
  });
  app.get<{ Params: { moduleId: string } }>('/api/v1/modules/:moduleId/data', async (request) => {
    const principal = principalFor(request);
    if (!moduleDescriptors.some((module) => module.moduleId === request.params.moduleId)) {
      throw new DomainError('MODULE_NOT_FOUND', 'The requested module is not installed.', 404);
    }
    if (!(await moduleLifecycle.list(principal.tenantId, moduleDescriptors)).find((module) => module.moduleId === request.params.moduleId)?.enabled) {
      throw new DomainError('MODULE_NOT_ENABLED', 'This module is not enabled for the current tenant.', 403);
    }
    const permissions = new Set(modulePermissions.filter((permission) => hasPermission(principal.role, permission)));
    const data = await moduleRegistry.renderData(request.params.moduleId, {
      tenantId: principal.tenantId,
      actorId: principal.id,
      permissions,
    });
    await auditEvents.append({
      tenantId: principal.tenantId, actorId: principal.id, action: 'module.action.invoke',
      resourceType: 'module', resourceId: request.params.moduleId, details: { action: 'render' }, occurredAt: isoNow(),
    });
    return data;
  });

}

type ServerOptions = {
  mailRelay?:MailRelay;
  observeApiRoute?: (method:string,url:string,schema:unknown)=>void;
  webRoot?: string;
  localReorderTimer?:boolean;
  dbPath?: string; logger?: boolean; moduleDirectory?: string; tenantId?: string; tenantProvisionerTenantIds?: readonly string[];
  trustedProxyIps?: readonly string[];
  allowedHostnames?: readonly string[]; allowedOrigins?: readonly string[]; totpKeyHex?: string; mfaPolicy?: string; bootstrapToken?: string; containerMode?: boolean; secureCookies?: boolean;
};

function sqliteApi(dataPath: string, tenantId: string, moduleDescriptors: readonly ModuleDescriptor[]) {
  const db = createDatabase(dataPath, 'wizard');
  const warehouseAccess = new SqliteWarehouseAccessRepository(db);
  const auditEvents = new SqliteAuditEventRepository(db);
  const brainProviderSettings = new SqliteBrainProviderSettingsRepository(db, auditEvents);
  const dashboardLayoutRepository = new SqliteDashboardLayoutRepository(db, auditEvents);
  if (!db.prepare('SELECT 1 FROM tenants WHERE id = ?').get(tenantId)) {
    db.close();
    throw new Error(`Configured Squirrel tenant "${tenantId}" does not exist in the database.`);
  }
  const knownTenantIds = (db.prepare('SELECT id FROM tenants ORDER BY id').all() as Row[]).map((row) => String(row.id));
  dashboardLayoutRepository.initializeTenants(knownTenantIds, isoNow());
  const moduleLifecycle = new SqliteModuleLifecycleRepository(db, auditEvents);
  for (const knownTenantId of knownTenantIds) moduleLifecycle.initializeTenant(knownTenantId, moduleDescriptors);
  const authRepository = new SqliteAuthRepository(db, (event) => auditEvents.append(event));
  const warehouseAccessRequests = new SqliteWarehouseAccessRequestRepository(db, auditEvents);
  const inventoryMutations = new SqliteInventoryMutationRepository(db, auditEvents);
  const inventoryReadRepository = new SqliteInventoryReadRepository(db);
  const catalogRepository = new SqliteCatalogRepository(db, auditEvents);
  const procurementRepository = new SqliteProcurementRepository(db, auditEvents);
  const productSupplierRepository = new SqliteProductSupplierRepository(db, auditEvents);
  const customerRepository = new SqliteCustomerRepository(db, auditEvents);
  const workflowQueue = new SqliteWorkflowQueueRepository(db);
  const connectorRuns = new SqliteConnectorRunRepository(db);
  const recallTraceRepository = new SqliteRecallTraceRepository(db);
  const workflowDefinitions = new SqliteWorkflowDefinitionRepository(db, auditEvents, workflowQueue);
  const workflowRuntime = new SqliteWorkflowRuntimeRepository(db, auditEvents, workflowQueue);
  const tenantProvisioning = new SqliteTenantProvisioningRepository(
    db,
    auditEvents,
    (newTenantId) => {
      dashboardLayoutRepository.initializeTenantWithinTransaction(newTenantId, isoNow());
      moduleLifecycle.initializeTenantWithinTransaction(newTenantId, moduleDescriptors);
    },
  );
  return {
    driver: 'sqlite' as const,
    historyStore:sqliteHistory(db),
    confirmations:sqliteConfirmations(db,auditEvents),
    reorders:sqliteReorders(db),
    messages:sqliteMessages(db,auditEvents),
    resetPreview: (id: string) => sqliteResetPreview(db, id),
    close: () => db.close(),
    health: async () => ({ status: 'ok', mode: 'tenant-scoped-local-sqlite', database: 'sqlite' }),
    warehouseAccess, auditEvents, brainProviderSettings, dashboardLayoutRepository, moduleLifecycle,
    authRepository, warehouseAccessRequests, inventoryReadRepository, catalogRepository, procurementRepository,
    productSupplierRepository, customerRepository, recallTraceRepository, workflowDefinitions, tenantProvisioning,
    workflowQueue: () => workflowQueue, connectorRuns: () => connectorRuns, workflowRuntime: () => workflowRuntime,
    orders: inventoryMutations, quality: inventoryMutations, counts: inventoryMutations, purchaseMutations: inventoryMutations,
    receipts: inventoryMutations, transfers: inventoryMutations, repair: new SqliteInventoryRepairRepository(db),
  };
}

// Synchronous constructor for isolated local profiles. The CLI uses the asynchronous driver selector.
export function buildServer(options: ServerOptions = {}): FastifyInstance {
  const config = options.dbPath === undefined ? databaseConfig() : { driver:'sqlite' as const, path:options.dbPath };
  if (config.driver !== 'sqlite') throw new DatabaseConfigurationError('Use buildConfiguredServer for PostgreSQL.');
  const tenantId = options.tenantId ?? process.env.SQUIRREL_TENANT_ID ?? DEMO_TENANT_ID;
  const registry = createModuleRegistry(options.moduleDirectory);
  const services = sqliteApi(config.path, tenantId, registry.list());
  try {
    return assembleServer(options, tenantId, registry, services);
  } catch (error) {
    services.close();
    throw error;
  }
}

export async function buildConfiguredServer(options: Omit<ServerOptions, 'dbPath' | 'tenantId'> = {}) {
  const config = databaseConfig();
  if (config.driver === 'sqlite') return buildServer({ ...options, dbPath: config.path });
  const registry = createModuleRegistry(options.moduleDirectory);
  const services = await postgresApi(config, registry.list());
  try {
    return assembleServer(options, config.tenantId, registry, services);
  } catch (error) {
    await services.close();
    throw error;
  }
}

function assembleServer(options: ServerOptions, tenantId: string, moduleRegistry: ReturnType<typeof createModuleRegistry>,
  services: ReturnType<typeof sqliteApi> | Awaited<ReturnType<typeof postgresApi>>): FastifyInstance {
  const { warehouseAccess, auditEvents, brainProviderSettings, dashboardLayoutRepository, moduleLifecycle,
    authRepository, warehouseAccessRequests, inventoryReadRepository, catalogRepository, procurementRepository,
    productSupplierRepository, customerRepository, recallTraceRepository, workflowDefinitions, tenantProvisioning,
    workflowQueue, connectorRuns, workflowRuntime } = services;
  const tenantProvisionerTenantIds = parseTenantProvisionerTenantIds(
    options.tenantProvisionerTenantIds ?? process.env.SQUIRREL_TENANT_PROVISIONER_IDS,
  );
  const allowedHostnames = options.allowedHostnames ?? parseAllowedHostnames(process.env.SQUIRREL_ALLOWED_HOSTS);
  const allowedOrigins = options.allowedOrigins ?? parseAllowedOrigins(process.env.SQUIRREL_ALLOWED_ORIGINS);
  const proxyPeers = parseProxyPeers(options.trustedProxyIps ?? process.env.SQUIRREL_TRUSTED_PROXY_IPS);
  if (proxyPeers.size && (!allowedOrigins.length || allowedOrigins.some(origin=>!origin.startsWith('https://')))) {
    throw new Error('Proxy mode requires explicit HTTPS origins in SQUIRREL_ALLOWED_ORIGINS.');
  }
  const bootstrapToken = options.bootstrapToken ?? process.env.SQUIRREL_BOOTSTRAP_TOKEN;
  const containerMode = options.containerMode ?? process.env.SQUIRREL_CONTAINER_MODE === 'true';
  const secureCookies = allowedOrigins.some((origin) => origin.startsWith('https://'))
    || (options.secureCookies ?? process.env.SQUIRREL_SECURE_COOKIES === 'true');
  const app = Fastify({ logger: options.logger ?? process.env.NODE_ENV !== 'test', bodyLimit: 256 * 1024, requestTimeout: 15_000 });
  if (options.observeApiRoute) app.addHook('onRoute',route=>{
    if (!route.url.startsWith('/api/')) return;
    for (const method of [route.method].flat()) {
      if (method!=='HEAD') options.observeApiRoute!(method,route.url,structuredClone(route.schema ?? {}));
    }
  });
  app.addHook('onSend', async (request, reply, payload) => {
    reply
      .header('Content-Security-Policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'")
      .header('Referrer-Policy', 'strict-origin-when-cross-origin')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'DENY')
      .header('Permissions-Policy', 'camera=(self), geolocation=(), microphone=()');
    if (request.protocol === 'https') reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    return payload;
  });
  const historyLog=createBrainHistory(services.historyStore);
  const environmentBrainProvider = providerFromEnvironment();
  const environmentBrainIsRemote = environmentBrainProvider.provider?.remote ?? environmentMayUseRemoteProvider();
  const profiles=remoteProfiles();
  const environmentUrl=process.env.SQUIRREL_AI_BASE_URL??'';
  const tenantBrainProvider = async (targetTenantId:string) => {
    const {local:localConfiguration,destination}=await brainProviderSettings.selection(targetTenantId);
    if(destination){
      const entry=profiles.find(p=>p.tenantId===targetTenantId&&p.choice.destination===destination);
      const unavailable:ProviderSetup={status:'misconfigured',provider:null,issue:'External profile unavailable. Select a provider again.'};
      return {provider:entry?.setup??unavailable,source:'tenant',localConfiguration,destination,profile:entry?.choice.profile};
    }
    if(localConfiguration)return {provider:providerFromLocalConfiguration(localConfiguration),source:'tenant',localConfiguration,destination:null};
    const active=environmentBrainProvider.provider;
    return {provider:environmentBrainProvider,source:'environment',localConfiguration:null,
      destination:active?.remote?destinationId(targetTenantId,'environment',active.id,environmentUrl,active.model):null};
  };
  const brainStatus=(configured:Awaited<ReturnType<typeof tenantBrainProvider>>,tenantId:string)=>{
    const {provider,destination}=configured;
    return {status:provider.status,providerId:provider.provider?.id??null,model:provider.provider?.model??null,
      remote:provider.provider?.remote??false,...(destination?{destination}:{}),
      ...(provider.provider?.remote&&historyLog.retention(tenantId)?{historyDays:historyLog.retention(tenantId)}:{}),
      ...(configured.profile?{profile:configured.profile}:{})};
  };
  const brainConfiguration=async(tenantId:string)=>{
    const current=await tenantBrainProvider(tenantId);
    return {source:current.source,localConfiguration:current.localConfiguration,active:brainStatus(current,tenantId),historyDays:historyLog.retention(tenantId),
      remoteChoices:profiles.filter(p=>p.tenantId===tenantId).map(p=>p.choice),
      environment:{status:environmentBrainProvider.status,providerId:environmentBrainProvider.provider?.id??null,
        model:environmentBrainProvider.provider?.model??null,remote:environmentBrainIsRemote}};
  };
  const requireBrainAdmin = (actor: AuthPrincipal): void => {
    if (actor.role !== 'admin') throw new DomainError('ADMIN_REQUIRED', 'Only an administrator can manage Squirrel Brain settings.', 403);
  };
  const brainRequests = new Map<string, number[]>();
  const brainCheckRequests = new Map<string, number[]>();
  app.setErrorHandler(errorHandler);
  app.addHook('onClose', async () => { await services.close(); });
  const moduleDescriptors = moduleRegistry.list();
  const brainTools = buildBrainTools(catalogRepository, warehouseAccess, inventoryReadRepository, recallTraceRepository, procurementRepository);
  const receiving=receivingTool(services.quality,warehouseAccess);
  registerAuth(app, authRepository, {
    resetPreview: services.resetPreview,
    tenantId, warehouseAccess, allowedHostnames, allowedOrigins, proxyPeers,
    ...(bootstrapToken !== undefined ? { bootstrapToken } : {}),
    totpKeyHex: options.totpKeyHex ?? process.env.SQUIRREL_TOTP_KEY ?? '',
    mfaPolicy: options.mfaPolicy ?? process.env.SQUIRREL_MFA_POLICY ?? 'optional',
    bootstrapTokenRequired: containerMode || services.driver === 'postgres',
    secureCookies,
  });
  registerConfirmations(app,services.confirmations,warehouseAccess);
  registerAgentTools(app,{
    catalog:catalogRepository, access:warehouseAccess, auth:authRepository, reads:[...brainTools,receiving.tool],
    proposals:[
      ()=>buildProductCreateProposalTool({catalog:catalogRepository}),
      expectedSku=>buildProductUpdateProposalTool({catalog:catalogRepository,expectedSku}),
      expectedSku=>buildInternalBarcodeProposalTool({catalog:catalogRepository,expectedSku}),
    ],
    async inventory(actor){
      const allowed=await warehouseAccess.accessibleWarehouseIds(actor,'view');
      return rowsForWarehouses(await inventoryReadRepository.listInventory(actor.tenantId,businessDate(),[...allowed]),allowed);
    },
    async lookup(actor,query,mode,locale,tool) {
      const visible=await this.inventory(actor);
      const request={mode,query,...(tool==='inventory.handling'?{handling:true as const}:{})};
      const matches=stockMatches(await catalogRepository.listProducts(actor.tenantId),visible,request);
      if(matches.length>1) return {status:'clarification_needed',prompt:stockPrompt(matches,request,locale),
        choices:matches.slice(0,5).map(({sku,name})=>({sku,name})),more:matches.length>5};
      if(!matches.length) return {status:'ok',result:[]};
      const rows=visible.filter(row=>row.productId===matches[0]!.id);
      return {status:'ok',result:request.handling?handlingSummary(rows):new StockEvidence(rows).toJSON()};
    },
  });
  if(options.localReorderTimer && services.driver==='sqlite') {
    let ticking=false;
    const timer=setInterval(async ()=>{
      if(ticking) return;
      ticking=true;
      try { await tickReorders(services.reorders,tenantId); }
      catch { app.log.warn('Local reorder check failed. Retrying on the next tick.'); }
      finally { ticking=false; }
    },15_000);
    timer.unref();
    app.addHook('onClose',async()=>{clearInterval(timer);});
  }
  const reorderPath='/api/v1/warehouses/:warehouseId/reorder-schedule';
  type ReorderParams={warehouseId:string};
  const reorderParams={type:'object',additionalProperties:false,required:['warehouseId'],
    properties:{warehouseId:{type:'string',minLength:1,maxLength:80}}};
  app.get<{Params:ReorderParams}>(reorderPath,{schema:{params:reorderParams}},async request=>{
    const actor=principalFor(request);
    await warehouseAccess.requireWarehouseAccess(actor,request.params.warehouseId,'edit');
    return services.reorders(actor.tenantId,tx=>schedule(tx,actor.tenantId,request.params.warehouseId,actor.id));
  });
  app.put<{Params:ReorderParams;Body:ScheduleSettings}>(reorderPath,{schema:{params:reorderParams,body:{
    type:'object',additionalProperties:false,required:['revision','intervalMinutes','limit'],properties:{
      revision:{type:'string',maxLength:36},intervalMinutes:{type:'integer',minimum:0,maximum:43200},limit:quantitySchema
    }}}},async request=>{
    const actor=principalFor(request);
    await warehouseAccess.requireWarehouseAccess(actor,request.params.warehouseId,'edit');
    return services.reorders(actor.tenantId,tx=>schedule(tx,actor.tenantId,request.params.warehouseId,actor.id,request.body));
  });
  app.post<{Params:ReorderParams;Body:ReorderApproval}>(reorderPath+'/reject',
    {schema:{params:reorderParams,body:reorderReferenceSchema}},async request=>{
    const actor=principalFor(request);
    await warehouseAccess.requireWarehouseAccess(actor,request.params.warehouseId,'edit');
    return services.reorders(actor.tenantId,tx=>decideReorder(tx,actor.tenantId,request.params.warehouseId,actor.id,request.body));
  });
  registerMessages(app,services.messages);
  registerTenantProvisioningRoutes(app, tenantProvisioning, tenantProvisionerTenantIds);
  registerWarehouseRequestRoutes(app, warehouseAccessRequests);
  registerWorkflowDefinitionRoutes(app, workflowDefinitions);
  registerWorkflowRuntimeRoutes(app, workflowRuntime,options.mailRelay ?? configuredMailRelay(),
    async tenant=>(await tenantBrainProvider(tenant)).provider.provider);
  registerOutboxRoutes(app, workflowQueue);
  registerConnectorRunRoutes(app, connectorRuns);

  app.get('/api/v1/health', async () => services.health());
  app.get<{Querystring:{locale?:'de'|'en'}}>('/api/v1/help',{
    schema:{querystring:{type:'object',additionalProperties:false,properties:{locale:{type:'string',enum:['de','en']}}}},
  },async(request,reply)=>{
    const actor=principalFor(request);
    const locale=request.query.locale ?? 'en';
    reply.header('Cache-Control','private, no-store');
    return squirrelHelpGuides.map(guide=>({
      id:guide.id,keywords:guide.keywords,allowed:hasPermission(actor.role,guide.permission),
      ...guideForRole(guide,actor.role,locale),
    }));
  });

  registerBrainHistory(app,historyLog,auditEvents);
  app.get('/api/v1/brain/quotas',async (request,reply)=>{
    reply.header('Cache-Control','no-store');
    const actor=principalFor(request);
    const {destination,provider}=await tenantBrainProvider(actor.tenantId);
    if(!destination||!provider.provider?.remote) return {destination:null,accounts:[]};
    const accounts=await brainProviderSettings.quotas({kind:'list',tenantId:actor.tenantId,destination,
      ...(actor.role==='admin'?{}:{userId:actor.id})});
    return {destination,currentUserId:actor.id,accounts};
  });
  app.put<{Body:{userId:string;destination:string;dailyLimit:number}}>('/api/v1/brain/quotas',{
    schema:{body:{type:'object',additionalProperties:false,required:['userId','destination','dailyLimit'],properties:{
      userId:{type:'string',minLength:1,maxLength:200},destination:{type:'string',pattern:'^[a-f0-9]{64}$'},
      dailyLimit:{type:'integer',minimum:0,maximum:10000000},
    }}},
    preValidation:async request=>{
      if(!Number.isSafeInteger(request.body?.dailyLimit)||typeof request.body.userId!=='string'||typeof request.body.destination!=='string')
        throw new DomainError('AI_LIMIT_INVALID','Choose a user and destination and enter a whole number.',400);
    },
  },async request=>{
    const actor=principalFor(request);
    requireBrainAdmin(actor);
    const {destination,provider}=await tenantBrainProvider(actor.tenantId);
    if(!destination||!provider.provider?.remote||destination!==request.body.destination)
      throw new DomainError('AI_PROVIDER_CHANGED','Review the active external provider.',409);
    const [account]=await brainProviderSettings.quotas({kind:'limit',actorId:actor.id,tenantId:actor.tenantId,
      destination,userId:request.body.userId,dailyLimit:request.body.dailyLimit});
    if(!account) throw new DomainError('AI_ACCOUNT_UNKNOWN','Choose an active account in this workspace.',404);
    return account;
  });
  app.get('/api/v1/brain/status',async request=>{
    const {tenantId}=principalFor(request);
    return brainStatus(await tenantBrainProvider(tenantId),tenantId);
  });
  app.get('/api/v1/brain/configuration',async request=>{
    const actor=principalFor(request);
    requireBrainAdmin(actor);
    return brainConfiguration(actor.tenantId);
  });
  app.put<{Body:{destination:string;confirmRemote:boolean}}>('/api/v1/brain/configuration/remote',{
    schema:{body:{type:'object',additionalProperties:false,required:['destination','confirmRemote'],properties:{
      destination:{type:'string',pattern:'^[a-f0-9]{64}$'},confirmRemote:{type:'boolean'}
    }}},
    preValidation:async request=>{
      if(!request.body||request.body.confirmRemote!==true)throw new DomainError('AI_REMOTE_CONFIRMATION_REQUIRED','Confirm external processing.',428);
      if(Object.keys(request.body).some(k=>!['destination','confirmRemote'].includes(k)))
        throw new DomainError('AI_PROVIDER_CONFIG_INVALID','Only a configured destination can be selected.',400);
    }
  },async request=>{
    const actor=principalFor(request);
    requireBrainAdmin(actor);
    const profile=profiles.find(p=>p.tenantId===actor.tenantId&&p.choice.destination===request.body.destination);
    if(!profile)throw new DomainError('AI_PROVIDER_CONFIG_INVALID','External profile unavailable.',400);
    const {destination,model,profile:name}=profile.choice;
    await brainProviderSettings.saveRemote({tenantId:actor.tenantId,actorId:actor.id},{destination,profile:name,model},isoNow());
    return brainConfiguration(actor.tenantId);
  });
  app.put<{ Body: LocalBrainProviderConfiguration }>('/api/v1/brain/configuration/local', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['providerKind', 'baseUrl', 'model'], properties: {
      providerKind: { type: 'string', enum: ['openai-compatible', 'ollama'] },
      baseUrl: { type: 'string', minLength: 1, maxLength: 500 },
      model: { type: 'string', minLength: 1, maxLength: 200 },
    } } },
    preValidation: async (request) => {
      const body = request.body as Record<string, unknown>;
      if (body && Object.keys(body).some((key) => !['providerKind', 'baseUrl', 'model'].includes(key))) {
        throw new DomainError('AI_PROVIDER_CONFIG_INVALID', 'Only provider kind, local endpoint and model can be saved here.', 400);
      }
    },
  }, async (request) => {
    const actor = principalFor(request);
    requireBrainAdmin(actor);
    const localConfiguration: LocalBrainProviderConfiguration = {
      providerKind: request.body.providerKind,
      baseUrl: request.body.baseUrl.trim(),
      model: request.body.model.trim(),
    };
    const validated = providerFromLocalConfiguration(localConfiguration);
    if (validated.status !== 'ready') {
      throw new DomainError('AI_PROVIDER_CONFIG_INVALID', validated.issue ?? 'The local model configuration is invalid.', 400);
    }
    await brainProviderSettings.saveLocal({ tenantId: actor.tenantId, actorId: actor.id }, localConfiguration, isoNow());
    return brainConfiguration(actor.tenantId);
  });
  app.post<{ Body: { confirmRemote?: boolean } }>('/api/v1/brain/configuration/reset', {
    schema: { body: { type: 'object', additionalProperties: false, properties: { confirmRemote: { type: 'boolean' } } } },
  }, async (request) => {
    const actor = principalFor(request);
    requireBrainAdmin(actor);
    const current = await tenantBrainProvider(actor.tenantId);
    if (current.source === 'tenant' && environmentBrainIsRemote && request.body.confirmRemote !== true) {
      throw new DomainError('AI_REMOTE_CONFIRMATION_REQUIRED', 'Confirm switching to the externally hosted environment provider.', 428);
    }
    await brainProviderSettings.reset({ tenantId: actor.tenantId, actorId: actor.id }, {
      environmentProviderId: environmentBrainProvider.provider?.id ?? environmentBrainProvider.status,
      remote: environmentBrainIsRemote,
    }, isoNow());
    return brainConfiguration(actor.tenantId);
  });
  app.post<{ Body: { confirmRemote?: boolean;destination?:string } }>('/api/v1/brain/check', {
    schema: { body: { type: 'object', additionalProperties: false, properties: { confirmRemote: { type: 'boolean' },destination:{type:'string',pattern:'^[a-f0-9]{64}$'} } } },
  }, async (request) => {
    const actor = principalFor(request);
    const now = Date.now();
    const rateLimitKey = `${actor.tenantId}:${actor.id}`;
    const previous = brainCheckRequests.get(rateLimitKey) ?? [];
    const recent = previous.filter((occurredAt) => now - occurredAt < 60_000);
    if (recent.length >= 3) throw new DomainError('AI_RATE_LIMITED', 'Please wait before checking Squirrel Brain again.', 429);
    recent.push(now);
    brainCheckRequests.set(rateLimitKey, recent);
    if (brainCheckRequests.size > 200) {
      for (const [key, timestamps] of brainCheckRequests) {
        if (timestamps.every((occurredAt) => now - occurredAt >= 60_000)) brainCheckRequests.delete(key);
      }
    }

    const requestId = randomUUID();
    const startedAt = now;
    const selection=await tenantBrainProvider(actor.tenantId);
    const configured=selection.provider;
    if((request.body.destination || (configured.provider?.remote && request.body.confirmRemote)) && selection.destination!==request.body.destination)
      throw new DomainError('AI_PROVIDER_CHANGED','Review the external provider before testing.',409);
    const provider = configured.status === 'ready' ? configured.provider : null;
    if (!provider) {
      if (configured.status === 'not_configured') {
        await audit(auditEvents, actor.tenantId, 'brain.provider_check', 'brain_provider_check', requestId, {
          outcome: 'not_configured', durationMs: 0,
        }, actor.id);
        return {
          status: 'not_configured' as const, remote: false, providerId: null, model: null,
          connected: false, toolCalling: false, durationMs: 0,
        };
      }
      const durationMs = Date.now() - startedAt;
      await audit(auditEvents, actor.tenantId, 'brain.provider_check', 'brain_provider_check', requestId, {
        outcome: 'failed', errorCode: 'AI_PROVIDER_UNAVAILABLE', durationMs,
      }, actor.id);
      return {
        status: 'failed' as const, remote: false, providerId: null, model: null,
        connected: false, toolCalling: false, durationMs, errorCode: 'AI_PROVIDER_UNAVAILABLE' as const,
      };
    }
    if (provider.remote && request.body.confirmRemote !== true) {
      await audit(auditEvents, actor.tenantId, 'brain.provider_check', 'brain_provider_check', requestId, {
        providerId: provider.id, model: provider.model, remote: true,
        outcome: 'remote_confirmation_required', durationMs: 0,
      }, actor.id);
      throw new DomainError('AI_REMOTE_CONFIRMATION_REQUIRED', 'Confirm the remote provider check before sending its synthetic probe.', 428);
    }

    let completion: Awaited<ReturnType<typeof provider.complete>>;
    try {
      completion = await provider.complete({
        messages: [
          { role: 'system', content: 'This is a provider health check. Do not reveal or request any real data. If tools are available, call the health probe with {"ok":true}.' },
          { role: 'user', content: 'Run the synthetic provider health check now.' },
        ],
        tools: [{
          name: 'squirrel_health_probe',
          description: 'A no-side-effect synthetic capability probe. Call it once with ok set to true.',
          parameters: {
            type: 'object', additionalProperties: false, required: ['ok'],
            properties: { ok: { type: 'boolean', const: true } },
          },
        }],
      });
    } catch (issue) {
      const errorCode = issue instanceof BrainProviderError ? issue.code : 'AI_PROVIDER_UNAVAILABLE';
      const durationMs = Date.now() - startedAt;
      await audit(auditEvents, actor.tenantId, 'brain.provider_check', 'brain_provider_check', requestId, {
        providerId: provider.id, model: provider.model, remote: provider.remote,
        outcome: 'failed', errorCode, durationMs,
      }, actor.id);
      return {
        status: 'failed' as const, remote: provider.remote, providerId: provider.id, model: provider.model,
        connected: false, toolCalling: false, durationMs, errorCode,
      };
    }
    const toolCall = completion.toolCalls.length === 1 ? completion.toolCalls[0] : undefined;
    const args = toolCall?.arguments !== null && typeof toolCall?.arguments === 'object' && !Array.isArray(toolCall.arguments)
      ? toolCall.arguments as Record<string, unknown> : null;
    const toolCalling = toolCall?.name === 'squirrel_health_probe'
      && args !== null && Object.keys(args).length === 1 && args.ok === true;
    const durationMs = Date.now() - startedAt;
    await audit(auditEvents, actor.tenantId, 'brain.provider_check', 'brain_provider_check', requestId, {
      providerId: provider.id, model: provider.model, remote: provider.remote,
      outcome: toolCalling ? 'ready' : 'tool_calling_unavailable', connected: true, toolCalling, durationMs,
    }, actor.id);
    return {
      status: 'ready' as const, remote: provider.remote, providerId: provider.id, model: provider.model,
      connected: true, toolCalling, durationMs,
    };
  });
  app.post<{ Body: { message: string; locale?: 'de' | 'en'; localOnly?:boolean; destination?:string; historyDays?:number; history?: BrainConversationMessage[] } }>('/api/v1/brain/assist', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['message'], properties: {
      message: { type: 'string', minLength: 1, maxLength: 1_000 }, locale: { type: 'string', enum: ['de', 'en'] },
      destination:{type:'string',pattern:'^[a-f0-9]{64}$'},
      historyDays:{type:'integer',minimum:0,maximum:30},
      localOnly: { type:'boolean' },
      history: { type: 'array', maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['role', 'content'], properties: {
        role: { type: 'string', enum: ['user', 'assistant'] }, content: { type: 'string', minLength: 1, maxLength: 1_000 },
      } } },
    } } },
  }, async (request) => {
    const actor = principalFor(request);
    const message = request.body.message.trim();
    if (!message) throw new DomainError('AI_MESSAGE_REQUIRED', 'Enter a message for Squirrel Brain.', 400);
    const locale = request.body.locale ?? 'en';
    const helpQuery=helpQuestion(message);
    const shipment = shipmentQuestion(message, request.body.history ?? [], locale);
    const valuation = valuationQuestion(message,locale,request.body.history ?? []);
    const stockRequest=stockQuestion(message,locale,request.body.history ?? []);
    const handling=handlingCommand(message);
    const queue=receivingQuestion(message);
    const traceRequest = traceQuestion(message,locale,request.body.history ?? []);
    if (request.body.localOnly && !helpQuery && !shipment && !valuation && !traceRequest && !stockRequest && !handling && !queue)
      throw new DomainError('LOCAL_CONTEXT_EXPIRED','Repeat the full local report question.',409);
    const selection = helpQuery || shipment || valuation || traceRequest || stockRequest || handling || queue ? null : await tenantBrainProvider(actor.tenantId);
    const configured=selection?.provider;
    if(configured?.provider?.remote && (request.body.historyDays??0)!==historyLog.retention(actor.tenantId))
      throw new DomainError('AI_PROVIDER_CHANGED','Review external history retention before sending.',409);
    if(selection && (configured?.provider?.remote||request.body.destination) && request.body.destination!==selection.destination)
      throw new DomainError('AI_PROVIDER_CHANGED','Review the external provider before sending. Reload Squirrel Brain.',409);
    if (configured && configured.status !== 'ready') {
      return { status: configured.status, answer: null, providerId: null, usedTools: [] };
    }
    const now = Date.now();
    const rateLimitKey = `${actor.tenantId}:${actor.id}`;
    const previous = brainRequests.get(rateLimitKey) ?? [];
    const recent = previous.filter((occurredAt) => now - occurredAt < 60_000);
    if (recent.length >= 12) throw new DomainError('AI_RATE_LIMITED', 'Please wait before asking Squirrel again.', 429);
    recent.push(now);
    brainRequests.set(rateLimitKey, recent);
    if (brainRequests.size > 200) {
      for (const [key, timestamps] of brainRequests) {
        if (timestamps.every((occurredAt) => now - occurredAt >= 60_000)) brainRequests.delete(key);
      }
    }

    const requestId = randomUUID();
    const startedAt = now;
    try {
      if (helpQuery && hasPermission(actor.role,helpSearchTool.permission)) {
        const [guide]=helpSearchTool.execute({query:helpQuery},actor,locale);
        const usedTools=[helpSearchTool.definition.name];
        await audit(auditEvents,actor.tenantId,'brain.assist','brain_request',requestId,{
          providerId:'squirrel-local',usedTools,outcome:'answered',durationMs:Date.now()-startedAt,
        },actor.id);
        const answer=[guide!.topic,guide!.instruction,guide!.audience].filter(Boolean).join('\n\n');
        return {status:'answered',answer,providerId:'squirrel-local',usedTools};
      }
      if(queue){
        if(!hasPermission(actor.role,receiving.tool.permission))throw new DomainError('FORBIDDEN','Stock access required.',403);
        const answer=queue==='clarify'
          ?(locale==='de'?'Welches Lager meinst du? Zum Beispiel „Offene Wareneingänge Lager MAIN“.'
            :'Which warehouse do you mean? Try “Receiving queue warehouse MAIN”.')
          :await receiving.answer(queue,actor,locale);
        const usedTools=queue==='clarify'?[]:[receiving.tool.definition.name];
        await audit(auditEvents,actor.tenantId,'brain.assist','brain_request',requestId,{
          providerId:'squirrel-local',usedTools,outcome:queue==='clarify'?'clarification':'answered',durationMs:Date.now()-startedAt,
        },actor.id);
        return {status:'answered',answer,providerId:'squirrel-local',usedTools};
      }
      if(handling){
        if(!hasPermission(actor.role,'catalog.manage'))throw new DomainError('FORBIDDEN','Catalog management required.',403);
        await warehouseAccess.requireAllWarehouseAccess(actor,'edit');
        const de=locale==='de';
        let answer=de?'Welche SKU, Kennzeichnung und gegebenenfalls Charge meinst du? Zum Beispiel „Markiere SKU MOSS-001 Charge L-01 als zerbrechlich“.'
          :'Which SKU, marker and optional lot do you mean? For example, “Mark SKU MOSS-001 lot L-01 as fragile”.';
        let handlingProposal:HandlingDraft|undefined;
        let unchanged=false;
        const usedTools:string[]=[];
        if(handling!=='clarify'){
          const allowed=await warehouseAccess.accessibleWarehouseIds(actor,'view');
          const rows=rowsForWarehouses(await inventoryReadRepository.listInventory(actor.tenantId,businessDate(),[...allowed]),allowed);
          usedTools.push('product.propose_handling');
          try{
            handlingProposal=markerDraft(rows,handling);
            answer=de?'Prüfe den Geltungsbereich und die Kennzeichnungen. Der Entwurf ist noch nicht gespeichert.'
              :'Review the scope and markers. This draft has not been saved.';
          }catch(issue){
            if(!(issue instanceof DomainError))throw issue;
            if(issue.code==='HANDLING_TARGET_NOT_FOUND')answer=de?'Bitte prüfe die genaue SKU und gegebenenfalls die Chargennummer im Bestand.'
              :'Check the exact SKU and any lot code in Inventory.';
            else if(issue.code==='HANDLING_UNCHANGED'){
              unchanged=true;
              answer=de?'Diese Kennzeichnung hat bereits den gewünschten Stand.':'This marker already has the requested state.';
            }
            else throw issue;
          }
        }
        await audit(auditEvents,actor.tenantId,'brain.assist','brain_request',requestId,{
          providerId:'squirrel-local',usedTools,outcome:handlingProposal?'proposal_ready':unchanged?'answered':'clarification',
          ...(handlingProposal?{productId:handlingProposal.productId,lotId:handlingProposal.lotId??null,
            expectedVersion:handlingProposal.expectedVersion}:{}),durationMs:Date.now()-startedAt,
        },actor.id);
        return {status:'answered',answer,providerId:'squirrel-local',usedTools,handlingProposal};
      }
      if (stockRequest) {
        const allowed=await warehouseAccess.accessibleWarehouseIds(actor,'view');
        const visible=rowsForWarehouses(await inventoryReadRepository.listInventory(actor.tenantId,businessDate(),[...allowed]),allowed);
        const result=answerStock(await catalogRepository.listProducts(actor.tenantId),visible,stockRequest,locale);
        const usedTools=[stockRequest.handling?'inventory.handling':'inventory.search'];
        await audit(auditEvents,actor.tenantId,'brain.assist','brain_request',requestId,{
          providerId:'squirrel-local',usedTools,outcome:result.clarification?'clarification':'answered',durationMs:Date.now()-startedAt,
        },actor.id);
        return {status:'answered',answer:result.answer,providerId:'squirrel-local',usedTools};
      }
      if (traceRequest) {
        const result=traceRequest.question ? {answer:traceRequest.question,clarification:true}
          : await answerTrace(recallTraceRepository,actor.tenantId,
            [...await warehouseAccess.accessibleWarehouseIds(actor,'view')],traceRequest,locale);
        const usedTools=traceRequest.question ? [] : ['inventory.trace'];
        await audit(auditEvents,actor.tenantId,'brain.assist','brain_request',requestId,{
          providerId:'squirrel-local',usedTools,outcome:result.clarification?'clarification':'answered',durationMs:Date.now()-startedAt,
        },actor.id);
        return {status:'answered',answer:result.answer,providerId:'squirrel-local',usedTools};
      }
      if (valuation) {
        if (!hasPermission(actor.role,'procurement.manage')) throw new DomainError('FORBIDDEN','Procurement access required.',403);
        const usedTools:string[] = [];
        let answer = valuation.question;
        if ('warehouseCode' in valuation && !answer) {
          const code = valuation.warehouseCode;
          const id = code ? await warehouseAccess.visibleWarehouseIdByCode(actor,code) : undefined;
          if (code && !id) throw new DomainError('WAREHOUSE_ACCESS_DENIED','Warehouse unavailable.',403);
          const report = await valuationFor(inventoryReadRepository,warehouseAccess,actor,id,valuation.asOf);
          const de = locale==='de';
          answer = [
            code || (de ? 'Alle sichtbaren Lager' : 'All visible warehouses'),
            ...(report.asOfUtc ? [(de ? 'Tagesende ' : 'End of day ')+report.asOfUtc+' UTC'] : []),
            de ? 'Geschätzter Lagerwert zum letzten Bestelleingang je Artikel und Lager, einschließlich ungeprüfter Ware.'
              : 'Estimated stock value at the last purchase receipt cost per product and warehouse, including uninspected stock.',
            ...report.subtotals.map(row=>row.currency+' · '+salesMoney(row.valueMinor,row.currency,locale)),
            (de ? 'Bewertete Positionen ' : 'Priced lines ')+(report.lines.length-report.missing)
              +(de ? ' · Ohne Wert ' : ' · Unpriced ')+report.missing,
          ].join('\n');
          usedTools.push('reports.valuation');
        }
        await audit(auditEvents,actor.tenantId,'brain.assist','brain_request',requestId,{
          providerId:'squirrel-local',usedTools,outcome:usedTools.length?'answered':'clarification',durationMs:Date.now()-startedAt,
        },actor.id);
        return { status:'answered',answer,providerId:'squirrel-local',usedTools };
      }
      if (shipment) {
        if (!hasPermission(actor.role, 'orders.read')) throw new DomainError('FORBIDDEN', 'Order access required.', 403);
        const usedTools: string[] = [];
        let answer: string;
        if ('question' in shipment) {
          answer = shipment.question;
        } else {
          const dates = movementPeriodRange(shipment.period, shipment.from, shipment.to);
          const warehouseId = shipment.warehouseCode
            ? await warehouseAccess.visibleWarehouseIdByCode(actor, shipment.warehouseCode) : undefined;
          const report = await salesFor(inventoryReadRepository, warehouseAccess, actor,
            { ...dates, ...(warehouseId ? { warehouseId } : {}) });
          usedTools.push('reports.sales');
          const de = locale === 'de';
          const scope = shipment.warehouseCode ?? (de ? 'Alle sichtbaren Lager' : 'All visible warehouses');
          const title = de ? 'Geschätzte Versandwerte nach Retouren' : 'Estimated shipment values after returns';
          const lines = [title, scope + ' · ' + dates.from + ' – ' + dates.to + ' UTC'];
          if (!report.lines.length) lines.push(de ? 'Keine Versand- oder Retourenbuchungen.' : 'No shipments or returns.');
          for (const { currency, missing, amounts } of report.totals) {
            if (!amounts) {
              lines.push(currency + ' · ' + (de ? 'Keine Summe. Positionen ohne Preis oder Steuersatz' : 'Total withheld. Lines missing price or tax rate') + ' · ' + missing);
              continue;
            }
            const money = (minor: string) => salesMoney(minor, currency, locale);
            lines.push(currency + ' · ' + (de ? 'Netto ' : 'Net ') + money(amounts.net) + ' · '
              + (de ? 'Steuer ' : 'Tax ') + money(amounts.tax) + ' · ' + (de ? 'Brutto ' : 'Gross ') + money(amounts.gross));
          }
          answer = lines.join('\n');
        }
        await audit(auditEvents, actor.tenantId, 'brain.assist', 'brain_request', requestId, {
          providerId: 'squirrel-local', usedTools, outcome: usedTools.length ? 'answered' : 'clarification', durationMs: Date.now() - startedAt,
        }, actor.id);
        return { status: 'answered', answer, providerId: 'squirrel-local', usedTools };
      }
      if (!configured) throw new DomainError('AI_PROVIDER_UNAVAILABLE', 'No model configured.', 503);
      const provider = configured.provider;
      const history = request.body.history ?? [];
      const clarification = selectedClarificationContext(message, history);
      const proposalIntent = clarification?.originalRequest ?? message;
      let proposalTool: BrainProposalTool | undefined;
      const wantsDashboardLayout = dashboardProposalRequested(proposalIntent);
      const wantsWorkflow = workflowProposalRequested(proposalIntent);
      const wantsPurchaseOrderCreate = purchaseOrderCreateProposalRequested(proposalIntent);
      const requestedPurchaseOrderNumber = clarification
        ? exactPurchaseOrderNumberFromMessage(clarification.selectedOption) : exactPurchaseOrderNumberFromMessage(message);
      const requestedOrderNumber = clarification
        ? exactOrderNumberFromMessage(clarification.selectedOption) : exactOrderNumberFromMessage(message);
      const requestedProductSku = clarification
        ? exactProductSkuFromMessage(clarification.selectedOption) : exactProductSkuFromMessage(message);
      const wantsPurchaseOrderCancel = clarification
        ? purchaseOrderCancelIntentRequested(proposalIntent) && requestedPurchaseOrderNumber !== null
        : purchaseOrderCancelProposalRequested(message);
      const wantsOrderCancel = clarification
        ? orderCancelIntentRequested(proposalIntent) && requestedOrderNumber !== null
        : orderCancelProposalRequested(message);
      const wantsOrderCreate = orderCreateProposalRequested(proposalIntent);
      const wantsInternalBarcode = internalBarcodeProposalRequested(proposalIntent);
      const wantsProductCreate = productCreationProposalRequested(proposalIntent);
      const wantsProductUpdate = productUpdateProposalRequested(proposalIntent);
      const wantsUserCreate = userCreateProposalRequested(proposalIntent);
      if (hasPermission(actor.role, 'orders.write') && wantsOrderCancel && !wantsOrderCreate && !wantsPurchaseOrderCreate && !wantsPurchaseOrderCancel
        && !wantsWorkflow && !wantsDashboardLayout && !wantsInternalBarcode && !wantsProductCreate && !wantsProductUpdate && !wantsUserCreate) {
        proposalTool = buildOrderCancelProposalTool({ inventoryReadRepository, expectedOrderNumber: requestedOrderNumber ?? '', warehouseAccess });
      } else if (hasPermission(actor.role, 'procurement.manage') && wantsPurchaseOrderCancel && requestedPurchaseOrderNumber
        && !wantsPurchaseOrderCreate && !wantsOrderCreate && !wantsWorkflow && !wantsDashboardLayout
        && !wantsInternalBarcode && !wantsProductCreate && !wantsProductUpdate && !wantsUserCreate) {
        proposalTool = buildPurchaseOrderCancelProposalTool({ catalog: catalogRepository, procurement: procurementRepository, warehouseAccess, expectedOrderNumber: requestedPurchaseOrderNumber });
      } else if (hasPermission(actor.role, 'procurement.manage') && wantsPurchaseOrderCreate && !wantsPurchaseOrderCancel && !wantsWorkflow && !wantsDashboardLayout
        && !wantsInternalBarcode && !wantsProductCreate && !wantsProductUpdate && !wantsUserCreate) {
        proposalTool = buildPurchaseOrderCreateProposalTool({ catalog: catalogRepository, procurement: procurementRepository, warehouseAccess });
      } else if (hasPermission(actor.role, 'orders.write') && wantsOrderCreate && !wantsOrderCancel && !wantsPurchaseOrderCreate && !wantsWorkflow && !wantsDashboardLayout
        && !wantsInternalBarcode && !wantsProductCreate && !wantsProductUpdate && !wantsUserCreate) {
        proposalTool = buildOrderCreateProposalTool({ catalog: catalogRepository, customers: customerRepository, warehouseAccess });
      } else if (hasPermission(actor.role, 'users.manage') && wantsUserCreate && !wantsWorkflow && !wantsDashboardLayout
        && !wantsInternalBarcode && !wantsProductCreate && !wantsProductUpdate) {
        proposalTool = buildUserCreateProposalTool({ auth: authRepository, catalog: catalogRepository });
      } else if (hasPermission(actor.role, 'catalog.manage') && wantsProductUpdate && requestedProductSku
        && !wantsWorkflow && !wantsDashboardLayout && !wantsUserCreate) {
        await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
        proposalTool = buildProductUpdateProposalTool({ catalog: catalogRepository, expectedSku: requestedProductSku });
      } else if (hasPermission(actor.role, 'catalog.manage') && wantsProductCreate && !wantsWorkflow && !wantsDashboardLayout && !wantsUserCreate) {
        await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
        proposalTool = buildProductCreateProposalTool({ catalog: catalogRepository });
      } else if (hasPermission(actor.role, 'catalog.manage') && wantsInternalBarcode && requestedProductSku
        && !wantsProductCreate && !wantsProductUpdate && !wantsWorkflow && !wantsDashboardLayout && !wantsUserCreate) {
        await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
        proposalTool = buildInternalBarcodeProposalTool({ catalog: catalogRepository, expectedSku: requestedProductSku });
      } else if (hasPermission(actor.role, 'dashboard.manage') && wantsDashboardLayout && !wantsWorkflow && !wantsInternalBarcode && !wantsUserCreate) {
        const layoutState = await dashboardLayoutRepository.getState(actor.tenantId);
        const enabledIds = new Set((await moduleLifecycle.list(actor.tenantId, moduleDescriptors))
          .filter((module) => module.enabled).map((module) => module.moduleId));
        proposalTool = buildDashboardProposalTool({
          modules: moduleDescriptors.filter((module) => module.kind === 'visual' && module.renderer && enabledIds.has(module.moduleId)),
          expectedVersion: layoutState.currentVersion,
          validateLayout: (value) => validateDashboardLayout(value, moduleDescriptors,
            (moduleId, config) => moduleRegistry.validateConfig(moduleId, config)),
          assertEnabled: (layout) => {
            if (layout.widgets.some((widget) => !enabledIds.has(widget.moduleId))) {
              throw new DomainError('MODULE_NOT_ENABLED', 'Enable every module used by the dashboard before saving or publishing this layout.', 409);
            }
          },
        });
      } else if (hasPermission(actor.role, 'workflow.manage') && wantsWorkflow && !wantsDashboardLayout && !wantsInternalBarcode && !wantsUserCreate) {
        proposalTool = buildWorkflowProposalTool();
      }
      const requestTools = requestedOrderNumber
        ? [...brainTools, buildOrderStatusTool({ inventoryReadRepository, expectedOrderNumber: requestedOrderNumber, warehouseAccess })]
        : brainTools;
      if(provider.remote){
        if(!selection?.destination) throw new DomainError('AI_PROVIDER_CHANGED','Review the active external provider.',409);
        const {countTokens}=await import('gpt-tokenizer/encoding/o200k_base');
        const count=(text:string)=>countTokens(text,{disallowedSpecial:new Set<string>()});
        const tokens=history.reduce((sum,entry)=>sum+count(entry.content),count(message));
        const scope={tenantId:actor.tenantId,userId:actor.id,destination:selection.destination};
        const [charged]=await brainProviderSettings.quotas({...scope,kind:'charge',tokens});
        if(!charged){
          const [current]=await brainProviderSettings.quotas({...scope,kind:'list'});
          if(!current||current.dailyLimit===0) throw new DomainError('AI_REMOTE_FORBIDDEN','External model access requires an administrator grant.',403);
          throw new DomainError('AI_QUOTA_EXCEEDED','This request exceeds your remaining daily input tokens.',429);
        }
      }
      const result = await historyLog.record({tenantId:actor.tenantId,actorId:actor.id,id:requestId,profile:selection?.profile},
        provider,message,active=>answerWithReadTools({
        provider:active,
        actor,
        locale: request.body.locale ?? 'en',
        message,
        history,
        tools: requestTools,
        ...(proposalTool ? { proposal: proposalTool } : {}),
      }));
      await audit(auditEvents, actor.tenantId, 'brain.assist', 'brain_request', requestId, {
        providerId: result.providerId, model: result.model, usedTools: result.usedTools,
        outcome: result.proposal ? 'proposal_ready' : (result.renderer==='trace-choice' || result.renderer==='stock-choice') ? 'clarification' : 'answered', durationMs: Date.now() - startedAt,
        ...(result.proposal ? {
          proposalKind: result.proposal.kind,
          ...(!['users.create', 'orders.create', 'orders.cancel', 'procurement.purchase_order.create', 'procurement.purchase_order.cancel'].includes(result.proposal.kind) ? {
            proposalHash: createHash('sha256').update(stable(result.proposal.kind === 'dashboard.layout'
              ? result.proposal.layout : result.proposal.kind === 'workflow.definition' ? result.proposal.definition : result.proposal)).digest('hex'),
          } : {}),
          ...(result.proposal.kind === 'dashboard.layout' ? { proposalExpectedVersion: result.proposal.expectedVersion } : {}),
          ...(result.proposal.kind === 'catalog.internal_barcode' ? {
            proposalExpectedVersion: result.proposal.expectedVersion,
            proposalProductId: result.proposal.productId,
          } : {}),
          ...(result.proposal.kind === 'procurement.purchase_order.cancel' ? {
            proposalExpectedVersion: result.proposal.expectedVersion,
          } : {}),
        } : {}),
      }, actor.id);
      return {
        status: 'answered', answer: result.answer, providerId: result.providerId, usedTools: result.usedTools,
        ...(result.renderer ? {renderer:result.renderer} : {}),
        ...(result.proposal?.kind === 'dashboard.layout' ? {
          layoutProposal: { expectedVersion: result.proposal.expectedVersion, layout: result.proposal.layout },
        } : {}),
        ...(result.proposal?.kind === 'workflow.definition' ? {
          workflowProposal: { definition: result.proposal.definition },
        } : {}),
        ...(result.proposal?.kind === 'catalog.internal_barcode' ? {
          internalBarcodeProposal: {
            productId: result.proposal.productId, sku: result.proposal.sku, productName: result.proposal.productName,
            expectedVersion: result.proposal.expectedVersion, currentInternalBarcode: result.proposal.currentInternalBarcode,
            internalBarcode: result.proposal.internalBarcode,
          },
        } : {}),
        ...(result.proposal?.kind === 'catalog.product_create' ? {
          productCreateProposal: {
            sku: result.proposal.sku, name: result.proposal.name, category: result.proposal.category,
            uom: result.proposal.uom, reorderPoint: result.proposal.reorderPoint, safetyStock: result.proposal.safetyStock, maxStock: result.proposal.maxStock, trackingMode: result.proposal.trackingMode, rotationPolicy: result.proposal.rotationPolicy,
            ...(result.proposal.tags === undefined ? {} : { tags: result.proposal.tags }),
          },
        } : {}),
        ...(result.proposal?.kind === 'catalog.product_update' ? {
          productUpdateProposal: {
            productId: result.proposal.productId, sku: result.proposal.sku, expectedVersion: result.proposal.expectedVersion,
            current: result.proposal.current, changes: result.proposal.changes,
          },
        } : {}),
        ...(result.proposal?.kind === 'users.create' ? {
          userCreateProposal: {
            username: result.proposal.username, displayName: result.proposal.displayName, role: result.proposal.role,
            warehouseGrants: result.proposal.warehouseGrants,
          },
        } : {}),
        ...(result.proposal?.kind === 'orders.create' ? {
          orderCreateProposal: {
            customerId: result.proposal.customerId, customerName: result.proposal.customerName,
            warehouseId: result.proposal.warehouseId, warehouseCode: result.proposal.warehouseCode,
            warehouseName: result.proposal.warehouseName, lines: result.proposal.lines,
          },
        } : {}),
        ...(result.proposal?.kind === 'orders.cancel' ? {
          orderCancelProposal: {
            orderId: result.proposal.orderId, orderNumber: result.proposal.orderNumber,
            customerName: result.proposal.customerName, warehouseId: result.proposal.warehouseId,
            warehouseCode: result.proposal.warehouseCode, warehouseName: result.proposal.warehouseName,
            lines: result.proposal.lines,
          },
        } : {}),
        ...(result.proposal?.kind === 'procurement.purchase_order.create' ? {
          purchaseOrderCreateProposal: {
            supplierId: result.proposal.supplierId, supplierName: result.proposal.supplierName,
            warehouseId: result.proposal.warehouseId, warehouseCode: result.proposal.warehouseCode,
            warehouseName: result.proposal.warehouseName, expectedDate: result.proposal.expectedDate,
            lines: result.proposal.lines,
          },
        } : {}),
        ...(result.proposal?.kind === 'procurement.purchase_order.cancel' ? {
          purchaseOrderCancelProposal: {
            purchaseOrderId: result.proposal.purchaseOrderId, orderNumber: result.proposal.orderNumber,
            supplierName: result.proposal.supplierName, warehouseId: result.proposal.warehouseId,
            warehouseCode: result.proposal.warehouseCode, warehouseName: result.proposal.warehouseName,
            status: result.proposal.status, expectedVersion: result.proposal.expectedVersion, lines: result.proposal.lines,
          },
        } : {}),
      };
    } catch (issue) {
      const failureCode = issue instanceof DomainError ? issue.code : issue instanceof BrainProviderError ? issue.code : 'AI_PROVIDER_UNAVAILABLE';
      await audit(auditEvents, actor.tenantId, 'brain.assist', 'brain_request', requestId, {
        providerId: configured?.provider.id ?? 'squirrel-local', model: configured?.provider.model ?? null,
        outcome: 'failed', failureCode, durationMs: Date.now() - startedAt,
      }, actor.id);
      if (issue instanceof BrainProviderError) throw new DomainError(issue.code, issue.message, 502);
      throw issue;
    }
  });
  registerStockReadRoutes(app, inventoryReadRepository, warehouseAccess);
  registerDashboardRoutes(app, moduleRegistry, moduleLifecycle, dashboardLayoutRepository,
    authRepository, warehouseAccess, inventoryReadRepository, auditEvents);
  app.get('/api/v1/products', async (request) => {
    const actor = principalFor(request);
    return catalogRepository.listProducts(actor.tenantId);
  });
  registerProductSupplierRoutes(app, productSupplierRepository, warehouseAccess);
  app.get<{ Querystring: { format: ProductImportFormat } }>('/api/v1/bridge/products/export', {
    schema: { querystring: { type: 'object', additionalProperties: false, required: ['format'], properties: { format: { type: 'string', enum: ['csv', 'json'] } } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const products = await catalogRepository.listProducts(actor.tenantId);
    if (products.length > 5000) throw new DomainError('PRODUCT_EXPORT_TOO_LARGE', 'Export is limited to 5,000 active products per request.', 413);
    if (request.query.format === 'json') {
      reply.type('application/json; charset=utf-8').header('Content-Disposition', 'attachment; filename="squirrel-products.json"');
      return reply.send(exportProductsJson(products, formatQuantity));
    }
    reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="squirrel-products.csv"');
    return reply.send(exportProductsCsv(products, formatQuantity));
  });
  registerProductImportRoutes(app, connectorRuns, catalogRepository, warehouseAccess);
  app.get('/api/v1/warehouses', async (request) => {
    const actor = principalFor(request);
    const warehouses = await catalogRepository.listWarehouses(actor.tenantId);
    const levels = await warehouseAccess.warehouseAccessLevels(actor);
    return warehouses.flatMap((warehouse) => {
      const accessLevel = levels.get(warehouse.id);
      return accessLevel ? [{ ...warehouse, accessLevel }] : [];
    });
  });
  app.get('/api/v1/locations', async (request) => {
    const actor = principalFor(request);
    const locations = await catalogRepository.listLocations(actor.tenantId);
    const allowed = await warehouseAccess.accessibleWarehouseIds(actor, 'view');
    return locations.filter((location) => allowed.has(location.warehouseId));
  });
  app.get('/api/v1/catalog', async (request) => {
    const actor = principalFor(request);
    const catalog = await catalogRepository.getCatalog(actor.tenantId);
    const levels = await warehouseAccess.warehouseAccessLevels(actor);
    const allWarehouseIds = catalog.warehouses.map((warehouse) => warehouse.id);
    return {
      ...catalog,
      productNamePolicy:await catalogRepository.namePolicy(actor.tenantId),
      canManageSharedCatalog: actor.role === 'admin'
        || (allWarehouseIds.length > 0 && allWarehouseIds.every((warehouseId) => levels.get(warehouseId) === 'edit')),
      warehouses: catalog.warehouses.flatMap((warehouse) => {
        const accessLevel = levels.get(warehouse.id);
        return accessLevel ? [{ ...warehouse, accessLevel }] : [];
      }),
      locations: catalog.locations.filter((location) => levels.has(location.warehouseId)),
    };
  });
  app.post<{ Body: { code: string; name: string; timezone: string } }>('/api/v1/warehouses', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['code', 'name', 'timezone'], properties: {
      code: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$' },
      name: { type: 'string', minLength: 1, maxLength: 120 },
      timezone: { type: 'string', minLength: 1, maxLength: 64 },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    if (actor.role !== 'admin') throw new DomainError('ADMIN_REQUIRED', 'Only an administrator can create a warehouse.', 403);
    const warehouse = await catalogRepository.createWarehouse({ tenantId: actor.tenantId, actorId: actor.id }, request.body);
    return reply.code(201).send(warehouse);
  });
  app.post<{ Body: { sku: string; name: string; category: string; uom: string; reorderPoint: string; safetyStock?: string; maxStock?: string | null; rotationPolicy?: 'fefo' | 'fifo' | 'lifo'; barcode?: string; internalBarcode?: string; tags?: string[]; unitVolumeCm3?: number; salePrice?: string; taxRateBps?: number; taxProfile?: TaxProfile; trackingMode?: 'none' | 'lot' | 'serial' } }>('/api/v1/products', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['sku', 'name', 'category', 'uom', 'reorderPoint'], properties: {
      sku: { type: 'string', minLength: 1, maxLength: 48, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,47}$' },
      name: { type: 'string', minLength: 1, maxLength: 120 },
      category: { type: 'string', minLength: 1, maxLength: 80 },
      uom: { type: 'string', minLength: 1, maxLength: 16, pattern: '^[A-Za-z0-9._-]+$' },
      reorderPoint: { ...quantitySchema, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
      safetyStock: { ...quantitySchema, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
      maxStock: { anyOf: [{ ...quantitySchema, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' }, { type: 'null' }] },
      rotationPolicy: { type: 'string', enum: ['fefo', 'fifo', 'lifo'] },
      barcode: { type: 'string', minLength: 1, maxLength: 80 },
      internalBarcode: { type: 'string', minLength: 19, maxLength: 19, pattern: '^SQ-[0-9A-F]{16}$' },
      tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 40 } },
      unitVolumeCm3: { type: 'integer', minimum: 1, maximum: 9_000_000_000_000 },
      salePrice: { type: 'string', minLength: 1, maxLength: 16, pattern: '^(?:0|[1-9][0-9]{0,11})(?:\\.[0-9]{1,3})?$' },
      taxProfile: taxProfileSchema, taxRateBps: { type: 'integer', minimum: 0, maximum: 10000 },
      trackingMode: { type: 'string', enum: ['none', 'lot', 'serial'] },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    const product = await catalogRepository.createProduct({ tenantId: actor.tenantId, actorId: actor.id }, request.body);
    return reply.code(201).send(product);
  });

  app.patch<{ Params: { productId: string }; Body: { version: number; name?: string; category?: string; reorderPoint?: string; safetyStock?: string; maxStock?: string | null; rotationPolicy?: 'fefo' | 'fifo' | 'lifo'; barcode?: string | null; internalBarcode?: string | null; tags?: string[]; unitVolumeCm3?: number | null; salePrice?: string | null; taxRateBps?: number | null; taxProfile?: TaxProfile | null; active?: boolean } }>('/api/v1/products/:productId', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['productId'], properties: { productId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['version'], minProperties: 2, properties: {
        version: { type: 'integer', minimum: 1, maximum: 2_147_483_646 },
        name: { type: 'string', minLength: 1, maxLength: 120 }, category: { type: 'string', minLength: 1, maxLength: 80 },
        reorderPoint: { ...quantitySchema, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
        safetyStock: { ...quantitySchema, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' },
        maxStock: { anyOf: [{ ...quantitySchema, pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]{1,3})?$' }, { type: 'null' }] },
        rotationPolicy: { type: 'string', enum: ['fefo', 'fifo', 'lifo'] },
        barcode: { anyOf: [{ type: 'string', minLength: 1, maxLength: 80 }, { type: 'null' }] },
        internalBarcode: { anyOf: [{ type: 'string', minLength: 19, maxLength: 19, pattern: '^SQ-[0-9A-F]{16}$' }, { type: 'null' }] },
        tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 40 } },
        unitVolumeCm3: { type: ['integer','null'], minimum: 1, maximum: 9_000_000_000_000 },
        salePrice: { anyOf: [{ type: 'string', minLength: 1, maxLength: 16, pattern: '^(?:0|[1-9][0-9]{0,11})(?:\\.[0-9]{1,3})?$' }, { type: 'null' }] },
        // A numeric anyOf branch would coerce null to zero before the null branch runs.
        taxProfile: { anyOf: [taxProfileSchema, { type: 'null' }] }, taxRateBps: { type: ['integer','null'], minimum: 0, maximum: 10000 }, active: { type: 'boolean' },
      } } },
  }, async (request) => {
    const actor = principalFor(request);
    await warehouseAccess.requireAllWarehouseAccess(actor, 'edit');
    return catalogRepository.updateProduct({ tenantId: actor.tenantId, actorId: actor.id }, request.params.productId, request.body);
  });

  app.post<{Params:{productId:string};Body:{version:number;confirmSku:string}}>('/api/v1/products/:productId/purge',{
    schema:{body:{type:'object',additionalProperties:false,required:['version','confirmSku'],properties:{
      version:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},
      confirmSku:{type:'string',minLength:1,maxLength:80},
    }}},
  },async request=>{
    const actor=principalFor(request);
    if(actor.role!=='admin') throw new DomainError('FORBIDDEN','Administrator access required.',403);
    await warehouseAccess.requireAllWarehouseAccess(actor,'edit');
    await catalogRepository.purgeProduct({tenantId:actor.tenantId,actorId:actor.id},
      request.params.productId,request.body.version,request.body.confirmSku);
    return {deleted:true};
  });

  registerHandlingRoute(app,catalogRepository,warehouseAccess);

  app.post<{ Body: { code: string; name: string; kind: 'receiving' | 'storage' | 'pick-face' | 'shipping' | 'quarantine' | 'zone' | 'aisle' | 'rack'; warehouseId?: string; parentId?: string | null; capacityCm3?: number } }>('/api/v1/locations', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['code', 'name', 'kind'], properties: {
      code: { type: 'string', minLength: 1, maxLength: 32, pattern: '^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$' },
      name: { type: 'string', minLength: 1, maxLength: 120 },
      kind: { type: 'string', enum: ['receiving', 'storage', 'pick-face', 'shipping', 'quarantine', 'zone', 'aisle', 'rack'] },
      warehouseId: { type: 'string', minLength: 1, maxLength: 80 },
      parentId: { anyOf: [{ type: 'string', minLength: 1, maxLength: 80 }, { type: 'null' }] },
      capacityCm3: { type: 'integer', minimum: 1, maximum: 9_000_000_000_000 },
    } } },
  }, async (request, reply) => {
    const actor = principalFor(request);
    const parentWarehouseId = request.body.parentId
      ? await catalogRepository.getLocationWarehouseId(actor.tenantId, request.body.parentId) ?? ''
      : '';
    const defaultWarehouseId = await warehouseAccess.firstEditableWarehouseId(actor);
    const targetWarehouseId = request.body.warehouseId ?? (parentWarehouseId || defaultWarehouseId || '');
    if (!targetWarehouseId) throw new DomainError('WAREHOUSE_ACCESS_DENIED', 'Select a warehouse where you have edit access.', 403);
    await warehouseAccess.requireWarehouseAccess(actor, targetWarehouseId, 'edit');
    const location = await catalogRepository.createLocation({ tenantId: actor.tenantId, actorId: actor.id }, request.body);
    return reply.code(201).send(location);
  });

  app.patch<{ Params: { locationId: string }; Body: { version: number; name?: string; active?: boolean; parentId?: string | null; capacityCm3?: number | null } }>('/api/v1/locations/:locationId', {
    schema: { params: { type: 'object', additionalProperties: false, required: ['locationId'], properties: { locationId: { type: 'string', minLength: 1, maxLength: 80 } } },
      body: { type: 'object', additionalProperties: false, required: ['version'], minProperties: 2, properties: {
        version: { type: 'integer', minimum: 1, maximum: 2_147_483_646 }, name: { type: 'string', minLength: 1, maxLength: 120 }, active: { type: 'boolean' },
        parentId: { anyOf: [{ type: 'string', minLength: 1, maxLength: 80 }, { type: 'null' }] },
        capacityCm3: { anyOf: [{ type: 'integer', minimum: 1, maximum: 9_000_000_000_000 }, { type: 'null' }] },
      } } },
  }, async (request) => {
    const actor = principalFor(request);
    await warehouseAccess.warehouseForLocation(actor, request.params.locationId, 'edit');
    return catalogRepository.updateLocation({ tenantId: actor.tenantId, actorId: actor.id }, request.params.locationId, request.body);
  });
  registerCustomerRoutes(app, customerRepository, warehouseAccess);
  registerProcurementRoutes(app, procurementRepository, services.purchaseMutations, warehouseAccess);
  registerQualityRoutes(app, services.quality, warehouseAccess);
  registerCountRoutes(app, services.counts, warehouseAccess);
  registerInventoryRepairRoute(app, services.repair);
  registerRecallTraceRoute(app, recallTraceRepository, warehouseAccess);
  registerReceiptRoute(app, services.receipts, warehouseAccess);

  registerTransferRoute(app, services.transfers, warehouseAccess);

  registerOrderCreationRoute(app, services.orders, warehouseAccess, customerRepository);
  registerOrderLifecycleRoutes(app, services.orders, warehouseAccess);

  const webRoot = options.webRoot ?? resolve(process.cwd(), 'apps', 'web', 'dist');
  if (existsSync(webRoot)) {
    app.register(async (web) => {
      // Only routes registered inside this child serve the public login shell.
      web.addHook('onRoute', (route) => {
        route.config = { ...route.config, squirrelWebAsset: true };
      });
      await web.register(fastifyStatic, { root: webRoot, prefix: '/', wildcard: false, globIgnore: ['api/**'] });
      web.get('/*', async (request, reply) => {
        if (request.url.startsWith('/assets/')) return reply.code(404).send();
        return reply.type('text/html').sendFile('index.html');
      });
    });
  }

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const host = process.env.SQUIRREL_HOST ?? '127.0.0.1';
  const port = Number(process.env.SQUIRREL_PORT ?? 3001);
  assertSafeBindConfiguration(host, process.env.SQUIRREL_CONTAINER_MODE === 'true');
  let app: FastifyInstance | undefined;
  try {
    app = await buildConfiguredServer();
    const address = await app.listen({ host, port });
    console.info('Squirrel API listening at ' + address);
    const stop = () => { void app?.close(); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    await app?.close();
    console.error('Squirrel API startup failed:', error instanceof DatabaseConfigurationError
      ? error.message : 'Check database connectivity, runtime grants, migrations and listen address.');
    process.exitCode = 1;
  }
}

export function assertSafeBindConfiguration(host: string, containerMode: boolean): void {
  if (host === '127.0.0.1' || host === '::1') return;
  if (host === '0.0.0.0' && containerMode) return;
  throw new Error('The Squirrel server binds only to localhost. Wildcard binding is allowed only with SQUIRREL_CONTAINER_MODE=true for a loopback-published container.');
}
