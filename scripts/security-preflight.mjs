#!/usr/bin/env node
/**
 * Local release preflight for obvious secrets and sensitive working-tree artifacts.
 * This deliberately uses only Node's standard library and never prints matched values.
 */
import { readdir, stat } from 'node:fs/promises';
import {readProjectFile} from './read-private-file.mjs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const EXCLUDED_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.turbo']);
const SENSITIVE_FILE = /^(?:\.env(?:\.[^/]*)?|.*\.env(?:\.[^/]*)?|.*\.(?:pem|key|p12|pfx|jks|crt|cer|der|sqlite(?:3)?(?:-(?:wal|shm))?|db(?:-(?:wal|shm))?))$/i;
const PLACEHOLDER = /^(?:$|change(?:me|[-_]?this)?|changeme123|example|sample|dummy|test|testing|local(?:[-_]?only)?|replace(?:[-_]?me)?|redacted|your[-_]?value|<[^>]+>|\$\{[^}]+\}|\*+)$/i;
const ENV_EXAMPLE = /(?:^|\.)env\.example(?:\.local)?$/i;

export function isSensitiveFileName(fileName) {
  return /\.(sqbak|dump|keystore|apk|idsig|aab|exe|msix|pdb)$/i.test(fileName) || /^local\.properties$/i.test(fileName)
    || (SENSITIVE_FILE.test(fileName) && !ENV_EXAMPLE.test(fileName));
}

// Windows PowerShell can write configuration exports in UTF-16. Check the BOM
// before classifying a file with embedded NUL bytes as binary.
export function decodeText(bytes) {
  const marker=bytes.length>=2 ? bytes.readUInt16BE(0) : 0;
  if (marker===0xfffe || marker===0xfeff) {
    const text=new TextDecoder(marker===0xfffe?'utf-16le':'utf-16be').decode(bytes);
    if (!text.includes('\0')) return text;
  }
  return bytes.includes(0) ? null : bytes.toString('utf8');
}

function displayPath(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function isPlaceholder(value) {
  const normalized = value.trim().replace(/^['"`]|['"`]$/g, '');
  return PLACEHOLDER.test(normalized)
    || /^postgres(?:ql)?:\/\/[a-z_][a-z0-9_]*:\$\{[A-Z_][A-Z0-9_]*(?::\?[a-zA-Z0-9_-]+)?\}@[a-z0-9.-]+(?::[0-9]+)?\/[a-zA-Z0-9_-]+$/.test(normalized)
    || /(?:^|[:/@])change[-_]?me(?:[:/@]|$)/i.test(normalized)
    || /(?:example|sample|placeholder|dummy|fake|test|local)[-_]?(?:secret|token|key|password)/i.test(normalized)
    || /(?:must[-_]?not[-_]?be[-_]?persisted|choose[-_]?at[-_]?least)/i.test(normalized)
    || /(?:^|[-_])(?:test|local|demo|fixture)(?:[-_]|$)/i.test(normalized);
}

function isNonSecretName(name) {
  return /(?:^|[-_])(?:dummy|example|sample|test|testing|fixture|pattern|regex)(?:[-_]|$)/i.test(name);
}

function finding(kind, file, line, reason) {
  return { kind, file, line, reason };
}

export function scanText(text, file) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  const patterns = [
    [/\bSQUIRREL_AI_HISTORY_KEY["']?\s*[:=]\s*["']?[A-Za-z0-9+/]{43}=/i, 'Brain history encryption key'],
    [/\bSQUIRREL_AI_PROFILE_[A-Z][A-Z0-9_]*_KEY["']?\s*[:=]\s*["']?[A-Za-z0-9_+./=-]{20,}/i, 'Brain profile credential'],
    [/\b(?:SQUIRREL_(?:NEXT_)?TOTP_KEY|totpKeyHex)["']?\s*[:=]\s*["']?[0-9a-f]{64}\b/i, 'authenticator encryption key'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key material'],
    [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, 'AWS access key'],
    [/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/, 'GitHub token'],
    [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
    [/\bsk_live_[A-Za-z0-9]{16,}\b/, 'Stripe live secret'],
    [/\bnpm_[A-Za-z0-9]{30,}\b/, 'npm token'],
    [/\bAIza[0-9A-Za-z_-]{30,}\b/, 'Google API key'],
  ];
  const assignment = /(?<![A-Za-z0-9_.-])["'`]?([A-Za-z0-9_.-]*(api[_-]?key|secret|token|password|private[_-]?key|credential|authorization|connection[_-]?string|database[_-]?url)[A-Za-z0-9_.-]*)["'`]?\s*[:=]\s*(["'`]?)([^\s,;"'`]{20,})\3/gi;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const [pattern, reason] of patterns) {
      if (pattern.test(line)) findings.push(finding('secret', file, index + 1, reason));
    }
    for (const [, name, category, quote, value] of line.matchAll(assignment)) {
      if (!isNonSecretName(name) && (quote || name === name.toUpperCase()) && !isPlaceholder(value)) {
        findings.push(finding('secret', file, index + 1, `suspicious ${category} assignment`));
      }
    }
  }
  return findings;
}

async function walk(root, current, results) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    if (entry.isDirectory() && (EXCLUDED_DIRECTORIES.has(entry.name) || entry.name === '.squirrel' || entry.name.startsWith('.sqlite-maintenance-test-'))) continue;
    const fullPath = path.join(current, entry.name);
    if (entry.isDirectory() && displayPath(root, fullPath) === 'apps/desktop/target') continue;
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      await walk(root, fullPath, results);
      continue;
    }
    const relative = displayPath(root, fullPath);
    if (isSensitiveFileName(entry.name)) {
      results.push(finding('artifact', relative, null, 'sensitive file type in working tree'));
    }
    if (entry.isSymbolicLink()) continue;
    if (!entry.isFile()) throw new Error('Unsupported working-tree entry');
    const bytes = readProjectFile(fullPath,2_000_000,'Working-tree file changed during scan');
    if (!bytes) continue;
    const text = decodeText(bytes);
    if (text===null) continue;
    results.push(...scanText(text, relative));
  }
}

export async function scanTree(root) {
  const absolute = path.resolve(root);
  const info = await stat(absolute);
  if (!info.isDirectory()) throw new Error(`Scan root is not a directory: ${absolute}`);
  const results = [];
  await walk(absolute, absolute, results);
  const unique = new Map(results.map((item) => [`${item.kind}:${item.file}:${item.line}:${item.reason}`, item]));
  return [...unique.values()].sort((left, right) => left.file.localeCompare(right.file) || left.kind.localeCompare(right.kind) || (left.line ?? 0) - (right.line ?? 0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rootArg = process.argv[2] && process.argv[2] !== '--root' ? process.argv[2] : process.argv[3];
  const root = rootArg ?? process.cwd();
  try {
    const findings = await scanTree(root);
    if (findings.length === 0) {
      console.log('Security preflight: no obvious secrets or sensitive working-tree artifacts found.');
      process.exitCode = 0;
    } else {
      console.error(`Security preflight: ${findings.length} finding(s). Values are intentionally omitted.`);
      for (const item of findings) console.error(`- ${JSON.stringify(item.file)}${item.line ? `:${item.line}` : ''} [${item.kind}] ${item.reason}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Security preflight failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
