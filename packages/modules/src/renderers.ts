export const CORE_RENDERER_COMPONENTS = ['metric-card'] as const;
export type CoreRendererComponent = (typeof CORE_RENDERER_COMPONENTS)[number];

export type ModuleKind = 'visual' | 'logic' | 'connector';
export type LocalizedText = Record<string, string>;
export type ModuleRendererDescriptor = {
  component: CoreRendererComponent;
  dataAction?: string;
  config: Record<string, unknown>;
};
export type ModuleActionDescriptor = {
  actionId: string;
  permission: string;
  risk: 'read';
};
export type ModuleDescriptor = {
  moduleId: string;
  publisher: string;
  trustTier?: 'core' | 'verified' | 'untrusted';
  version: string;
  kind: ModuleKind;
  name: LocalizedText;
  description: LocalizedText;
  permissions: string[];
  dependencies: Array<{ moduleId: string; version: string; optional: boolean }>;
  actions: ModuleActionDescriptor[];
  renderer?: ModuleRendererDescriptor;
};
