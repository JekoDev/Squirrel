export type JsonScalar = string | number | boolean | null;

export type WorkflowCondition = {
  field: string;
  operator: 'equals' | 'not_equals' | 'greater_than' | 'greater_or_equal' | 'less_than' | 'less_or_equal' | 'contains';
  value: JsonScalar;
};

export type WorkflowStep =
  | ({ id: string; kind: 'condition' } & WorkflowCondition)
  | { id: string; kind: 'approval'; message: string; expiresAfterMinutes: number }
  | { id: string; kind: 'email_send' }
  | { id: string; kind: 'brain_rewrite'; tone: 'concise' | 'friendly' | 'formal' }
  | { id: string; kind: 'email_draft'; recipient: string; subject: string; message: string }
  | { id: string; kind: 'notification'; severity: 'info' | 'notice' | 'warning' | 'critical'; title: string; message: string };

export const SCHEDULED_WORKFLOW_EVENT_TYPE = 'workflow.schedule.tick';
export type WorkflowTrigger =
  | { eventType: string }
  | { type: 'interval'; everyMinutes: number }
  | { type: 'cron'; expression: string; timeZone?: string };

export type WorkflowDefinition = {
  schemaVersion: 1;
  id: string;
  name: string;
  trigger: WorkflowTrigger;
  steps: WorkflowStep[];
};

export type WorkflowEvent = {
  id: string;
  tenantId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  occurredAt: string;
};

export type PlannedStep = {
  stepId: string;
  kind: WorkflowStep['kind'];
  status: 'completed' | 'waiting_approval' | 'approved' | 'rejected' | 'skipped';
  result?: Record<string, unknown>;
};

export type WorkflowPlan = {
  status: 'completed' | 'waiting_approval' | 'rejected' | 'skipped';
  steps: PlannedStep[];
  nextStepIndex: number | null;
};

export class WorkflowDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowDefinitionError';
  }
}

type CronField = { values: Set<number>; wildcard: boolean };
type ParsedCronExpression = {
  minute: CronField;
  hour: CronField;
  dayOfMonth: CronField;
  month: CronField;
  dayOfWeek: CronField;
};

const monthAliases: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};
const weekdayAliases: Record<string, number> = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
const cronMacros: Record<string, string> = {
  '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *',
  '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *',
};

function cronNumber(token: string, min: number, max: number, aliases: Record<string, number> = {}): number {
  const key = token.toUpperCase();
  const alias = Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : undefined;
  if (alias !== undefined) return alias;
  if (!/^\d+$/.test(token)) throw new WorkflowDefinitionError(`Cron value ${token} is not supported.`);
  const value = Number(token);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new WorkflowDefinitionError(`Cron value ${token} is outside ${min}–${max}.`);
  }
  return value;
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  label: string,
  aliases: Record<string, number> = {},
  normalize?: (value: number) => number,
): CronField {
  if (!raw) throw new WorkflowDefinitionError(`Cron ${label} field is empty.`);
  const values = new Set<number>();
  const segments = raw.split(',');
  if (segments.some((segment) => segment.length === 0)) throw new WorkflowDefinitionError(`Cron ${label} field contains an empty list item.`);
  for (const segment of segments) {
    const pieces = segment.split('/');
    if (pieces.length > 2 || pieces.some((piece) => piece.length === 0)) {
      throw new WorkflowDefinitionError(`Cron ${label} field has an invalid step.`);
    }
    const base = pieces[0] ?? '';
    const step = pieces.length === 2 ? Number(pieces[1]) : 1;
    if (!Number.isSafeInteger(step) || step < 1) {
      throw new WorkflowDefinitionError(`Cron ${label} step must be a positive safe integer.`);
    }
    let start: number;
    let end: number;
    if (base === '*') {
      start = min;
      end = max;
    } else if (base.includes('-')) {
      const bounds = base.split('-');
      if (bounds.length !== 2 || !bounds[0] || !bounds[1]) {
        throw new WorkflowDefinitionError(`Cron ${label} range is invalid.`);
      }
      start = cronNumber(bounds[0], min, max, aliases);
      end = cronNumber(bounds[1], min, max, aliases);
      if (start > end) throw new WorkflowDefinitionError(`Cron ${label} ranges must be ascending.`);
    } else {
      start = cronNumber(base, min, max, aliases);
      end = pieces.length === 2 ? max : start;
    }
    for (let value = start; value <= end; value += step) values.add(normalize ? normalize(value) : value);
  }
  return { values, wildcard: raw.split(',').some((segment) => segment.startsWith('*')) };
}

/** Parse the supported five-field cron grammar. */
function parseCronExpression(expression: string): ParsedCronExpression {
  const macro = expression.trim().toLowerCase();
  const source = Object.prototype.hasOwnProperty.call(cronMacros, macro) ? cronMacros[macro]! : expression.trim();
  const fields = source.split(/\s+/);
  if (fields.length !== 5) {
    throw new WorkflowDefinitionError('Cron triggers require five fields: minute hour day-of-month month day-of-week.');
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  return {
    minute: parseCronField(minute ?? '', 0, 59, 'minute'),
    hour: parseCronField(hour ?? '', 0, 23, 'hour'),
    dayOfMonth: parseCronField(dayOfMonth ?? '', 1, 31, 'day-of-month'),
    month: parseCronField(month ?? '', 1, 12, 'month', monthAliases),
    dayOfWeek: parseCronField(dayOfWeek ?? '', 0, 7, 'day-of-week', weekdayAliases, (value) => value === 7 ? 0 : value),
  };
}

type ZonedParts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function cronFormatter(timeZone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  } catch {
    throw new WorkflowDefinitionError('Cron timeZone must be a valid IANA time zone.');
  }
}

function zonedParts(formatter: Intl.DateTimeFormat, timestampMs: number): ZonedParts {
  const values = Object.fromEntries(formatter.formatToParts(new Date(timestampMs))
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, Number(part.value)]));
  return {
    year: Number(values.year), month: Number(values.month), day: Number(values.day),
    hour: Number(values.hour), minute: Number(values.minute), second: Number(values.second),
  };
}

function localCalendarMs(parts: ZonedParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function timeZoneOffsetsForLocalDate(formatter: Intl.DateTimeFormat, localDateMs: number): number[] {
  const offsets = new Set<number>();
  const minuteMs = 60_000;
  // Sampling both sides of the date captures the offsets on either side of DST changes.
  for (let sampleMs = localDateMs - 48 * 60 * minuteMs; sampleMs <= localDateMs + 72 * 60 * minuteMs; sampleMs += 6 * 60 * minuteMs) {
    const minute = Math.floor(sampleMs / minuteMs) * minuteMs;
    offsets.add(localCalendarMs(zonedParts(formatter, minute)) - minute);
  }
  return [...offsets];
}

/** Return the first matching local calendar minute strictly after the supplied instant. */
export function nextCronOccurrence(expression: string, after: string | Date, timeZone = 'UTC'): string {
  const cron = parseCronExpression(expression);
  const formatter = cronFormatter(timeZone);
  const afterMs = after instanceof Date ? after.getTime() : Date.parse(after);
  if (!Number.isFinite(afterMs)) throw new WorkflowDefinitionError('Cron calculation requires a valid timestamp.');
  const localStart = zonedParts(formatter, afterMs);
  const startOfDay = Date.UTC(localStart.year, localStart.month - 1, localStart.day);
  const dayMs = 24 * 60 * 60 * 1_000;
  // The Gregorian calendar and weekdays repeat every 400 years.
  let earliest: number | null = null;
  for (let offset = 0; offset <= 146_097; offset += 1) {
    const day = new Date(startOfDay + offset * dayMs);
    const year = day.getUTCFullYear();
    const month = day.getUTCMonth() + 1;
    const dayOfMonth = day.getUTCDate();
    const dayOfWeek = day.getUTCDay();
    const localDateMs = Date.UTC(year, month - 1, dayOfMonth);
    if (earliest !== null && localDateMs > earliest + 24 * 60 * 60 * 1_000) {
      return new Date(earliest).toISOString();
    }
    if (!cron.month.values.has(month)) continue;
    const domMatches = cron.dayOfMonth.values.has(dayOfMonth);
    const dowMatches = cron.dayOfWeek.values.has(dayOfWeek);
    const calendarMatches = cron.dayOfMonth.wildcard || cron.dayOfWeek.wildcard
      ? domMatches && dowMatches
      : domMatches || dowMatches;
    if (!calendarMatches) continue;

    const offsets = timeZoneOffsetsForLocalDate(formatter, localDateMs);
    const candidates = new Set<number>();
    const hours = [...cron.hour.values].sort((a, b) => a - b);
    const minutes = [...cron.minute.values].sort((a, b) => a - b);
    for (const hour of hours) {
      for (const minute of minutes) {
        const wallClockMs = Date.UTC(year, month - 1, dayOfMonth, hour, minute);
        for (const zoneOffsetMs of offsets) candidates.add(wallClockMs - zoneOffsetMs);
      }
    }
    const possibleInstants = [...candidates].filter((candidate) => candidate > afterMs).sort((a, b) => a - b);
    for (const candidate of possibleInstants) {
      const resolved = zonedParts(formatter, candidate);
      if (resolved.year === year && resolved.month === month && resolved.day === dayOfMonth
        && cron.hour.values.has(resolved.hour) && cron.minute.values.has(resolved.minute) && resolved.second === 0) {
        if (earliest === null || candidate < earliest) earliest = candidate;
        break;
      }
    }
  }
  if (earliest !== null) return new Date(earliest).toISOString();
  throw new WorkflowDefinitionError('Cron expression has no occurrence in a complete Gregorian calendar cycle.');
}

/** Resolve the event type stored in the indexed definition column. */
export function workflowTriggerEventType(trigger: WorkflowTrigger): string {
  return 'eventType' in trigger ? trigger.eventType : SCHEDULED_WORKFLOW_EVENT_TYPE;
}

type JsonRecord = Record<string, unknown>;
const workflowIdPattern = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const eventTypePattern = /^[a-z][a-z0-9]*(?:\.[a-z0-9_-]+)+$/;
const stepIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const operators = new Set<WorkflowCondition['operator']>([
  'equals', 'not_equals', 'greater_than', 'greater_or_equal', 'less_than', 'less_or_equal', 'contains',
]);
const forbiddenPathSegments = new Set(['__proto__', 'prototype', 'constructor']);
const directEventFields = new Set([
  'event.id', 'event.tenantId', 'event.eventType', 'event.aggregateType', 'event.aggregateId', 'event.occurredAt',
  'event.payload.actorId',
]);

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function requireRecord(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) throw new WorkflowDefinitionError(`${label} must be an object.`);
  return value;
}

function requireExactKeys(value: JsonRecord, allowed: string[], required: string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new WorkflowDefinitionError(`${label} contains an unsupported property: ${key}.`);
  }
  for (const key of required) {
    if (!(key in value)) throw new WorkflowDefinitionError(`${label} is missing ${key}.`);
  }
}

function requireString(value: unknown, label: string, minLength: number, maxLength: number, pattern?: RegExp): string {
  if (typeof value !== 'string' || value.trim().length < minLength || value.length > maxLength || (pattern && !pattern.test(value))) {
    throw new WorkflowDefinitionError(`${label} must be a valid string of ${minLength}–${maxLength} characters.`);
  }
  return value;
}

function requireSafeFieldPath(value: unknown): string {
  const field = requireString(value, 'condition field', 1, 200);
  if (directEventFields.has(field)) return field;
  const match = /^event\.payload\.details\.([A-Za-z][A-Za-z0-9_-]{0,63})$/.exec(field);
  if (!match || forbiddenPathSegments.has(match[1] ?? '')) {
    throw new WorkflowDefinitionError('Condition field is outside the supported event field allowlist.');
  }
  return field;
}

export const workflowDraftFields: ReadonlySet<string> = new Set(['sku','category','location','lotCode','variance','counted','name','uom','reorderPoint',
  'orderNumber','warehouseCode','reservationCount','backorderLineCount','backorderedQuantity']);
const mailToken = /\{\{([A-Za-z]+)\}\}/g;

function parseMailTemplate(value: unknown, subject: boolean) {
  const text = requireString(value, subject ? 'subject' : 'message', 1, subject ? 160 : 4000);
  const literal = text.replace(mailToken, (token, key: string) => workflowDraftFields.has(key) ? '' : token);
  if (/[{}]/.test(literal) || (subject && /[\r\n]/.test(text)) || text.includes('\0')) {
    throw new WorkflowDefinitionError('Invalid draft template or unsupported placeholder.');
  }
  return text;
}

function renderDraft(step: Extract<WorkflowStep,{kind:'email_draft'}>, event: WorkflowEvent) {
  const details = event.payload.details;
  const missing = new Set<string>();
  const render = (text: string) => text.replace(mailToken, (_, key: string) => {
    const value = details && typeof details === 'object' && Object.hasOwn(details,key)
      ? (details as Record<string,unknown>)[key] : null;
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      missing.add(key);
      return '';
    }
    if (String(value).length > 256 || !String(value).trim()) { missing.add(key); return ''; }
    return String(value).replace(/[\x00-\x1f\x7f]/g,' ').trim();
  });
  const subject = render(step.subject);
  const message = render(step.message);
  if (missing.size) return { error:'missing_fields', fields:[...missing] };
  if (!subject.trim() || !message.trim() || subject.length > 160 || message.length > 4000) {
    return { error:'invalid_rendered_length' };
  }
  return { kind:'email_draft', recipient:step.recipient, subject, message };
}

function parseStep(value: unknown, index: number): WorkflowStep {
  const step = requireRecord(value, `steps[${index}]`);
  const kind = step.kind;
  const id = requireString(step.id, `steps[${index}].id`, 1, 80, stepIdPattern);

  if (kind === 'condition') {
    requireExactKeys(step, ['id', 'kind', 'field', 'operator', 'value'], ['id', 'kind', 'field', 'operator', 'value'], `steps[${index}]`);
    const field = requireSafeFieldPath(step.field);
    if (typeof step.operator !== 'string' || !operators.has(step.operator as WorkflowCondition['operator'])) {
      throw new WorkflowDefinitionError(`steps[${index}].operator is not supported.`);
    }
    const operator = step.operator as WorkflowCondition['operator'];
    const conditionValue = step.value;
    if (!(conditionValue === null || typeof conditionValue === 'string' || typeof conditionValue === 'boolean'
      || (typeof conditionValue === 'number' && Number.isFinite(conditionValue)))) {
      throw new WorkflowDefinitionError(`steps[${index}].value must be a finite JSON scalar.`);
    }
    if (['greater_than', 'greater_or_equal', 'less_than', 'less_or_equal'].includes(operator) && typeof conditionValue !== 'number') {
      throw new WorkflowDefinitionError(`steps[${index}] ordered comparisons require a numeric value.`);
    }
    if (operator === 'contains' && typeof conditionValue !== 'string') {
      throw new WorkflowDefinitionError(`steps[${index}] contains requires a string value.`);
    }
    return { id, kind, field, operator, value: conditionValue as JsonScalar };
  }

  if (kind === 'approval') {
    requireExactKeys(step, ['id', 'kind', 'message', 'expiresAfterMinutes'], ['id', 'kind', 'message', 'expiresAfterMinutes'], `steps[${index}]`);
    if (!Number.isInteger(step.expiresAfterMinutes) || Number(step.expiresAfterMinutes) < 1 || Number(step.expiresAfterMinutes) > 10_080) {
      throw new WorkflowDefinitionError(`steps[${index}].expiresAfterMinutes must be between 1 and 10080.`);
    }
    return {
      id,
      kind,
      message: requireString(step.message, `steps[${index}].message`, 1, 1_000),
      expiresAfterMinutes: Number(step.expiresAfterMinutes),
    };
  }

  if (kind === 'brain_rewrite') {
    requireExactKeys(step,['id','kind','tone'],['id','kind','tone'],'brain_rewrite');
    const tone=step.tone;
    if (tone!=='concise' && tone!=='friendly' && tone!=='formal') throw new WorkflowDefinitionError('Unsupported rewrite tone.');
    return {id,kind,tone};
  }

  if (kind === 'email_send') {
    requireExactKeys(step,['id','kind'],['id','kind'],'email_send');
    return {id,kind};
  }

  if (kind === 'email_draft') {
    const keys = ['id','kind','recipient','subject','message'];
    requireExactKeys(step, keys, keys, 'email_draft');
    const recipient = requireString(step.recipient, 'recipient', 3, 254);
    const [local, domain, extra] = recipient.split('@');
    if (!local || !domain || extra !== undefined || local.length > 64 ||
        !/^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/i.test(local) ||
        !domain.includes('.') || domain.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) {
      throw new WorkflowDefinitionError('Drafts require one fixed email address.');
    }
    return { id, kind, recipient, subject:parseMailTemplate(step.subject,true), message:parseMailTemplate(step.message,false) };
  }

  if (kind === 'notification') {
    requireExactKeys(step, ['id', 'kind', 'severity', 'title', 'message'], ['id', 'kind', 'severity', 'title', 'message'], `steps[${index}]`);
    if (!['info', 'notice', 'warning', 'critical'].includes(String(step.severity))) {
      throw new WorkflowDefinitionError(`steps[${index}].severity is not supported.`);
    }
    return {
      id,
      kind,
      severity: step.severity as 'info' | 'notice' | 'warning' | 'critical',
      title: requireString(step.title, `steps[${index}].title`, 1, 120),
      message: requireString(step.message, `steps[${index}].message`, 1, 2_000),
    };
  }

  throw new WorkflowDefinitionError(`steps[${index}].kind is not supported.`);
}

/** Strictly parse workflow data; unknown keys and executable expressions are rejected. */
export function parseWorkflowDefinition(value: unknown): WorkflowDefinition {
  const definition = requireRecord(value, 'workflow definition');
  requireExactKeys(definition, ['schemaVersion', 'id', 'name', 'trigger', 'steps'],
    ['schemaVersion', 'id', 'name', 'trigger', 'steps'], 'workflow definition');
  if (definition.schemaVersion !== 1) throw new WorkflowDefinitionError('workflow schemaVersion must be 1.');

  const id = requireString(definition.id, 'workflow id', 1, 100, workflowIdPattern);
  const name = requireString(definition.name, 'workflow name', 1, 120);
  const trigger = requireRecord(definition.trigger, 'workflow trigger');
  let parsedTrigger: WorkflowTrigger;
  if ('eventType' in trigger) {
    requireExactKeys(trigger, ['eventType'], ['eventType'], 'workflow trigger');
    const eventType = requireString(trigger.eventType, 'trigger eventType', 1, 120, eventTypePattern);
    if (eventType.startsWith('workflow.')) throw new WorkflowDefinitionError('Workflow control events cannot trigger workflows.');
    parsedTrigger = { eventType };
  } else if (trigger.type === 'interval') {
    requireExactKeys(trigger, ['type', 'everyMinutes'], ['type', 'everyMinutes'], 'workflow trigger');
    if (!Number.isInteger(trigger.everyMinutes) || Number(trigger.everyMinutes) < 1 || Number(trigger.everyMinutes) > 10_080) {
      throw new WorkflowDefinitionError('Interval triggers require everyMinutes between 1 and 10080.');
    }
    parsedTrigger = { type: 'interval', everyMinutes: Number(trigger.everyMinutes) };
  } else if (trigger.type === 'cron') {
    requireExactKeys(trigger, ['type', 'expression', 'timeZone'], ['type', 'expression'], 'workflow trigger');
    const expression = requireString(trigger.expression, 'cron expression', 1, 120).trim();
    parseCronExpression(expression);
    const timeZone = trigger.timeZone === undefined
      ? 'UTC'
      : requireString(trigger.timeZone, 'cron timeZone', 1, 100).trim();
    cronFormatter(timeZone);
    parsedTrigger = { type: 'cron', expression, timeZone };
  } else {
    throw new WorkflowDefinitionError('Workflow trigger type is not supported.');
  }
  if (!Array.isArray(definition.steps) || definition.steps.length < 1 || definition.steps.length > 20) {
    throw new WorkflowDefinitionError('workflow steps must contain 1–20 entries.');
  }
  const steps = definition.steps.map(parseStep);
  for (const [index,step] of steps.entries()) {
    const previous=steps[index-1]?.kind;
    if (step.kind === 'brain_rewrite' && (previous!=='email_draft' || (index!==steps.length-1 && steps[index+1]?.kind!=='email_send'))) {
      throw new WorkflowDefinitionError('Brain must follow a draft and only a delivery request may follow Brain.');
    }
    if (step.kind === 'email_send' && ((previous !== 'email_draft' && previous !== 'brain_rewrite') || index !== steps.length-1)) {
      throw new WorkflowDefinitionError('Email delivery must be last and follow a draft or Brain rewrite.');
    }
  }
  const ids = new Set<string>();
  for (const step of steps) {
    if (ids.has(step.id)) throw new WorkflowDefinitionError(`step id is repeated: ${step.id}.`);
    ids.add(step.id);
  }
  return { schemaVersion: 1, id, name, trigger: parsedTrigger, steps };
}

/** Validate the immutable event envelope used by both dry run and worker execution. */
export function parseWorkflowEvent(value: unknown): WorkflowEvent {
  const event = requireRecord(value, 'workflow event');
  requireExactKeys(event, ['id', 'tenantId', 'eventType', 'aggregateType', 'aggregateId', 'payload', 'occurredAt'],
    ['id', 'tenantId', 'eventType', 'aggregateType', 'aggregateId', 'payload', 'occurredAt'], 'workflow event');
  const id = requireString(event.id, 'event id', 1, 128, /^[A-Za-z0-9._:-]+$/);
  const tenantId = requireString(event.tenantId, 'event tenantId', 1, 100, /^[A-Za-z0-9._-]+$/);
  const eventType = requireString(event.eventType, 'event eventType', 1, 120, eventTypePattern);
  const aggregateType = requireString(event.aggregateType, 'event aggregateType', 1, 100, /^[A-Za-z][A-Za-z0-9._-]*$/);
  const aggregateId = requireString(event.aggregateId, 'event aggregateId', 1, 128, /^[A-Za-z0-9._:-]+$/);
  const payload = requireRecord(event.payload, 'event payload');
  requireExactKeys(payload, ['actorId', 'details'], ['actorId', 'details'], 'event payload');
  const actorId = requireString(payload.actorId, 'event actorId', 1, 128, /^[A-Za-z0-9._:-]+$/);
  const details = requireRecord(payload.details, 'event details');
  const occurredAt = requireString(event.occurredAt, 'event occurredAt', 1, 40);
  if (!Number.isFinite(Date.parse(occurredAt))) throw new WorkflowDefinitionError('event occurredAt must be a valid timestamp.');
  return { id, tenantId, eventType, aggregateType, aggregateId, payload: { actorId, details }, occurredAt: new Date(occurredAt).toISOString() };
}

function resolveField(event: WorkflowEvent, field: string): unknown {
  if (field === 'event.id') return event.id;
  if (field === 'event.tenantId') return event.tenantId;
  if (field === 'event.eventType') return event.eventType;
  if (field === 'event.aggregateType') return event.aggregateType;
  if (field === 'event.aggregateId') return event.aggregateId;
  if (field === 'event.occurredAt') return event.occurredAt;
  if (field === 'event.payload.actorId') return event.payload.actorId;
  const match = /^event\.payload\.details\.([A-Za-z][A-Za-z0-9_-]{0,63})$/.exec(field);
  if (!match) return undefined;
  const details = event.payload.details;
  return isRecord(details) ? details[match[1] ?? ''] : undefined;
}

function matchesCondition(event: WorkflowEvent, condition: WorkflowCondition): boolean {
  const actual = resolveField(event, condition.field);
  if (actual === undefined) return false;
  switch (condition.operator) {
    case 'equals': return Object.is(actual, condition.value);
    case 'not_equals': return !Object.is(actual, condition.value);
    case 'greater_than': return typeof actual === 'number' && typeof condition.value === 'number' && actual > condition.value;
    case 'greater_or_equal': return typeof actual === 'number' && typeof condition.value === 'number' && actual >= condition.value;
    case 'less_than': return typeof actual === 'number' && typeof condition.value === 'number' && actual < condition.value;
    case 'less_or_equal': return typeof actual === 'number' && typeof condition.value === 'number' && actual <= condition.value;
    case 'contains': return typeof actual === 'string' && typeof condition.value === 'string' && actual.includes(condition.value);
  }
}

/** Build a side-effect-free execution plan, optionally applying recorded approval decisions. */
export function planWorkflow(
  definitionInput: WorkflowDefinition | unknown,
  eventInput: WorkflowEvent | unknown,
  approvalDecisions: Readonly<Record<string, 'approved' | 'rejected'>> = {},
): WorkflowPlan {
  const definition = parseWorkflowDefinition(definitionInput);
  const event = parseWorkflowEvent(eventInput);
  if (event.eventType !== workflowTriggerEventType(definition.trigger)) {
    throw new WorkflowDefinitionError('The event does not match the workflow trigger.');
  }

  const planned: PlannedStep[] = [];
  for (let index = 0; index < definition.steps.length; index += 1) {
    const step = definition.steps[index];
    if (!step) continue;

    if (step.kind === 'condition') {
      const matched = matchesCondition(event, step);
      planned.push({ stepId: step.id, kind: step.kind, status: 'completed', result: { matched } });
      if (!matched) {
        for (const skipped of definition.steps.slice(index + 1)) planned.push({ stepId: skipped.id, kind: skipped.kind, status: 'skipped' });
        return { status: 'skipped', steps: planned, nextStepIndex: null };
      }
      continue;
    }

    if (step.kind === 'brain_rewrite') {
      planned.push({stepId:step.id,kind:step.kind,status:'completed',result:{tone:step.tone,mode:'optional_local_review'}});
      continue;
    }

    if (step.kind === 'email_send') {
      planned.push({stepId:step.id,kind:step.kind,status:'completed',result:{requiresAdminConfirmation:true}});
      continue;
    }

    if (step.kind === 'email_draft') {
      const result = renderDraft(step,event);
      if ('error' in result) {
        planned.push({ stepId:step.id, kind:step.kind, status:'skipped', result });
        for (const later of definition.steps.slice(index + 1)) planned.push({stepId:later.id, kind:later.kind, status:'skipped'});
        return { status:'skipped', steps:planned, nextStepIndex:null };
      }
      const next=definition.steps[index+1];
      const brain=next?.kind==='brain_rewrite' ? next : null;
      const delivery=definition.steps[index+(brain?2:1)]?.kind==='email_send';
      planned.push({stepId:step.id,kind:step.kind,status:'completed',result:{
        ...result,...(brain ? {brainTone:brain.tone} : {}),...(delivery ? {delivery:'pending'} : {}),
      }});
      continue;
    }

    if (step.kind === 'approval') {
      const decision = approvalDecisions[step.id];
      if (!decision) {
        planned.push({ stepId: step.id, kind: step.kind, status: 'waiting_approval', result: { message: step.message } });
        return { status: 'waiting_approval', steps: planned, nextStepIndex: index + 1 };
      }
      if (decision === 'rejected') {
        planned.push({ stepId: step.id, kind: step.kind, status: 'rejected', result: { message: step.message } });
        for (const skipped of definition.steps.slice(index + 1)) planned.push({ stepId: skipped.id, kind: skipped.kind, status: 'skipped' });
        return { status: 'rejected', steps: planned, nextStepIndex: null };
      }
      planned.push({ stepId: step.id, kind: step.kind, status: 'approved', result: { message: step.message } });
      continue;
    }

    planned.push({ stepId: step.id, kind: step.kind, status: 'completed', result: {
      severity: step.severity, title: step.title, message: step.message,
    } });
  }
  return { status: 'completed', steps: planned, nextStepIndex: null };
}
