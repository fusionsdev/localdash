import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { BatchProviderMode } from '../shared/batchPlan.ts';
import type { CreateWebsiteInput, DryRunBrief } from '../shared/types.ts';
import { resolveVisualPreset } from '../shared/templateCatalog.ts';
import { readRemoteBrief } from './mcpState.ts';
import {
  createDemoBrief, getInternalSettings, parseMcpToolJson, withLiveMcpClient,
} from './mcpAdapter.ts';
import type { InternalSettings } from './mcpAdapter.ts';

const draftTools = ['get_setup_status', 'create_website', 'get_website_status',
  'list_website_pages', 'update_website_details', 'publish_website'];

export function configuredBatchProviderMode(): BatchProviderMode | null {
  const mode = process.env.LOCALSITES_BATCH_MODE;
  if (mode === 'mock' && process.env.LOCALSITES_BATCH_MOCK_STATE) return 'mock';
  return mode === 'live' ? 'live' : null;
}

export async function getBatchProvider(mode: BatchProviderMode, db?: PoolClient) {
  if (configuredBatchProviderMode() !== mode) throw new Error('This batch provider mode is disabled.');
  const appSettings = await getInternalSettings(db);
  let settings: InternalSettings = appSettings;
  if (mode === 'mock') {
    settings = {
      ...appSettings, transportMode: 'stdio', mcpEndpointUrl: '', mcpApiKey: '', mcpAuthType: 'none',
      stdioCommand: process.execPath, stdioArgs: 'tests/fixtures/batchLocalSitesMock.mjs',
      stdioEnvJson: JSON.stringify({ LOCALSITES_BATCH_MOCK_STATE: process.env.LOCALSITES_BATCH_MOCK_STATE }),
    };
  }
  if (settings.transportMode === 'demo') throw new Error('Set up an MCP connection before planning a live draft.');
  const fingerprint = createHash('sha256').update(JSON.stringify([
    mode, settings.transportMode, settings.mcpEndpointUrl, settings.mcpAuthType, settings.mcpApiKey,
    settings.stdioCommand, settings.stdioArgs, settings.stdioEnvJson,
  ])).digest('hex');

  async function call(name: string, args: Record<string, unknown>) {
    const signal = AbortSignal.timeout(20_000);
    return withLiveMcpClient(settings, async client => {
      const result = parseMcpToolJson(await client.callTool({ name, arguments: args }, undefined, { signal }));
      if (result.success === false || result.ok === false || result.error) {
        throw new Error(typeof result.error === 'string' ? result.error : 'The provider rejected the request.');
      }
      return result;
    }, signal);
  }

  async function checkDraftSupport() {
    const signal = AbortSignal.timeout(20_000);
    await withLiveMcpClient(settings, async client => {
      const listed = await client.listTools(undefined, { signal });
      const create = listed.tools.find(tool => tool.name === 'create_website');
      if (!create?.inputSchema.properties?.start_build ||
        !draftTools.every(name => listed.tools.some(tool => tool.name === name))) {
        throw new Error('The provider must support draft-only create and the separate publish workflow.');
      }
      const setup = parseMcpToolJson(await client.callTool(
        { name: 'get_setup_status', arguments: {} }, undefined, { signal }));
      if ((setup.can_create_website ?? setup.ready) !== true) {
        throw new Error('The provider account is not ready to create drafts.');
      }
    }, signal);
  }

  function draftArguments(input: CreateWebsiteInput, dryRun: boolean) {
    const preset = resolveVisualPreset(input.templatePresetId, input.domain);
    return {
      dry_run: dryRun,
      cloudflare_account: input.cloudflareAccount,
      start_build: false,
      noindex: true,
      generate_images: false,
      generate_reviews: false,
      owner_operated: false,
      site_type: input.siteType ?? 'city',
      company_name: input.brandName, country: 'US',
      city: input.locationCity, state: input.locationState, niche: input.niche,
      primary_keyword: input.keywords[0], secondary_keyword: input.keywords[1],
      service_names: input.services, area_names: input.serviceAreas, blog_titles: input.blogTopics,
      theme: preset.theme, design: preset.design,
    };
  }

  return {
    mode: settings.transportMode,
    fingerprint,
    checkDraftSupport,
    async dryRun(input: CreateWebsiteInput): Promise<DryRunBrief> {
      const response = await call('create_website', draftArguments(input, true));
      if (response.dry_run !== true && (typeof response.brief !== 'object' || response.brief === null)) {
        throw new Error('The provider did not return a draft dry-run brief.');
      }
      if (response.site_id || response.website_id || response.live_url) {
        throw new Error('The provider returned a site during dry-run. Review the provider before proceeding.');
      }
      const brief = readRemoteBrief(response);
      const planned = createDemoBrief(input);
      return {
        ...planned, mode: settings.transportMode, isDemo: false,
        estimatedPages: brief.pages ?? planned.estimatedPages,
        estimatedImages: 0, estimatedContentTokens: 0, estimatedDurationMinutes: 0,
        estimatedContentCostUsd: 0, estimatedImageCostUsd: 0, estimatedTotalCostUsd: 0,
        warnings: brief.warnings,
        complianceNotes: [
          'Draft is created with no custom domain, no indexing and generation disabled.',
          'Review the staged content before approving publication.',
        ],
        rawMcpSummary: response._rawText ? String(response._rawText).slice(0, 8000) : undefined,
      };
    },
    async createDraft(input: CreateWebsiteInput) {
      const response = await call('create_website', draftArguments(input, false));
      return z.string().trim().min(1).max(200).parse(response.site_id ?? response.website_id);
    },
    status: (siteId: string) => call('get_website_status', { site_id: siteId }),
    async hasStagedContent(siteId: string) {
      const response = await call('list_website_pages', { site_id: siteId, kind: 'home' });
      return Array.isArray(response.pages) && response.pages.some(page =>
        page && typeof page === 'object' && page.kind === 'home' && typeof page.title === 'string' && page.title.trim());
    },
    setReleaseDetails: (siteId: string, domain: string) => call('update_website_details', {
      site_id: siteId, canonical_domain: domain, noindex: false, go_live_at: null,
    }),
    publish: (siteId: string) => call('publish_website', { site_id: siteId }),
  };
}

export function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function protectedDraft(details: Record<string, unknown>): boolean {
  const indexing = z.object({
    noindex: z.boolean().optional(), go_live_at: z.string().nullable().optional(),
    went_live_at: z.string().nullable().optional(),
  }).safeParse(details.indexing ?? details);
  const status = String(details.status ?? '').toLowerCase();
  return indexing.success && indexing.data.noindex === true &&
    ['draft', 'preview', 'staged', 'ready_to_publish'].includes(status) &&
    !indexing.data.go_live_at && !indexing.data.went_live_at && !details.live_url && !details.published_url;
}
