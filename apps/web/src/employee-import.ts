import type { Warehouse } from './api';

export const csvHeader = 'username,displayName,role,warehouseGrants';
export const maxBytes = 256 * 1024;
type Issue = 'columns' | 'username' | 'duplicate' | 'existing' | 'name' | 'role' | 'access';
export type Employee = {
  line: number;
  username: string;
  displayName: string;
  role: string;
  access: string;
  warehouseGrants: { warehouseId: string; accessLevel: 'view' | 'edit' }[];
  errors: Issue[];
};

// One physical line per employee, with CSV quoting and doubled quote escapes.
function fields(line: string, separator: string) {
  const values: string[] = [];
  let i = 0;
  while (values.length < 4) {
    let value = '';
    if (line[i] === '"') {
      i++;
      while (i < line.length) {
        if (line[i] !== '"') value += line[i++];
        else if (line[i + 1] === '"') { value += '"'; i += 2; }
        else break;
      }
      if (line[i++] !== '"') return [];
    } else {
      while (i < line.length && line[i] !== separator) {
        if (line[i] === '"') return [];
        value += line[i++];
      }
    }
    values.push(value.trim());
    if (i === line.length) return values;
    if (line[i++] !== separator) return [];
  }
  return [];
}

export function previewEmployees(text: string, users: { username: string }[], warehouses: Pick<Warehouse, 'id' | 'code'>[]) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  const separator = lines[0]?.includes(';') ? ';' : ',';
  const header = fields(lines[0] ?? '', separator);
  if (header.join(',') !== csvHeader || header.length !== 4)
    throw new Error('header');
  const existing = new Set(users.map(user => user.username.toLowerCase()));
  const counts = new Map<string, number>();
  const rows: Employee[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) continue;
    if (rows.length >= 100) throw new Error('size');
    const parts = fields(line, separator);
    if (parts.length !== 4) {
      rows.push({ line: i + 1, username: '', displayName: '', role: '', access: '', warehouseGrants: [], errors: ['columns'] });
      continue;
    }
    const [raw = '', displayName = '', role = '', access = ''] = parts;
    const username = raw.toLowerCase();
    const row: Employee = { line: i + 1, username, displayName, role, access, warehouseGrants: [], errors: [] };
    if (!/^[a-zA-Z0-9._-]{3,48}$/.test(raw)) row.errors.push('username');
    if (existing.has(username)) row.errors.push('existing');
    counts.set(username, (counts.get(username) ?? 0) + 1);
    if (!displayName || displayName.length > 120 || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(displayName)) row.errors.push('name');
    if (!['operator', 'viewer', 'warehouse_manager', 'admin'].includes(role)) row.errors.push('role');
    // Admins have unrestricted access. Never imply that a grant can restrict it.
    if (role === 'admin' && access) row.errors.push('access');
    else if (access) {
      const seen = new Set<string>();
      for (const grant of access.split('|')) {
        const [code, level, extra] = grant.trim().split(':');
        const matches = warehouses.filter(w => w.code === code);
        const warehouse = matches[0];
        if (!warehouse || matches.length !== 1 || seen.has(warehouse.id) || seen.size >= 100 ||
            extra !== undefined || (level !== 'view' && level !== 'edit') || (role === 'viewer' && level === 'edit')) {
          row.errors.push('access');
          break;
        }
        seen.add(warehouse.id);
        row.warehouseGrants.push({ warehouseId: warehouse.id, accessLevel: level });
      }
    }
    rows.push(row);
  }
  if (!rows.length) throw new Error('size');
  for (const row of rows) if ((counts.get(row.username) ?? 0) > 1) row.errors.push('duplicate');
  return rows;
}
