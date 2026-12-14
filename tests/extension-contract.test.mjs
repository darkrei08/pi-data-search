import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const extensionSource = readFileSync(new URL('../extensions/research.ts', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('extension registers exactly the three research tools over the shared engine', () => {
  for (const name of ['research_search', 'research_read', 'research_status']) {
    assert.equal(extensionSource.split(`name: "${name}"`).length - 1, 1, name);
  }
  assert.equal((extensionSource.match(/pi\.registerTool\(\{/g) ?? []).length, 3);
  assert.match(extensionSource, /from "\.\.\/skills\/pi-data-search\/bin\/search\.mjs"/);
  assert.match(extensionSource, /from "\.\.\/skills\/pi-data-search\/bin\/discovery\.mjs"/);
});

test('extension cannot be turned into a policy bypass by tool arguments', () => {
  assert.doesNotMatch(extensionSource, /allowPrivateNetwork/);
  assert.doesNotMatch(extensionSource, /child_process|spawnSync|execFile|exec\(/);
  // Hosted-keyless authorization is operator configuration resolved in the
  // shared budget module (env + settings file, deny-wins), never a tool parameter.
  const budgetSource = readFileSync(new URL('../skills/pi-data-search/bin/budget.mjs', import.meta.url), 'utf8');
  assert.match(budgetSource, /process\.env\.RESEARCH_ALLOW_HOSTED_KEYLESS/);
  assert.match(extensionSource, /resolveAllowHostedKeyless\(\)/);
  assert.doesNotMatch(extensionSource, /allowHostedKeyless:\s*params\./);
  assert.doesNotMatch(extensionSource, /params\.\w*[Pp]olicy/);
  assert.doesNotMatch(extensionSource, /allowPaidProviders:\s*true/);
});

test('package manifest publishes the extension with host-provided peers', () => {
  assert.deepEqual(pkg.pi?.extensions, ['./extensions/research.ts']);
  assert.ok(pkg.files.includes('extensions'));
  // Ranges anchored to the verified host: pi-coding-agent 1.10.0 bundles
  // typebox 1.3.27; behavior tests exercise the handlers against that API.
  assert.equal(pkg.peerDependencies?.typebox, '^1.3.0');
  assert.equal(pkg.peerDependencies?.['@earendil-works/pi-coding-agent'], '^1.10.0');
  assert.equal(pkg.dependencies?.typebox, undefined);
});

test('one install path only: no project-local duplicate of the extension', () => {
  // Two configured copies collide: Pi 1.10 fails the second extension's load
  // because the tool names are already registered, and an extension cannot
  // detect the duplicate on its own (getAllTools throws during extension
  // loading). Repo and package installs must therefore stay single-copy;
  // a developer session uses `pi -e ./extensions/research.ts`.
  assert.equal(existsSync(new URL('../.pi/extensions/research.ts', import.meta.url)), false);
  assert.doesNotMatch(extensionSource, /Symbol\.for\("pi-data-search\.researchExtension"\)/);
  // No load-time ownership detection: Pi does not expose the tool registry
  // while extensions load, so the factory must simply register its tools.
  assert.doesNotMatch(extensionSource, /getAllTools|sourceInfo|readPackageIdentity/);
});
