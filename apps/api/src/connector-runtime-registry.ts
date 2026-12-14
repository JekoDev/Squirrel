import type { ConnectorRun } from '@squirrel/db';
import type { ConnectorRuntimeBinding, ConnectorRuntimeProvider } from './connector-worker.ts';

/** Process-local adapter/config bindings; secret retrieval stays behind a scoped callback. */
export class ConnectorRuntimeRegistry implements ConnectorRuntimeProvider {
  private readonly bindings = new Map<string, { tenantId: string; connectorId: string; binding: ConnectorRuntimeBinding }>();

  private key(tenantId: string, connectorId: string): string {
    return `${tenantId}\u0000${connectorId}`;
  }

  get size(): number {
    return this.bindings.size;
  }

  register(tenantId: string, connectorId: string, binding: ConnectorRuntimeBinding): void {
    const key = this.key(tenantId, connectorId);
    if (this.bindings.has(key)) throw new Error('CONNECTOR_RUNTIME_ALREADY_REGISTERED');
    this.bindings.set(key, { tenantId, connectorId, binding });
  }

  registeredBindings() {
    return Array.from(this.bindings.values(), ({ tenantId, connectorId }) => ({ tenantId, connectorId }));
  }

  unregister(tenantId: string, connectorId: string): boolean {
    return this.bindings.delete(this.key(tenantId, connectorId));
  }

  async resolve(run: ConnectorRun): Promise<ConnectorRuntimeBinding | undefined> {
    return this.bindings.get(this.key(run.tenantId, run.connectorId))?.binding;
  }
}

/** Built-in or locally configured adapters register here before the worker loop starts. */
export const connectorRuntimeRegistry = new ConnectorRuntimeRegistry();
