#!/usr/bin/env node
/**
 * Scan reachable Git history for obvious secrets without printing their values.
 * This is intentionally a small offline preflight, not a complete secret audit.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { decodeText, isSensitiveFileName, scanText } from './security-preflight.mjs';

const execFileAsync = promisify(execFile);
const MAX_TEXT_BYTES = 2_000_000;

async function git(root, args, options = {}) {
  try {
    const result = await execFileAsync('git', ['--no-replace-objects', ...args], {
      cwd: root,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
      encoding: options.encoding ?? 'utf8',
      maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
      windowsHide: true,
    });
    return result.stdout;
  } catch {
    throw new Error(`git ${args[0]} failed; history scan incomplete`);
  }
}

function parseTree(output) {
  return output.split('\0').flatMap((record) => {
    if (!record) return [];
    const tab = record.indexOf('\t');
    if (tab < 0) throw new Error('Malformed Git tree entry');
    if (/^160000 commit /.test(record)) return []; // External submodule repository
    const header = /^(\S+)\s+(\S+)\s+([0-9a-f]+)\s+(\d+)$/.exec(record.slice(0, tab));
    if (!header || header[2] !== 'blob') throw new Error('Missing or malformed Git blob metadata');
    return [{ objectId: header[3], size: Number(header[4]), file: record.slice(tab + 1), mode: header[1] }];
  });
}

export async function scanHistory(root) {
  const absolute = path.resolve(root);
  if ((await git(absolute, ['rev-parse', '--is-shallow-repository'])).trim() !== 'false') {
    throw new Error('Full Git history required; shallow repository detected');
  }
  const commitsRaw = await git(absolute, ['rev-list', '--all', '--reflog']);
  const commits = commitsRaw.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  if (commits.length === 0) throw new Error('repository has no reachable commits or reflog entries');

  const seenBlobs = new Set();
  const reportedArtifactPaths = new Set();
  const findings = [];
  let scannedBlobs = 0;
  let skippedBinary = 0;
  let skippedOversized = 0;
  const tags = new Set();
  const refs = await git(absolute, ['for-each-ref', '--format=%(objecttype) %(objectname)']);
  for (const ref of refs.split(/\r?\n/)) {
    if (ref.startsWith('tag ')) tags.add(ref.slice(4));
  }
  // Annotated tags can point to other annotated tags, including unreferenced inner tags.
  for (const id of tags) {
    const raw = await git(absolute, ['cat-file', 'tag', id]);
    const nested = /^object ([a-f0-9]+)\ntype tag\n/.exec(raw);
    if (nested) tags.add(nested[1]);
    for (const item of scanText(raw, '<annotated tag>')) {
      findings.push({ ...item, object: id.slice(0, 12) });
    }
  }

  for (const commit of commits) {
    const raw = await git(absolute, ['cat-file', 'commit', commit]);
    for (const item of scanText(raw, '<commit>')) {
      findings.push({ ...item, commit: commit.slice(0, 12) });
    }
    const tree = parseTree(await git(absolute, ['ls-tree', '-r', '-l', '-z', commit]));
    for (const entry of tree) {
      const artifactKey = `${entry.file}:${entry.objectId}`;
      if (isSensitiveFileName(path.posix.basename(entry.file)) && !reportedArtifactPaths.has(artifactKey)) {
        reportedArtifactPaths.add(artifactKey);
        findings.push({
          kind: 'artifact', file: entry.file, line: null, reason: 'sensitive file path found in Git history',
          commit: commit.slice(0, 12), blob: entry.objectId.slice(0, 12),
        });
      }
      if (seenBlobs.has(entry.objectId)) continue;
      seenBlobs.add(entry.objectId);
      if (entry.size > MAX_TEXT_BYTES) {
        skippedOversized += 1;
        continue;
      }
      const bytes = await git(absolute, ['cat-file', 'blob', entry.objectId], { encoding: 'buffer', maxBuffer: MAX_TEXT_BYTES + 1 });
      const text=decodeText(bytes);
      if (text===null) {
        skippedBinary += 1;
        continue;
      }
      scannedBlobs += 1;
      for (const finding of scanText(text, entry.file)) {
        findings.push({
          ...finding,
          commit: commit.slice(0, 12),
          blob: entry.objectId.slice(0, 12),
        });
      }
    }
  }

  return {
    commits: commits.length,
    annotatedTags: tags.size,
    scannedBlobs,
    skippedBinary,
    skippedOversized,
    findings: findings.sort((left, right) => left.file.localeCompare(right.file) || (left.commit ?? left.object).localeCompare(right.commit ?? right.object) || (left.line ?? 0) - (right.line ?? 0)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rootArg = process.argv[2] && process.argv[2] !== '--root' ? process.argv[2] : process.argv[3];
  const root = rootArg ?? process.cwd();
  try {
    const result = await scanHistory(root);
    if (result.findings.length === 0) {
      console.log(`Security history scan: clean across ${result.commits} commits, ${result.annotatedTags} annotated tags and ${result.scannedBlobs} unique text blobs (${result.skippedBinary} binary, ${result.skippedOversized} oversized skipped).`);
      process.exitCode = 0;
    } else {
      console.error(`Security history scan: ${result.findings.length} finding(s). Values are intentionally omitted.`);
      for (const item of result.findings) {
        const id = item.blob ? `${item.commit}:${item.blob}` : item.commit ?? item.object;
        console.error(`- ${id} ${JSON.stringify(item.file)}${item.line ? `:${item.line}` : ''} [${item.kind}] ${item.reason}`);
      }
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Security history scan failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
