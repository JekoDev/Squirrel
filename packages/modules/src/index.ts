import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import { DomainError } from '@squirrel/domain';
import { CORE_RENDERER_COMPONENTS, type ModuleDescriptor } from './renderers.ts';

type JsonRecord = Record<string, unknown>;
type ActionManifest = {
  actionId: string;
  commandId: string;
  inputSchema: string;
  outputSchema: string;
  permission: string;
  risk: 'read';
  idempotency: 'not_required';
  timeoutMs: number;
};
type ModuleManifest = Omit<ModuleDescriptor, 'actions'> & {
  contractVersion: '1.0';
  license: string;
  trustTier: 'core' | 'verified' | 'untrusted';
  capabilities: string[];
  configSchema?: string;
  inputSchema?: string;
  outputSchema?: string;
  actions: ActionManifest[];
};
type ModuleDefinition = {
  manifest: ModuleManifest;
  configValidator?: ValidateFunction;
  outputValidator?: ValidateFunction;
  actionValidators: Map<string, { input: ValidateFunction; output: ValidateFunction }>;
};
export type ModuleExecutionContext = {
  tenantId: string;
  actorId: string;
  permissions: ReadonlySet<string>;
};
export type ModuleCommandHandler = (input: unknown, context: ModuleExecutionContext) => unknown | Promise<unknown>;
export type ModuleRegistryOptions = {
  capabilities: readonly string[];
  permissions: readonly string[];
  commands: readonly string[];
  renderers?: readonly string[];
  maxPackageBytes?: number;
};

const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_SCHEMA_BYTES = 64 * 1024;
const MAX_PACKAGE_BYTES = 512 * 1024;
const MAX_PACKAGES = 100;
const MODULE_ID_PATTERN = '^[a-z0-9]+(?:[.-][a-z0-9]+)+$';
const SEMVER_PATTERN = '^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$';

const localizedTextSchema = {
  type: 'object', required: ['en'], minProperties: 1,
  properties: { en: { type: 'string', minLength: 1, maxLength: 240 } },
  additionalProperties: { type: 'string', minLength: 1, maxLength: 240 },
} as const;
const manifestSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object', additionalProperties: false,
  required: ['contractVersion', 'moduleId', 'publisher', 'version', 'kind', 'name', 'description', 'license', 'trustTier', 'dependencies', 'capabilities', 'permissions', 'actions'],
  properties: {
    contractVersion: { const: '1.0' },
    moduleId: { type: 'string', pattern: MODULE_ID_PATTERN, maxLength: 160 },
    publisher: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,62}$' },
    version: { type: 'string', pattern: SEMVER_PATTERN },
    kind: { enum: ['visual', 'logic', 'connector'] },
    name: localizedTextSchema,
    description: localizedTextSchema,
    license: { type: 'string', minLength: 1, maxLength: 100 },
    trustTier: { enum: ['core', 'verified', 'untrusted'] },
    dependencies: {
      type: 'array', maxItems: 32, uniqueItems: true,
      items: { type: 'object', additionalProperties: false, required: ['moduleId', 'version', 'optional'], properties: {
        moduleId: { type: 'string', pattern: MODULE_ID_PATTERN },
        version: { type: 'string', pattern: `^\\^?${SEMVER_PATTERN.slice(1)}` },
        optional: { type: 'boolean' },
      } },
    },
    capabilities: { type: 'array', maxItems: 32, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 120 } },
    permissions: { type: 'array', maxItems: 32, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 120 } },
    configSchema: { type: 'string', minLength: 1, maxLength: 200 },
    inputSchema: { type: 'string', minLength: 1, maxLength: 200 },
    outputSchema: { type: 'string', minLength: 1, maxLength: 200 },
    actions: {
      type: 'array', maxItems: 32,
      items: { type: 'object', additionalProperties: false,
        required: ['actionId', 'commandId', 'inputSchema', 'outputSchema', 'permission', 'risk', 'idempotency', 'timeoutMs'],
        properties: {
          actionId: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$', maxLength: 120 },
          commandId: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$', maxLength: 120 },
          inputSchema: { type: 'string', minLength: 1, maxLength: 200 },
          outputSchema: { type: 'string', minLength: 1, maxLength: 200 },
          permission: { type: 'string', minLength: 1, maxLength: 120 },
          risk: { const: 'read' },
          idempotency: { const: 'not_required' },
          timeoutMs: { type: 'integer', minimum: 1, maximum: 10_000 },
        },
      },
    },
    renderer: { type: 'object', additionalProperties: false, required: ['component', 'config'], properties: {
      component: { type: 'string', minLength: 1, maxLength: 100 },
      dataAction: { type: 'string', minLength: 3, maxLength: 300 },
      config: { type: 'object' },
    } },
  },
} as const;

function safeError(code: string, message: string, status = 400): DomainError {
  return new DomainError(code, message, status);
}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(bytes: Buffer, code: string): unknown {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    throw safeError(code, 'Module JSON is invalid.');
  }
}

function semverTuple(version: string): [number, number, number] {
  const parts = version.split('.').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isSafeInteger(part))) {
    throw safeError('MODULE_INVALID_VERSION', 'Module versions must use MAJOR.MINOR.PATCH SemVer.');
  }
  return [parts[0]!, parts[1]!, parts[2]!];
}

function compareVersion(left: string, right: string): number {
  const a = semverTuple(left);
  const b = semverTuple(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index]! < b[index]! ? -1 : 1;
  }
  return 0;
}

function satisfiesVersion(version: string, range: string): boolean {
  const minimum = range.startsWith('^') ? range.slice(1) : range;
  const min = semverTuple(minimum);
  const current = semverTuple(version);
  if (!range.startsWith('^')) return compareVersion(version, minimum) === 0;
  if (compareVersion(version, minimum) < 0) return false;
  if (min[0] > 0) return current[0] === min[0];
  if (min[1] > 0) return current[0] === 0 && current[1] === min[1];
  return current[0] === 0 && current[1] === 0 && current[2] === min[2];
}

function assertNoRemoteReferences(value: unknown, depth = 0): void {
  if (depth > 48) throw safeError('MODULE_SCHEMA_TOO_DEEP', 'Module schemas exceed the supported nesting depth.');
  if (Array.isArray(value)) {
    for (const item of value) assertNoRemoteReferences(item, depth + 1);
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (key === '$ref' && (typeof item !== 'string' || !item.startsWith('#'))) {
      throw safeError('MODULE_EXTERNAL_REF_DENIED', 'Module schemas may only use local JSON references.');
    }
    assertNoRemoteReferences(item, depth + 1);
  }
}

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function readPackageFile(packageRoot: string, relativePath: unknown, maxBytes: number): Buffer {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.length > 200
      || relativePath.includes('\\') || relativePath.includes('\0') || relativePath.startsWith('/')
      || /^[A-Za-z]:/.test(relativePath)) {
    throw safeError('MODULE_PATH_INVALID', 'Module file paths must be relative package paths.');
  }
  const parts = relativePath.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw safeError('MODULE_PATH_INVALID', 'Module file paths cannot traverse directories.');
  }
  let current = packageRoot;
  for (const part of parts) {
    current = resolve(current, part);
    const info = lstatSync(current);
    if (info.isSymbolicLink()) throw safeError('MODULE_SYMLINK_DENIED', 'Module packages cannot reference symbolic links.');
  }
  const actual = realpathSync(current);
  if (!within(packageRoot, actual)) {
    throw safeError('MODULE_PATH_INVALID', 'Module files must resolve to regular files inside the package.');
  }
  const fd = openSync(actual,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0));
  try {
    const opened = fstatSync(fd,{bigint:true});
    const expected = lstatSync(current,{bigint:true});
    if (!opened.isFile() || opened.nlink !== 1n || !expected.isFile() || realpathSync(current) !== actual ||
        opened.ino !== expected.ino || opened.dev !== expected.dev)
      throw safeError('MODULE_PATH_INVALID','The module file changed while opening.');
    if (opened.size > BigInt(maxBytes)) throw safeError('MODULE_PACKAGE_TOO_LARGE', 'A module file exceeds the supported size limit.');
    const bytes = Buffer.alloc(Number(opened.size)+1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd,bytes,offset,bytes.length-offset,null);
      if (!count) break;
      offset += count;
    }
    const after = fstatSync(fd,{bigint:true});
    if (offset !== bytes.length-1 || opened.ctimeNs !== after.ctimeNs || opened.mtimeNs !== after.mtimeNs ||
        opened.size !== after.size || opened.nlink !== after.nlink)
      throw safeError('MODULE_PATH_INVALID','The module file changed during reading.');
    return bytes.subarray(0,offset);
  } finally { closeSync(fd); }
}

function validateJsonSchema(schema: unknown, ajv: Ajv2020): ValidateFunction {
  if (!isRecord(schema)) throw safeError('MODULE_SCHEMA_INVALID', 'Module schemas must be JSON objects.');
  assertNoRemoteReferences(schema);
  if (schema.$schema !== undefined && schema.$schema !== 'https://json-schema.org/draft/2020-12/schema') {
    throw safeError('MODULE_SCHEMA_DIALECT_UNSUPPORTED', 'Only JSON Schema Draft 2020-12 is supported.');
  }
  try {
    return ajv.compile(schema);
  } catch {
    throw safeError('MODULE_SCHEMA_INVALID', 'A module JSON Schema is invalid or uses an unsupported keyword.');
  }
}

function validateManifest(value: unknown, ajv: Ajv2020): ModuleManifest {
  const validate = ajv.compile(manifestSchema);
  if (!validate(value)) throw safeError('MODULE_INVALID_MANIFEST', 'A module manifest does not match contract version 1.0.');
  if (!isRecord(value)) throw safeError('MODULE_INVALID_MANIFEST', 'A module manifest must be an object.');
  return value as unknown as ModuleManifest;
}

function actionReference(value: string): { moduleId: string; actionId: string } {
  const parts = value.split('#');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw safeError('MODULE_ACTION_REF_INVALID', 'Module data actions use moduleId#actionId references.');
  return { moduleId: parts[0], actionId: parts[1] };
}

export class ModuleRegistry {
  private readonly modules = new Map<string, ModuleDefinition>();
  private readonly handlers = new Map<string, ModuleCommandHandler>();
  private readonly permissions: Set<string>;

  constructor(private readonly options: ModuleRegistryOptions) {
    this.permissions = new Set(options.permissions);
  }

  static loadDirectory(rootPath: string, options: ModuleRegistryOptions): ModuleRegistry {
    const root = realpathSync(rootPath);
    const registry = new ModuleRegistry(options);
    const entries = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.isSymbolicLink());
    if (entries.length > MAX_PACKAGES) throw safeError('MODULE_PACKAGE_LIMIT', 'The module directory contains too many packages.');
    const definitions: ModuleDefinition[] = [];

    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const packageRoot = realpathSync(resolve(root, entry.name));
      if (!within(root, packageRoot)) throw safeError('MODULE_PATH_INVALID', 'Module packages must stay inside the module directory.');
      const manifestBytes = readPackageFile(packageRoot, 'manifest.json', MAX_MANIFEST_BYTES);
      const manifest = validateManifest(parseJson(manifestBytes, 'MODULE_INVALID_MANIFEST'), new Ajv2020({ allErrors: true, strict: true }));
      if (manifest.kind === 'connector') throw safeError('MODULE_KIND_UNSUPPORTED', 'Connector modules are not enabled in this runtime.');
      const allowedRenderers = new Set(options.renderers ?? CORE_RENDERER_COMPONENTS);
      const allowedCommands = new Set(options.commands);
      const unknownCapabilities = manifest.capabilities.filter((capability) => !options.capabilities.includes(capability));
      const unknownPermissions = manifest.permissions.filter((permission) => !options.permissions.includes(permission));
      if (unknownCapabilities.length) throw safeError('MODULE_CAPABILITY_UNKNOWN', 'A module requested an unsupported capability.');
      if (unknownPermissions.length) throw safeError('MODULE_PERMISSION_UNKNOWN', 'A module requested an unsupported permission.');
      if (manifest.actions.some((action) => !allowedCommands.has(action.commandId))) {
        throw safeError('MODULE_COMMAND_UNKNOWN', 'A module references a host command that is not registered by this runtime.');
      }
      if (manifest.actions.some((action) => !manifest.permissions.includes(action.permission))) {
        throw safeError('MODULE_PERMISSION_UNDECLARED', 'Every action permission must be declared by its module.');
      }
      if (manifest.kind === 'visual') {
        if (!manifest.renderer) throw safeError('MODULE_RENDERER_REQUIRED', 'Visual modules must declare a renderer.');
        if (!allowedRenderers.has(manifest.renderer.component)) throw safeError('MODULE_RENDERER_UNKNOWN', 'A module requested an unsupported renderer.');
      } else if (manifest.renderer) {
        throw safeError('MODULE_RENDERER_KIND_INVALID', 'Only visual modules can declare a renderer.');
      }
      const fileNames = [manifest.configSchema, manifest.inputSchema, manifest.outputSchema,
        ...manifest.actions.flatMap((action) => [action.inputSchema, action.outputSchema])].filter((path): path is string => path !== undefined);
      const packageBytes = manifestBytes.byteLength + [...new Set(fileNames)].reduce((sum, fileName) => {
        return sum + readPackageFile(packageRoot, fileName, MAX_SCHEMA_BYTES).byteLength;
      }, 0);
      if (packageBytes > (options.maxPackageBytes ?? MAX_PACKAGE_BYTES)) {
        throw safeError('MODULE_PACKAGE_TOO_LARGE', 'A module package exceeds the supported total size.');
      }
      const schemaCache = new Map<string, ValidateFunction>();
      const ajv = new Ajv2020({ allErrors: true, strict: true });
      const getValidator = (fileName: string): ValidateFunction => {
        const cached = schemaCache.get(fileName);
        if (cached) return cached;
        const schema = parseJson(readPackageFile(packageRoot, fileName, MAX_SCHEMA_BYTES), 'MODULE_SCHEMA_INVALID');
        const compiled = validateJsonSchema(schema, ajv);
        schemaCache.set(fileName, compiled);
        return compiled;
      };
      const configValidator = manifest.configSchema ? getValidator(manifest.configSchema) : undefined;
      if (manifest.inputSchema) getValidator(manifest.inputSchema);
      const outputValidator = manifest.outputSchema ? getValidator(manifest.outputSchema) : undefined;
      if (manifest.kind === 'visual' && !configValidator) {
        throw safeError('MODULE_CONFIG_SCHEMA_REQUIRED', 'Visual modules must declare a configuration schema.');
      }
      if (manifest.renderer) {
        const config = manifest.renderer.config;
        if (configValidator) {
          if (!configValidator(config)) throw safeError('MODULE_CONFIG_INVALID', 'Visual module configuration does not match its schema.');
        } else if (Object.keys(config).length > 0) {
          throw safeError('MODULE_CONFIG_SCHEMA_REQUIRED', 'Non-empty module configuration requires a configuration schema.');
        }
      }
      const actionValidators = new Map<string, { input: ValidateFunction; output: ValidateFunction }>();
      for (const action of manifest.actions) {
        if (actionValidators.has(action.actionId)) throw safeError('MODULE_ACTION_DUPLICATE', 'A module declares the same action more than once.');
        actionValidators.set(action.actionId, { input: getValidator(action.inputSchema), output: getValidator(action.outputSchema) });
      }
      const definition: ModuleDefinition = { manifest, actionValidators };
      if (outputValidator) definition.outputValidator = outputValidator;
      if (configValidator) definition.configValidator = configValidator;
      definitions.push(definition);
    }

    for (const definition of definitions) {
      if (registry.modules.has(definition.manifest.moduleId)) throw safeError('MODULE_ID_DUPLICATE', 'A module ID is already registered.');
      registry.modules.set(definition.manifest.moduleId, definition);
    }
    registry.validateDependencies();
    return registry;
  }

  list(): ModuleDescriptor[] {
    return [...this.modules.values()].map(({ manifest }) => ({
      moduleId: manifest.moduleId,
      publisher: manifest.publisher,
      trustTier: manifest.trustTier,
      version: manifest.version,
      kind: manifest.kind,
      name: manifest.name,
      description: manifest.description,
      permissions: [...manifest.permissions],
      dependencies: manifest.dependencies.map((dependency) => ({ ...dependency })),
      actions: manifest.actions.map(({ actionId, permission, risk }) => ({ actionId, permission, risk })),
      ...(manifest.renderer ? { renderer: structuredClone(manifest.renderer) } : {}),
    })).sort((a, b) => a.moduleId.localeCompare(b.moduleId));
  }

  registerCommand(commandId: string, handler: ModuleCommandHandler): void {
    if (!this.options.commands.includes(commandId)) throw safeError('MODULE_COMMAND_UNKNOWN', 'The host command is not in this runtime allowlist.', 404);
    if (this.handlers.has(commandId)) throw safeError('MODULE_HANDLER_DUPLICATE', 'A host command handler is already registered.', 409);
    this.handlers.set(commandId, handler);
  }

  validateConfig(moduleId: string, config: unknown): boolean {
    const definition = this.requireModule(moduleId);
    if (!definition.configValidator) return config === undefined || (isRecord(config) && Object.keys(config).length === 0);
    if (!definition.configValidator(config)) {
      throw safeError('MODULE_CONFIG_INVALID', 'Module configuration does not match its declared schema.');
    }
    return true;
  }

  async renderData(moduleId: string, context: ModuleExecutionContext): Promise<unknown> {
    const definition = this.requireModule(moduleId);
    if (definition.manifest.kind !== 'visual' || !definition.manifest.renderer) {
      throw safeError('MODULE_NOT_VISUAL', 'Only visual modules can be rendered.', 400);
    }
    this.requirePermissions(definition.manifest.permissions, context);
    const reference = definition.manifest.renderer.dataAction;
    if (!reference) return null;
    const { moduleId: sourceModuleId, actionId } = actionReference(reference);
    if (!definition.manifest.dependencies.some((dependency) => dependency.moduleId === sourceModuleId)) {
      throw safeError('MODULE_ACTION_DEPENDENCY_REQUIRED', 'A visual data action must come from a declared dependency.');
    }
    const data = await this.invoke(sourceModuleId, actionId, {}, context);
    if (definition.outputValidator && !definition.outputValidator(data)) {
      throw safeError('MODULE_OUTPUT_INVALID', 'The data action does not match the visual module schema.', 500);
    }
    return data;
  }

  async invoke(moduleId: string, actionId: string, input: unknown, context: ModuleExecutionContext): Promise<unknown> {
    const definition = this.requireModule(moduleId);
    const action = definition.manifest.actions.find((item) => item.actionId === actionId);
    const validators = definition.actionValidators.get(actionId);
    if (!action || !validators) throw safeError('MODULE_ACTION_NOT_FOUND', 'No module declares that action.', 404);
    if (action.risk !== 'read') throw safeError('MODULE_ACTION_RISK_UNSUPPORTED', 'This runtime only executes read-only module actions.', 403);
    this.requirePermissions([action.permission], context);
    if (!validators.input(input)) throw safeError('MODULE_INPUT_INVALID', 'Module action input does not match its declared schema.');
    const handler = this.handlers.get(action.commandId);
    if (!handler) throw safeError('MODULE_HANDLER_UNAVAILABLE', 'No trusted host command is registered for this module action.', 503);

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        Promise.resolve(handler(input, context)),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(safeError('MODULE_ACTION_TIMEOUT', 'The module action exceeded its time limit.', 504)), action.timeoutMs);
        }),
      ]);
      if (!validators.output(result)) throw safeError('MODULE_OUTPUT_INVALID', 'The host command returned data outside the module output schema.', 500);
      return result;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private requirePermissions(required: readonly string[], context: ModuleExecutionContext): void {
    for (const permission of required) {
      if (!this.permissions.has(permission) || !context.permissions.has(permission)) {
        throw safeError('MODULE_PERMISSION_DENIED', 'The current account cannot use this module capability.', 403);
      }
    }
  }

  private requireModule(moduleId: string): ModuleDefinition {
    const definition = this.modules.get(moduleId);
    if (!definition) throw safeError('MODULE_NOT_FOUND', 'The requested module is not installed.', 404);
    return definition;
  }

  private validateDependencies(): void {
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (moduleId: string): void => {
      if (visiting.has(moduleId)) throw safeError('MODULE_DEPENDENCY_CYCLE', 'Module dependencies cannot contain cycles.');
      if (visited.has(moduleId)) return;
      visiting.add(moduleId);
      const definition = this.modules.get(moduleId)!;
      for (const dependency of definition.manifest.dependencies) {
        const target = this.modules.get(dependency.moduleId);
        if (!target) {
          if (!dependency.optional) throw safeError('MODULE_DEPENDENCY_MISSING', 'A required module dependency is not installed.');
          continue;
        }
        if (!satisfiesVersion(target.manifest.version, dependency.version)) {
          throw safeError('MODULE_DEPENDENCY_VERSION', 'An installed dependency does not satisfy its declared version range.');
        }
        visit(dependency.moduleId);
      }
      const dataAction = definition.manifest.renderer?.dataAction;
      if (dataAction) {
        const reference = actionReference(dataAction);
        const dependency = definition.manifest.dependencies.find((item) => item.moduleId === reference.moduleId);
        if (!dependency || dependency.optional) {
          throw safeError('MODULE_ACTION_DEPENDENCY_REQUIRED', 'A visual data action must come from a required declared dependency.');
        }
        const target = this.modules.get(reference.moduleId);
        if (!target?.manifest.actions.some((action) => action.actionId === reference.actionId)) {
          throw safeError('MODULE_ACTION_NOT_FOUND', 'A visual module references an unavailable data action.');
        }
      }
      visiting.delete(moduleId);
      visited.add(moduleId);
    };
    for (const moduleId of this.modules.keys()) visit(moduleId);
  }
}

export function loadModuleDirectory(rootPath: string, options: ModuleRegistryOptions): ModuleRegistry {
  return ModuleRegistry.loadDirectory(rootPath, options);
}

export type { ModuleDescriptor } from './renderers.ts';
