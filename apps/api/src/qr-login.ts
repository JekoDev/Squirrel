import { createHash, randomBytes, randomInt } from 'node:crypto';
import { DomainError } from '@squirrel/domain';

type Approval = { userId: string; sessionId: string; username: string };
type Challenge = {
  tenant: string; binding: string; code: string; expires: number; client: string | null; revision:string;
  approval?: Approval;
  polls: number;
  refillAt: number;
};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export function unavailable(): never {
  throw new DomainError('QR_UNAVAILABLE', 'Start a new sign-in on your computer.', 410);
}

// One instance per API process. Restarts deliberately discard all pending grants.
export class QrLogins {
  private readonly pending = new Map<string, Challenge>();
  private readonly starts = new Map<string, { until: number; count: number }>();
  constructor(private readonly now = Date.now) {}

  start(tenant: string, address: string, client: string | null, oldSecrets: string[] = [], revision='initial') {
    const now = this.now();
    for (const [k,v] of this.pending) if (v.expires <= now) this.pending.delete(k);
    for (const [k,v] of this.starts) if (v.until <= now) this.starts.delete(k);
    const network = digest(address);
    const bucket = this.starts.get(network) ?? { until: now + 60_000, count: 0 };
    if (++bucket.count > 30 || this.pending.size >= 2048 || this.starts.size >= 4096)
      throw new DomainError('QR_LIMIT', 'Please try again later.', 429);
    this.starts.set(network, bucket);
    if (oldSecrets.length) {
      const previous = new Set(oldSecrets.map(digest));
      for (const [k,v] of this.pending) if (previous.has(v.binding)) this.pending.delete(k);
    }
    const id = randomBytes(32).toString('base64url');
    const secret = randomBytes(32).toString('base64url');
    const code = String(randomInt(1_000_000)).padStart(6,'0');
    this.pending.set(digest(id), { tenant, binding: digest(secret), code, client, revision,
      expires: now + 90_000, polls: 5, refillAt: now });
    return { id, secret, code, expiresIn: 90 };
  }

  private read(id: string) {
    const entry = this.pending.get(digest(id));
    if (!entry || entry.expires <= this.now()) unavailable();
    return entry;
  }

  phone(id: string, tenant: string, revision='initial') {
    const entry = this.read(id);
    if (entry.tenant !== tenant || entry.approval || entry.revision!==revision) unavailable();
    return { client: entry.client };
  }

  approve(id: string, tenant: string, code: string, approval: Approval,revision='initial') {
    this.phone(id, tenant,revision);
    const entry = this.read(id);
    if (entry.code !== code) {
      this.pending.delete(digest(id));
      unavailable();
    }
    entry.approval = approval;
  }

  desktop(id: string, secret: string | undefined, action: 'poll' | 'cancel' | 'finish') {
    const entry = this.read(id);
    if (!secret || entry.binding !== digest(secret)) unavailable();
    // The UI polls once a second. Only a bound browser can spend this challenge's
    // allowance. Cancel and finish remain available even during a polling burst.
    if (action === 'poll') {
      const elapsed = Math.floor((this.now() - entry.refillAt) / 1000);
      if (elapsed > 0) {
        entry.polls = Math.min(5, entry.polls + elapsed);
        entry.refillAt += elapsed * 1000;
      }
      if (!entry.polls) throw new DomainError('QR_LIMIT', 'Please try again later.', 429);
      entry.polls--;
    }
    if (action === 'finish' && !entry.approval) unavailable();
    // Consume synchronously before any database work, including on transaction failure.
    if (action !== 'poll') this.pending.delete(digest(id));
    return entry;
  }
}
