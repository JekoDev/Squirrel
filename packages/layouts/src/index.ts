import { orderDashboardWidgets, resolveWidgetPlacement } from './placement.ts';
export { orderDashboardWidgets, resolveWidgetPlacement } from './placement.ts';
import Ajv2020 from 'ajv/dist/2020.js';
import { DomainError } from '@squirrel/domain';
import type { ModuleDescriptor } from '@squirrel/modules/renderers';

export type DashboardWidget = {
  instanceId: string;
  moduleId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  responsive?: {
    tablet?: GridPlacement;
    mobile?: GridPlacement;
  };
  config: Record<string, unknown>;
};

export type GridPlacement = { x: number; y: number; width: number; height: number };
export type DashboardBreakpoint = 'wide' | 'tablet' | 'mobile';

export type DashboardLayout = {
  schemaVersion: 2;
  pageId: 'overview';
  widgets: DashboardWidget[];
};

export type DashboardLayoutRevision = {
  revisionId: string | null;
  version: number;
  status: 'default' | 'draft' | 'published';
  layout: DashboardLayout;
  createdAt: string | null;
  createdBy: string | null;
};

export type DashboardLayoutHistoryEntry = {
  revisionId: string;
  version: number;
  status: 'draft' | 'published';
  createdAt: string;
  createdBy: string;
};

export type DashboardLayoutEditorState = {
  currentVersion: number;
  published: DashboardLayoutRevision;
  draft: DashboardLayoutRevision | null;
};

export const DASHBOARD_LAYOUT_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['schemaVersion', 'pageId', 'widgets'],
  properties: {
    schemaVersion: { const: 2 },
    pageId: { const: 'overview' },
    widgets: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['instanceId', 'moduleId', 'x', 'y', 'width', 'height', 'config'],
        properties: {
          instanceId: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$' },
          moduleId: { type: 'string', pattern: '^[a-z0-9]+(?:[.-][a-z0-9]+)+$', maxLength: 160 },
          x: { type: 'integer', minimum: 0, maximum: 11 },
          y: { type: 'integer', minimum: 0, maximum: 143 },
          width: { type: 'integer', minimum: 1, maximum: 12 },
          height: { type: 'integer', minimum: 1, maximum: 12 },
          responsive: {
            type: 'object',
            additionalProperties: false,
            properties: {
              tablet: { $ref: '#/$defs/placement' },
              mobile: { $ref: '#/$defs/placement' },
            },
          },
          config: { type: 'object' },
        },
      },
    },
  },
  $defs: {
    placement: {
      type: 'object',
      additionalProperties: false,
      required: ['x', 'y', 'width', 'height'],
      properties: {
        x: { type: 'integer', minimum: 0, maximum: 11 },
        y: { type: 'integer', minimum: 0, maximum: 143 },
        width: { type: 'integer', minimum: 1, maximum: 12 },
        height: { type: 'integer', minimum: 1, maximum: 12 },
      },
    },
  },
} as const;

const validateStructure = new Ajv2020({ allErrors: true, strict: true }).compile(DASHBOARD_LAYOUT_SCHEMA);

export function validateDashboardLayout(
  value: unknown,
  modules: readonly ModuleDescriptor[],
  validateModuleConfig: (moduleId: string, config: unknown) => boolean,
): DashboardLayout {
  if (!validateStructure(value)) {
    throw new DomainError('LAYOUT_SCHEMA_INVALID', 'The dashboard layout does not match schema version 2.', 400);
  }

  const layout = structuredClone(value) as DashboardLayout;
  const instanceIds = new Set<string>();
  const descriptors = new Map(modules.map((module) => [module.moduleId, module]));

  for (const widget of layout.widgets) {
    if (instanceIds.has(widget.instanceId)) {
      throw new DomainError('LAYOUT_INSTANCE_DUPLICATE', 'A dashboard layout cannot repeat a widget instance ID.', 400);
    }
    instanceIds.add(widget.instanceId);

    const module = descriptors.get(widget.moduleId);
    if (!module || module.kind !== 'visual' || !module.renderer) {
      throw new DomainError('LAYOUT_MODULE_UNAVAILABLE', 'A dashboard widget must reference an available visual module.', 400);
    }
    try {
      validateModuleConfig(widget.moduleId, widget.config);
    } catch {
      throw new DomainError('LAYOUT_WIDGET_CONFIG_INVALID', 'A dashboard widget configuration does not match its module schema.', 400);
    }
  }

  const columns: Record<DashboardBreakpoint, number> = { wide: 12, tablet: 8, mobile: 4 };
  const orderedWidgets = orderDashboardWidgets(layout.widgets);
  for (const breakpoint of ['wide', 'tablet', 'mobile'] as const) {
    const placements = orderedWidgets.map((widget, index) =>
      resolveWidgetPlacement(widget, breakpoint, orderedWidgets.slice(0, index)));
    for (let index = 0; index < placements.length; index += 1) {
      const placement = placements[index]!;
      if (placement.x + placement.width > columns[breakpoint] || placement.y + placement.height > 144) {
        throw new DomainError('LAYOUT_WIDGET_BOUNDS', `A dashboard widget extends beyond the ${breakpoint} grid.`, 400);
      }
      for (const other of placements.slice(0, index)) {
        const intersects = placement.x < other.x + other.width
          && placement.x + placement.width > other.x
          && placement.y < other.y + other.height
          && placement.y + placement.height > other.y;
        if (intersects) throw new DomainError('LAYOUT_WIDGET_OVERLAP', `Dashboard widgets cannot overlap in the ${breakpoint} layout.`, 400);
      }
    }
  }

  return layout;
}

