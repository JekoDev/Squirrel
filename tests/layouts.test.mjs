import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { resolveWidgetPlacement, validateDashboardLayout } from '../packages/layouts/src/index.ts';
import { loadModuleDirectory } from '../packages/modules/src/index.ts';

const moduleRoot = fileURLToPath(new URL('../modules/', import.meta.url));
const modules = loadModuleDirectory(moduleRoot, {
  capabilities: ['inventory.read'], permissions: ['stock.read'], commands: ['inventory.read.summary'], renderers: ['metric-card'],
}).list();
const registry = loadModuleDirectory(moduleRoot, {
  capabilities: ['inventory.read'], permissions: ['stock.read'], commands: ['inventory.read.summary'], renderers: ['metric-card'],
});

function widget(instanceId, x, moduleId = 'leafypaw.inventory.stock-overview') {
  const module = modules.find((item) => item.moduleId === moduleId);
  return {
    instanceId, moduleId, x, y: 0, width: 6, height: 4,
    config: structuredClone(module.renderer.config),
  };
}

const baseLayout = { schemaVersion: 2, pageId: 'overview', widgets: [widget('stock-card', 0)] };
const validateConfig = (moduleId, config) => registry.validateConfig(moduleId, config);

test('dashboard layout validation accepts safe placements and rejects invalid geometry or modules', () => {
  assert.deepEqual(validateDashboardLayout(baseLayout, modules, validateConfig), baseLayout);
  assert.throws(() => validateDashboardLayout({ ...baseLayout, widgets: [widget('duplicate', 0), widget('duplicate', 6)] }, modules, validateConfig), {
    code: 'LAYOUT_INSTANCE_DUPLICATE',
  });
  assert.throws(() => validateDashboardLayout({ ...baseLayout, widgets: [widget('first', 0), widget('overlap', 5)] }, modules, validateConfig), {
    code: 'LAYOUT_WIDGET_OVERLAP',
  });
  assert.throws(() => validateDashboardLayout({ ...baseLayout, widgets: [widget('wide', 7)] }, modules, validateConfig), {
    code: 'LAYOUT_WIDGET_BOUNDS',
  });
  assert.throws(() => validateDashboardLayout({ ...baseLayout, widgets: [{ ...widget('missing', 0), moduleId: 'leafypaw.missing.visual' }] }, modules, validateConfig), {
    code: 'LAYOUT_MODULE_UNAVAILABLE',
  });
  assert.throws(() => validateDashboardLayout({ ...baseLayout, widgets: [{ ...widget('bad-config', 0), config: { valueKey: 'shell' } }] }, modules, validateConfig), {
    code: 'LAYOUT_WIDGET_CONFIG_INVALID',
  });
});

test('responsive dashboard placements validate each breakpoint and stack by default', () => {
  const layout = { ...baseLayout, widgets: [widget('stock-card', 0), widget('data-card', 6)] };
  const ordered = layout.widgets;
  assert.deepEqual(resolveWidgetPlacement(ordered[0], 'tablet', []), { x: 0, y: 0, width: 8, height: 4 });
  assert.deepEqual(resolveWidgetPlacement(ordered[1], 'tablet', [ordered[0]]), { x: 0, y: 4, width: 8, height: 4 });
  assert.deepEqual(resolveWidgetPlacement(ordered[1], 'mobile', [ordered[0]]), { x: 0, y: 4, width: 4, height: 4 });
  assert.deepEqual(validateDashboardLayout(layout, modules, validateConfig), layout);

  const mobileOverflow = structuredClone(layout);
  mobileOverflow.widgets[0].responsive = { mobile: { x: 3, y: 0, width: 2, height: 4 } };
  assert.throws(() => validateDashboardLayout(mobileOverflow, modules, validateConfig), { code: 'LAYOUT_WIDGET_BOUNDS' });

  const mobileOverlap = structuredClone(layout);
  mobileOverlap.widgets[0].responsive = { mobile: { x: 0, y: 0, width: 4, height: 4 } };
  mobileOverlap.widgets[1].responsive = { mobile: { x: 0, y: 0, width: 4, height: 4 } };
  assert.throws(() => validateDashboardLayout(mobileOverlap, modules, validateConfig), { code: 'LAYOUT_WIDGET_OVERLAP' });
});
