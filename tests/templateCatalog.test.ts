import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TEMPLATE_FAMILIES,
  VISUAL_PRESETS,
  resolveVisualPreset,
  getVisualPreset,
  isValidTemplateSelection,
} from '../src/shared/templateCatalog.ts';

test('catalog has six families and 24 distinct durable visual presets', () => {
  assert.equal(TEMPLATE_FAMILIES.length, 6);
  assert.equal(VISUAL_PRESETS.length, 24);
  assert.equal(new Set(VISUAL_PRESETS.map(p => p.id)).size, 24);
  for (const family of TEMPLATE_FAMILIES) {
    assert.equal(VISUAL_PRESETS.filter(p => p.familyId === family.id).length, 4);
  }
});

test('every preset uses only supported LocalSites.pro theme and design values', () => {
  const skins = ['classic', 'tradesman', 'airy', 'heritage'];
  const heroes = ['split-with-photo', 'centered-banner', 'photo-background', 'compact-banner'];
  for (const p of VISUAL_PRESETS) {
    assert.ok(skins.includes(p.theme.skin));
    assert.ok(heroes.includes(p.design.hero));
    assert.ok(['classic-bar', 'centered-nav'].includes(p.design.header));
    assert.ok(['photo-left', 'photo-right'].includes(p.design.about));
    assert.ok(['card-grid', 'icon-rows'].includes(p.design.why));
    assert.ok(['card-grid', 'detailed-list'].includes(p.design.services));
    assert.ok(['four-columns', 'brand-columns'].includes(p.design.footer));
    for (const color of [p.theme.accent, p.theme.ink, p.theme.paper]) {
      assert.match(color, /^#[0-9A-Fa-f]{6}$/);
    }
  }
});

test('auto selection is stable for same domain and case-insensitive', () => {
  const a = resolveVisualPreset('auto', 'MyLoansExample.com');
  const b = resolveVisualPreset(undefined, 'myloansexample.com');
  assert.equal(a.id, b.id);
});

test('auto selection spreads families across a portfolio rather than using one layout', () => {
  const ids = Array.from({length: 48}, (_,i) =>
    resolveVisualPreset('auto', 'site-' + i + '.example').familyId
  );
  assert.ok(new Set(ids).size >= 4);
});

test('explicit selection always overrides automatic choice, invalid IDs are blocked', () => {
  assert.equal(resolveVisualPreset('editorial-3', 'anything.example').id, 'editorial-3');
  assert.equal(getVisualPreset('fintech-2')?.familyId, 'fintech');
  assert.equal(isValidTemplateSelection('auto'), true);
  assert.equal(isValidTemplateSelection('corporate-4'), true);
  assert.equal(isValidTemplateSelection('arbitrary'), false);
  assert.throws(() => resolveVisualPreset('not-a-template', 'anything'), /Unknown/);
});
