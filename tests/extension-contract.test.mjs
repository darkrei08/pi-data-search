import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const extensionSource = readFileSync(new URL('../extensions/research.ts', import.meta.url), 'utf8');
const projectLocalSource = readFileSync(new URL('../.pi/extensions/research.ts', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('extension registers exactly the three research tools over the shared engine', () => {
  for (const name of ['research_search', 'research_read', 'research_status']) {
    assert.equal(extensionSource.split(`name: "${name}"`).length - 1, 1, name);
  }
  assert.equal((extensionSource.match(/registerTool\(/g) ?? []).length, 3);
  assert.match(extensionSource, /from "\.\.\/skills\/pi-data-search\/bin\/search\.mjs"/);
  assert.match(extensionSource, /from "\.\.\/skills\/pi-data-search\/bin\/discovery\.mjs"/);
});

test('extension cannot be turned into a policy bypass by tool arguments', () => {
  assert.doesNotMatch(extensionSource, /allowPrivateNetwork/);
  assert.doesNotMatch(extensionSource, /child_process|spawnSync|execFile|exec\(/);
  // Hosted-keyless authorization is operator env configuration, never a tool parameter.
  assert.match(extensionSource, /process\.env\.RESEARCH_ALLOW_HOSTED_KEYLESS/);
  assert.doesNotMatch(extensionSource, /allowHostedKeyless:\s*params\./);
  assert.doesNotMatch(extensionSource, /params\.\w*[Pp]olicy/);
  assert.doesNotMatch(extensionSource, /allowPaidProviders:\s*true/);
});

test('package manifest publishes the extension with host-provided peers', () => {
  assert.deepEqual(pkg.pi?.extensions, ['./extensions/research.ts']);
  assert.ok(pkg.files.includes('extensions'));
  assert.equal(pkg.peerDependencies?.typebox, '*');
  assert.equal(pkg.peerDependencies?.['@earendil-works/pi-coding-agent'], '*');
  assert.equal(pkg.dependencies?.typebox, undefined);
});

test('project-local extension re-exports the canonical module', () => {
  assert.match(projectLocalSource, /from "\.\.\/\.\.\/extensions\/research\.ts"/);
});
