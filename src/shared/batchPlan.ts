import { TEMPLATE_FAMILIES, VISUAL_PRESETS, getVisualPreset } from './templateCatalog.ts';
import type { CreateWebsiteInput, DryRunBrief, QaScoreSummary } from './types.ts';

export const MAX_BATCH_SITES = 100;
export const MAX_BATCH_WORKERS = 5;
export const MAX_BATCH_CSV_LENGTH = 64_000;

export type BatchMode = 'demo' | 'mock' | 'live';
export type BatchProviderMode = Exclude<BatchMode, 'demo'>;
export type BatchReleaseStatus = 'unapproved' | 'queued' | 'dispatching' | 'monitoring' | 'published' | 'blocked' | 'review';
export type BatchDiversity = 'auto' | 'rotation' | 'manual';
export type BatchStrategy = 'fresh' | 'clone' | 'hybrid';
export type BatchStatus = 'planned' | 'running' | 'paused' | 'completed' | 'stopped';
export type BatchJobStatus = 'planned' | 'queued' | 'running' | 'completed' | 'failed' | 'stopped';
export type BatchAction = 'approve' | 'pause' | 'resume' | 'retry' | 'stop';

export interface BatchCampaignSummary {
  id: string;
  name: string;
  mode: BatchMode;
  status: BatchStatus;
  concurrency: number;
  budgetCents: number;
  strategy: BatchStrategy;
  diversity: BatchDiversity;
  createdAt: string;
}

export interface BatchSite {
  id: string;
  input: CreateWebsiteInput;
  sourceDomain: string;
  brief: DryRunBrief;
  warnings: string[];
  status: BatchJobStatus;
  progress: number;
  attempts: number;
  reservedCents: number;
  error: string | null;
  qa: QaScoreSummary | null;
  remoteId: string | null;
  previewUrl: string | null;
  providerCostUsd: number | null;
  release: {
    status: BatchReleaseStatus;
    approvedAt: string | null;
    publishedUrl: string | null;
    error: string | null;
  } | null;
}

export interface BatchCampaign extends BatchCampaignSummary {
  sites: BatchSite[];
}

interface CsvSite {
  brandName: string;
  domain: string;
  city: string;
  state: string;
  preset: string;
  sourceDomain: string;
  areas?: string[];
  cloudflareAccount?: string;
}

const requiredHeaders = ['brand_name', 'domain'];
const allowedHeaders = [...requiredHeaders, 'city', 'state', 'areas', 'cloudflare_account', 'preset', 'source_domain'];

export function parseBatchCsv(csv: string): CsvSite[] {
  if (csv.length > MAX_BATCH_CSV_LENGTH) throw new Error('The CSV is too large.');

  const records: string[][] = [];
  let record: string[] = [];
  let value = '';
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  const input = csv.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

  function endField() {
    record.push(value.trim());
    value = '';
    state = 'plain';
  }
  function endRecord() {
    endField();
    if (record.some(Boolean)) records.push(record);
    record = [];
  }

  for (const character of input) {
    if (state === 'quoted') {
      if (character === '"') state = 'closed';
      else value += character;
    } else if (character === ',') {
      endField();
    } else if (character === '\n') {
      endRecord();
    } else if (character === '"') {
      if (state === 'closed') value += '"';
      else if (value.length) throw new Error('Unexpected quote in CSV field.');
      state = 'quoted';
    } else {
      if (state === 'closed') throw new Error('Expected a separator after a closing quote.');
      value += character;
    }
  }
  if (state === 'quoted') throw new Error('The CSV contains an unclosed quoted field.');
  endRecord();

  const [rawHeaders = [], ...rows] = records;
  const headers = rawHeaders.map(header => header.toLowerCase());
  if (new Set(headers).size !== headers.length ||
      requiredHeaders.some(header => !headers.includes(header)) ||
      headers.some(header => !allowedHeaders.includes(header))) {
    throw new Error('Use brand_name, domain, city, state, with optional preset and source_domain columns.');
  }
  if (rows.length < 1 || rows.length > MAX_BATCH_SITES) {
    throw new Error(`Import 1 to ${MAX_BATCH_SITES} websites.`);
  }

  const domains = new Set<string>();
  return rows.map((row, index) => {
    const line = `CSV record ${index + 2}`;
    if (row.length !== headers.length) throw new Error(`${line} has the wrong number of fields.`);
    const get = (header: string) => row[headers.indexOf(header)] ?? '';
    const brandName = get('brand_name');
    const domain = get('domain').toLowerCase();
    const areas = get('areas').split(/[;\n]/).map(area => area.trim()).filter(Boolean);
    if (areas.length > 100 || areas.some(area => area.length > 120) ||
        new Set(areas.map(area => area.toLowerCase())).size !== areas.length) {
      throw new Error(`${line} needs up to 100 distinct areas, each at most 120 characters.`);
    }
    const city = get('city') || (areas.length ? 'United States' : '');
    const state = get('state').toUpperCase() || (areas.length ? 'Nationwide' : '');
    const validState = /^[A-Z]{2}$/.test(state) || (areas.length > 0 && state.toUpperCase() === 'NATIONWIDE');
    if (brandName.length < 3 || brandName.length > 120 || !city || city.length > 120 ||
        !validState || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]\.[a-z]{2,63}$/.test(domain)) {
      throw new Error(`${line} needs a brand name, root domain, city and two-letter state code.`);
    }
    if (domains.has(domain)) throw new Error(`${line} has duplicate domain ${domain}.`);
    domains.add(domain);
    return {
      brandName, domain, city, state,
      preset: get('preset'),
      sourceDomain: get('source_domain').toLowerCase(),
      ...(areas.length ? { areas } : {}),
      ...(get('cloudflare_account') ? { cloudflareAccount: get('cloudflare_account') } : {}),
    };
  });
}

export function allocateBatchPresets(rows: CsvSite[], diversity: BatchDiversity) {
  const balanced = TEMPLATE_FAMILIES.map(family =>
    VISUAL_PRESETS.filter(preset => preset.familyId === family.id));
  const roundRobin = balanced[0].flatMap((_, variation) =>
    balanced.map(family => family[variation]));
  const pool = diversity === 'rotation' ? VISUAL_PRESETS : roundRobin;
  // Assign in domain order so reordering a CSV does not change its visual plan.
  const ordered = diversity === 'auto'
    ? rows.slice().sort((a, b) => a.domain.localeCompare(b.domain))
    : rows;
  const assignments = new Map(ordered.map((row, index) => [row.domain, pool[index % pool.length]]));
  return rows.map(row => {
    const preset = diversity === 'manual' ? getVisualPreset(row.preset) : assignments.get(row.domain);
    if (!preset) throw new Error(`Choose a valid preset for ${row.domain}.`);
    return preset;
  });
}
