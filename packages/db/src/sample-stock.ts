export const products = [
  { id: 'product-moss', sku: 'MOSS-001', name: 'Forest Moss Planter', category: 'Planters', uom: 'each', point: 12_000 },
  { id: 'product-sprout', sku: 'SPROUT-024', name: 'Seedling Tray · 24 cell', category: 'Propagation', uom: 'each', point: 8_000 },
  { id: 'product-soil', sku: 'SOIL-010', name: 'Organic Potting Mix · 10 L', category: 'Growing media', uom: 'bag', point: 15_000 },
  { id: 'product-pruner', sku: 'TOOL-PRN-02', name: 'Compact Garden Pruner', category: 'Tools', uom: 'each', point: 5_000 },
];
export const opening = [
  ['product-moss', 'loc-a01', 34_000], ['product-moss', 'loc-a02', 11_000],
  ['product-sprout', 'loc-a01', 18_000], ['product-sprout', 'loc-a02', 7_000],
  ['product-soil', 'loc-a01', 29_000], ['product-soil', 'loc-a02', 6_000],
  ['product-pruner', 'loc-a01', 13_000], ['product-pruner', 'loc-a02', 5_000],
] as const;
