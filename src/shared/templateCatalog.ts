/**
 * Visual Presets v1. Only passes supported LocalSites.pro theme/design fields.
 * These presets are layout combinations, not six independent website renderers.
 * Section ordering, embedded applications and image styles are NOT controlled by
 * the current LocalSites.pro create_website theme/design API.
 */
export type TemplateFamilyId =
  | 'comparison'
  | 'fintech'
  | 'friendly'
  | 'corporate'
  | 'editorial'
  | 'local';

export type TemplateSkin = 'classic' | 'tradesman' | 'airy' | 'heritage';
export type HeaderLayout = 'classic-bar' | 'centered-nav';
export type HeroLayout =
  | 'split-with-photo' | 'centered-banner' | 'photo-background' | 'compact-banner';
export type AboutLayout = 'photo-left' | 'photo-right';
export type WhyLayout = 'card-grid' | 'icon-rows';
export type ServicesLayout = 'card-grid' | 'detailed-list';
export type FooterLayout = 'four-columns' | 'brand-columns';

export interface VisualTheme {
  skin: TemplateSkin;
  accent: string;
  ink: string;
  paper: string;
  font: string;
}
export interface VisualDesign {
  header: HeaderLayout;
  hero: HeroLayout;
  about: AboutLayout;
  why: WhyLayout;
  services: ServicesLayout;
  footer: FooterLayout;
}
export interface TemplateFamily {
  id: TemplateFamilyId;
  name: string;
  description: string;
  previewSections: string[];
  theme: VisualTheme;
  baseDesign: VisualDesign;
}
export interface VisualPreset {
  id: string;
  familyId: TemplateFamilyId;
  familyName: string;
  name: string;
  description: string;
  previewSections: string[];
  theme: VisualTheme;
  design: VisualDesign;
  version: 1;
}

export const TEMPLATE_FAMILIES: readonly TemplateFamily[] = [
  {
    id: 'comparison', name: 'Comparison First',
    description: 'Structured comparison and decision-guide feel',
    previewSections: ['Comparison hero', 'Educational comparison', 'Checklist', 'FAQ'],
    theme: { skin: 'classic', accent: '#2563EB', ink: '#172554', paper: '#F8FAFC', font: 'Inter' },
    baseDesign: { header: 'classic-bar', hero: 'compact-banner', about: 'photo-right', why: 'card-grid', services: 'detailed-list', footer: 'four-columns' },
  },
  {
    id: 'fintech', name: 'Modern Fintech',
    description: 'Bold contemporary hero and clean benefit cards',
    previewSections: ['Fintech hero', 'Value cards', 'Process', 'FAQ'],
    theme: { skin: 'airy', accent: '#2563EB', ink: '#0F172A', paper: '#F8FAFC', font: 'Inter' },
    baseDesign: { header: 'centered-nav', hero: 'split-with-photo', about: 'photo-left', why: 'icon-rows', services: 'card-grid', footer: 'brand-columns' },
  },
  {
    id: 'friendly', name: 'Friendly Finance',
    description: 'Approachable, warm and educational presentation',
    previewSections: ['Welcoming hero', 'Education topics', 'Steps', 'Questions'],
    theme: { skin: 'airy', accent: '#0D9488', ink: '#134E4A', paper: '#F0FDFA', font: 'Inter' },
    baseDesign: { header: 'centered-nav', hero: 'centered-banner', about: 'photo-right', why: 'card-grid', services: 'card-grid', footer: 'brand-columns' },
  },
  {
    id: 'corporate', name: 'Corporate Trust',
    description: 'Formal information hierarchy and credibility sections',
    previewSections: ['Credibility hero', 'Organization facts', 'Educational guides', 'FAQ'],
    theme: { skin: 'heritage', accent: '#1D4ED8', ink: '#1E293B', paper: '#FFFFFF', font: 'Georgia' },
    baseDesign: { header: 'classic-bar', hero: 'split-with-photo', about: 'photo-left', why: 'icon-rows', services: 'detailed-list', footer: 'four-columns' },
  },
  {
    id: 'editorial', name: 'Editorial / SEO',
    description: 'Text-first guidebook and article-oriented layout',
    previewSections: ['Editorial hero', 'Learning topics', 'In-depth guides', 'Resources'],
    theme: { skin: 'classic', accent: '#7C3AED', ink: '#292524', paper: '#FAFAF9', font: 'Georgia' },
    baseDesign: { header: 'classic-bar', hero: 'centered-banner', about: 'photo-right', why: 'icon-rows', services: 'detailed-list', footer: 'four-columns' },
  },
  {
    id: 'local', name: 'Local Finance Guide',
    description: 'Location-forward educational guides and FAQ',
    previewSections: ['Local guide hero', 'Area context', 'Loan education', 'FAQ'],
    theme: { skin: 'tradesman', accent: '#B45309', ink: '#292524', paper: '#FFFBEB', font: 'Inter' },
    baseDesign: { header: 'classic-bar', hero: 'compact-banner', about: 'photo-left', why: 'card-grid', services: 'card-grid', footer: 'brand-columns' },
  },
] as const;

const VARIATION_LABELS = ['Signature', 'Split', 'Centered', 'Compact'] as const;
const HERO_VARIATIONS: readonly HeroLayout[] = [
  'split-with-photo', 'photo-background', 'centered-banner', 'compact-banner',
];

export const VISUAL_PRESETS: readonly VisualPreset[] = TEMPLATE_FAMILIES.flatMap((family) =>
  VARIATION_LABELS.map((label, index): VisualPreset => {
    // Preset 1 preserves each family signature. Others vary the geometry,
    // reading flow and component choices in the allowed MCP API.
    const design: VisualDesign = index === 0
      ? { ...family.baseDesign }
      : {
          ...family.baseDesign,
          hero: HERO_VARIATIONS[index],
          header: index === 2 ? 'centered-nav' : 'classic-bar',
          about: index % 2 === 0 ? 'photo-right' : 'photo-left',
          why: index === 3 ? 'card-grid' : 'icon-rows',
          services: index === 2 ? 'card-grid' : 'detailed-list',
          footer: index % 2 === 0 ? 'brand-columns' : 'four-columns',
        };
    return {
      id: `${family.id}-${index + 1}`,
      familyId: family.id,
      familyName: family.name,
      name: `${family.name} / ${label}`,
      description: family.description,
      previewSections: [...family.previewSections],
      theme: { ...family.theme },
      design,
      version: 1,
    };
  })
);

export const DEFAULT_TEMPLATE_SELECTION = 'auto';

export function getVisualPreset(id: string): VisualPreset | undefined {
  return VISUAL_PRESETS.find((p) => p.id === id);
}

export function isValidTemplateSelection(value: string): boolean {
  return value === DEFAULT_TEMPLATE_SELECTION || Boolean(getVisualPreset(value));
}

function stableHash(text: string): number {
  let hash = 2166136261;
  for (const character of text) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Auto is stable for a website's normalized domain. It distributes across
 * six families; individual results are deterministic, not random per build.
 */
export function resolveVisualPreset(selection: string | undefined, seed: string): VisualPreset {
  if (selection && selection !== DEFAULT_TEMPLATE_SELECTION) {
    const chosen = getVisualPreset(selection);
    if (!chosen) throw new Error('Unknown visual template preset.');
    return chosen;
  }
  const normalized = seed.trim().toLowerCase() || 'new-website';
  const family = TEMPLATE_FAMILIES[stableHash(normalized) % TEMPLATE_FAMILIES.length];
  const variant = (stableHash('variant:' + normalized) % VARIATION_LABELS.length) + 1;
  return getVisualPreset(`${family.id}-${variant}`)!;
}
