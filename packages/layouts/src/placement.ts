import type { DashboardWidget, DashboardBreakpoint, GridPlacement } from './index.ts';

export function orderDashboardWidgets(widgets: readonly DashboardWidget[]): DashboardWidget[] {
  return [...widgets].sort((a, b) => a.y - b.y || a.x - b.x || a.instanceId.localeCompare(b.instanceId));
}

export function resolveWidgetPlacement(
  widget: DashboardWidget,
  breakpoint: DashboardBreakpoint,
  precedingWidgets: readonly DashboardWidget[],
): GridPlacement {
  if (breakpoint === 'wide') return { x: widget.x, y: widget.y, width: widget.width, height: widget.height };
  const explicit = widget.responsive?.[breakpoint];
  if (explicit) return { ...explicit };
  const y = precedingWidgets.reduce((row, previous) => row + (previous.responsive?.[breakpoint]?.height ?? previous.height), 0);
  return { x: 0, y, width: breakpoint === 'tablet' ? 8 : 4, height: widget.height };
}
