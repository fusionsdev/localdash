import assert from 'node:assert/strict';
import test from 'node:test';
import { allocateBatchPresets, parseBatchCsv } from '../src/shared/batchPlan.ts';

test('imports a BOM, quoted commas, escaped quotes and CRLF records', () => {
  const rows = parseBatchCsv('\uFEFFbrand_name,domain,city,state\r\n"Alpha ""Loan"", LLC",ALPHA.EXAMPLE,"New York",ny\r\n');
  assert.deepEqual(rows, [{ brandName: 'Alpha "Loan", LLC', domain: 'alpha.example', city: 'New York', state: 'NY', preset: '', sourceDomain: '' }]);
});

test('rejects malformed input and case-insensitive duplicate domains', () => {
  const header = 'brand_name,domain,city,state\n';
  assert.throws(() => parseBatchCsv(header + 'Alpha,one.example,Austin,TX\nBravo,ONE.example,Tampa,FL'), /duplicate domain/i);
  assert.throws(() => parseBatchCsv(header + '"Alpha,one.example,Austin,TX'), /quote/i);
});

test('balances families and uses every preset before repeating', () => {
  const rows = parseBatchCsv('brand_name,domain,city,state\n' + Array.from({ length: 25 }, (_, i) => `Test ${i},test-${String(i).padStart(2, "0")}.example,Austin,TX`).join('\n'));
  const presets = allocateBatchPresets(rows, 'auto');
  assert.equal(new Set(presets.slice(0, 6).map(preset => preset.familyId)).size, 6);
  assert.equal(new Set(presets.slice(0, 24).map(preset => preset.id)).size, 24);
  assert.deepEqual(allocateBatchPresets(rows, 'auto'), presets);
});

test('supports explicit presets and preserves auto assignment if rows are reordered', () => {
  const rows = parseBatchCsv('brand_name,domain,city,state,preset,source_domain\nAlpha,alpha.example,Mesa,AZ,fintech-2,SOURCE.EXAMPLE\nBravo,bravo.example,Tampa,FL,local-3,');
  assert.equal(rows[0].sourceDomain, 'source.example');
  assert.deepEqual(allocateBatchPresets(rows, 'manual').map(preset => preset.id), ['fintech-2', 'local-3']);
  assert.deepEqual(allocateBatchPresets(rows.slice().reverse(), 'auto'), allocateBatchPresets(rows, 'auto').reverse());
  assert.throws(() => allocateBatchPresets([{ ...rows[0], preset: 'unknown' }], 'manual'), /valid preset/);
});

test('keeps ten areas on one brand and carries the Cloudflare connection', () => {
  const areas = Array.from({ length: 10 }, (_, index) => `Area ${index}`);
  const rows = parseBatchCsv('brand_name,domain,areas,cloudflare_account\nAlpha,alpha.example,"' + areas.join('\n') + '",local-seo');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].areas, areas);
  assert.equal(rows[0].cloudflareAccount, 'local-seo');
  assert.equal(rows[0].city, 'United States');
  assert.throws(() => parseBatchCsv('brand_name,domain,areas\nAlpha,alpha.example,Arizona;arizona'), /distinct areas/);
});
