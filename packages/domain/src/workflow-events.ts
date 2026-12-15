import type { WorkflowTrigger } from './workflows.ts';

// Examples mirror the scalar fields emitted by both audit repositories.
const product = { sku: 'MOSS-001', category: 'Plants', reorderPoint: '5', safetyStock: '2', rotationPolicy: 'fefo' };
export const workflowEventPresets = [
  { eventType: 'inventory.count.post', label: 'flowCountPosted', aggregateType: 'inventory_movement',
    details: { sku: product.sku, location: 'A-01-01', lotCode: 'DEMO-01', counted: '11', variance: '-1', movementRole: 'net' } },
  { eventType: 'catalog.product.create', label: 'flowProductCreated', aggregateType: 'product', details: { ...product, uom: 'each' } },
  { eventType: 'catalog.product.update', label: 'flowProductUpdated', aggregateType: 'product', details: { ...product, name: 'Forest moss', active: true } },
  { eventType: 'catalog.product.import', label: 'flowProductImported', aggregateType: 'product', details: { ...product, uom: 'each', rowNumber: 2 } },
  { eventType: 'orders.create_and_reserve', label: 'flowSalesOrderCreated', aggregateType: 'order',
    details: {orderNumber:'SO-74AC0102',warehouseCode:'WH-MAIN',reservationCount:2,backorderLineCount:1,backorderedQuantity:'3'} },
  { eventType: 'procurement.purchase_order.create', label: 'flowPurchaseOrderCreated', aggregateType: 'purchase_order',
    details: {orderNumber:'PO-82BC0604',warehouseCode:'WH-MAIN'} },
] as const;

export function workflowEventPreset(trigger: WorkflowTrigger) {
  return 'eventType' in trigger ? workflowEventPresets.find(item => item.eventType === trigger.eventType) : undefined;
}
