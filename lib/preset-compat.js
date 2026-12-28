// Agent-preset host compatibility.
//
// A preset composition may name optional workflow packages that a given DSH
// build does not ship (DSH 0.4.0-rc.1 removed dsh-workflow-ptc, dsh-tool-workflow
// and dsh-tool-ralph). Leaving an enabled row for a missing package makes the
// whole preset `registered-broken`, so it disappears from the mode dropdown.
//
// Adaptation happens on an in-memory clone only. The bundled YAML and the user's
// copy under $DSH_HOME/.agent-presets are never rewritten: the same preset file
// keeps working on hosts that still ship those packages.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const WORKFLOW_ROWS = new Set(['workflow-ptc', 'tool-workflow', 'tool-ralph']);

function packageDirFor(modulesRoot, name) {
  return path.join(modulesRoot, ...name.split('/'));
}

function tryRequireFrom(anchor) {
  if (!anchor || typeof anchor !== 'string') return null;
  const file = /\.(?:c?js|mjs|json)$/i.test(anchor) ? anchor : path.join(anchor, 'package.json');
  try { return createRequire(file); } catch { return null; }
}

function readBaseManifest(candidate, req) {
  try {
    if (req) {
      const pkg = req('@deepseek-ai/dsh-base/package.json');
      if (pkg?.name === '@deepseek-ai/dsh-base') return { dependencies: pkg.dependencies || {}, req };
    }
  } catch { /* fall through to direct file reads */ }
  try {
    if (candidate && fs.existsSync(candidate)) {
      const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (pkg?.name === '@deepseek-ai/dsh-base') {
        const modulesRoot = path.resolve(path.dirname(candidate), '..', '..');
        return { dependencies: pkg.dependencies || {}, req: tryRequireFrom(path.join(modulesRoot, 'dsh-base', 'package.json')), modulesRoot };
      }
    }
  } catch { /* ignore */ }
  return null;
}

/** Locate the host's own dsh-base manifest. Never inspect another DSH install. */
export function loadHostBase(profile) {
  const candidates = [];
  const anchor = profile?.installAnchor;
  if (typeof anchor === 'string' && anchor) {
    const req = tryRequireFrom(anchor);
    const found = readBaseManifest(null, req);
    if (found) return found;
  }
  const res = typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
  if (res) {
    for (const rel of ['app/dsh/node_modules', 'app/node_modules']) {
      const modulesRoot = path.join(res, ...rel.split('/'));
      candidates.push(path.join(packageDirFor(modulesRoot, '@deepseek-ai/dsh-base'), 'package.json'));
    }
  }
  for (const candidate of candidates) {
    const req = tryRequireFrom(candidate);
    const found = readBaseManifest(candidate, req);
    if (found) return found;
  }
  return null;
}

function visit(rows, fn) {
  if (!Array.isArray(rows)) return;
  for (const row of rows) {
    fn(row);
    if (row?.group === true) visit(row.config, fn);
  }
}

function hostResolves(name, hostBase) {
  if (!hostBase) return false;
  if (typeof hostBase.resolve === 'function') {
    try { hostBase.resolve(name); return true; } catch (error) { if (error?.code !== 'MODULE_NOT_FOUND') return true; }
  }
  if (hostBase.req) {
    try { hostBase.req.resolve(name); return true; } catch (error) { if (error?.code !== 'MODULE_NOT_FOUND') return true; }
  }
  if (hostBase.modulesRoot) {
    try { if (fs.existsSync(packageDirFor(hostBase.modulesRoot, name))) return true; } catch { /* ignore */ }
  }
  return false;
}

/**
 * Disable enabled workflow rows that the current host intentionally does not
 * provide. Only when dsh-base declares the preset registry and declares neither
 * workflow engine do we treat absence as intentional; an incomplete install of
 * a host that does declare workflows is left alone so its loader can report it.
 */
export function adaptWorkflowRows(definition, hostBase, warn) {
  if (!hostBase || !hostBase.dependencies) return definition;
  const deps = hostBase.dependencies;
  if (!deps['@deepseek-ai/dsh-agent-preset-registry'] || deps['@deepseek-ai/dsh-workflow-ptc'] || deps['@deepseek-ai/dsh-tool-workflow']) return definition;
  const copy = structuredClone(definition);
  const skipped = new Set();
  visit(copy.plugins, (row) => {
    if (!row || !WORKFLOW_ROWS.has(row.id) || row.name !== '@deepseek-ai/dsh-' + row.id) return;
    if (![false, undefined].includes(row.disabled) || deps[row.name]) return;
    if (hostResolves(row.name, hostBase)) return;
    row.disabled = true;
    skipped.add(row.name);
  });
  if (skipped.size) warn?.(`预设 ${definition.id} 在当前宿主跳过了未提供的组件：${[...skipped].join('、')}。预设文件未修改。`);
  return skipped.size ? copy : definition;
}

/** Entry point used before registry.register(): clone + disable only absent optional rows. */
export function adaptPresetToHost(definition, { profile = null, hostBase = null, warn = null } = {}) {
  let host = hostBase;
  if (!host) {
    try { host = loadHostBase(profile); } catch { host = null; }
  }
  return adaptWorkflowRows(definition, host, warn);
}
