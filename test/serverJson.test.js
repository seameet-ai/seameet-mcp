/**
 * serverJson.test.js — server.json is what the official MCP Registry accepts.
 *
 * Plain node + assert, offline. The registry's schema (2025-09-29) uses camelCase package fields;
 * 0.4.1's first registry publish failed with snake_case `registry_type` (422, after npm had already
 * published). Also checks the versions and name agree with package.json, as publish.yml does.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const server = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const PACKAGE_FIELDS = new Set([
  'registryType', 'registryBaseUrl', 'identifier', 'version', 'fileSha256', 'runtimeHint',
  'transport', 'runtimeArguments', 'packageArguments', 'environmentVariables',
]);

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

check('name matches package.json mcpName', () => assert.equal(server.name, pkg.mcpName));
check('every version matches package.json', () => {
  assert.equal(server.version, pkg.version);
  for (const p of server.packages) assert.equal(p.version, pkg.version);
});
check('packages use only the schema\'s camelCase fields, with the required ones', () => {
  for (const p of server.packages) {
    for (const k of Object.keys(p)) assert.ok(PACKAGE_FIELDS.has(k), `unknown package field "${k}"`);
    for (const k of ['registryType', 'identifier', 'version', 'transport']) assert.ok(p[k], `missing ${k}`);
    assert.equal(p.registryType, 'npm');
    assert.equal(p.identifier, pkg.name);
  }
});

const alias = JSON.parse(readFileSync(new URL('../alias/package.json', import.meta.url), 'utf8'));
check('the seameet short name has this version and depends on it', () => {
  assert.equal(alias.name, 'seameet');
  assert.equal(alias.version, pkg.version);
  assert.equal(alias.dependencies['@seameet/mcp'], `^${pkg.version}`);
  assert.equal(alias.bin.seameet, 'bin/seameet.js');
});

console.log(`\n${passed} passed, 0 failed`);
