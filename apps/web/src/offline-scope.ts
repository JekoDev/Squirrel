export type OfflineScopedQueueEntry = { tenantId: string; userId: string; status: 'queued' | 'needs_review' | 'submitted' };

export type OfflineScope = { tenantId: string; userId: string };

// Keep pre-reset storage readable. Later generations must never select the
// previous queue or encryption key even if a restored user has the same ID.
export function offlineOwner(user: {id:string; generation?:number}): string {
  const generation=user.generation ?? 0;
  if(!Number.isSafeInteger(generation) || generation<0) throw Error('Invalid workspace generation');
  return generation===0 ? user.id : JSON.stringify([generation,user.id]);
}

export function matchesOfflineScope(left: OfflineScope | null | undefined, right: OfflineScope | null | undefined): boolean {
  return Boolean(left && right && left.tenantId === right.tenantId && left.userId === right.userId);
}

export function hasUnsyncedOfflineActions(entries: readonly OfflineScopedQueueEntry[]): boolean {
  return entries.some((entry) => entry.status !== 'submitted');
}

export function belongsToOfflineScope(entry: OfflineScopedQueueEntry, tenantId: string, userId: string): boolean {
  return entry.tenantId === tenantId && entry.userId === userId;
}
