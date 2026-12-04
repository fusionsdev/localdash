import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  allocateBatchPresets, MAX_BATCH_CSV_LENGTH, MAX_BATCH_WORKERS, parseBatchCsv,
} from '../shared/batchPlan.ts';
import type {
  BatchAction, BatchCampaign, BatchCampaignSummary, BatchProviderMode, BatchSite, BatchStatus,
} from '../shared/batchPlan.ts';
import type { CreateWebsiteInput, DryRunBrief } from '../shared/types.ts';
import { ensureDbReady, inTransaction, pool } from './db.ts';
import { configuredBatchProviderMode, getBatchProvider } from './batchProvider.ts';
import { runProviderBatchTick } from './batchProviderQueue.ts';
import { createDemoBrief, mapWebsiteRow, mcpAdapter, validateWebsiteConfig } from './mcpAdapter.ts';

export const batchPlanSchema = z.object({
  id: z.string().uuid(),
  mode: z.enum(['demo', 'mock', 'live']).default('demo'),
  name: z.string().trim().min(1).max(120),
  csv: z.string().min(1).max(MAX_BATCH_CSV_LENGTH),
  blueprintId: z.string().uuid(),
  diversity: z.enum(['auto', 'rotation', 'manual']),
  strategy: z.enum(['fresh', 'clone', 'hybrid']),
  concurrency: z.number().int().min(1).max(MAX_BATCH_WORKERS),
  budgetCents: z.number().int().min(0).max(10_000_000),
});

export class BatchError extends Error {
  readonly status: number;

  constructor(message: string, status = 422) {
    super(message);
    this.status = status;
  }
}

interface CampaignRow {
  id: string;
  name: string;
  execution_mode: BatchCampaignSummary['mode'];
  provider_fingerprint: string | null;
  status: BatchStatus;
  strategy: BatchCampaignSummary['strategy'];
  diversity: BatchCampaignSummary['diversity'];
  concurrency: number;
  budget_cents: number;
  created_at: Date;
}

interface JobRow {
  id: string;
  input_json: CreateWebsiteInput;
  source_domain: string;
  brief_json: DryRunBrief;
  warning_json: string[];
  status: BatchSite['status'];
  progress: number;
  attempts: number;
  reserved_cents: number;
  error: string | null;
  qa_json: BatchSite['qa'];
  remote_site_id: string | null;
  preview_url: string | null;
  provider_cost_usd: string | null;
  release_status: NonNullable<BatchSite['release']>['status'];
  release_approved_at: string | null;
  released_url: string | null;
  release_error: string | null;
}

function summary(row: CampaignRow): BatchCampaignSummary {
  return {
    id: row.id, name: row.name, mode: row.execution_mode, status: row.status, strategy: row.strategy,
    diversity: row.diversity, concurrency: row.concurrency,
    budgetCents: row.budget_cents, createdAt: row.created_at.toISOString(),
  };
}

export async function listBatchCampaigns() {
  const result = await pool.query<CampaignRow>(
    'SELECT * FROM batch_campaigns ORDER BY created_at DESC, id DESC LIMIT 100');
  return result.rows.map(summary);
}

export async function getBatchCampaign(id: string): Promise<BatchCampaign> {
  // A single statement gives polling clients a consistent campaign and job snapshot.
  const { rows } = await pool.query<CampaignRow & { jobs: JobRow[] }>(`
    SELECT c.*, COALESCE(jsonb_agg(j ORDER BY j.position) FILTER (WHERE j.id IS NOT NULL), '[]') AS jobs
    FROM batch_campaigns c LEFT JOIN batch_campaign_jobs j ON c.id = j.campaign_id
    WHERE c.id = $1 GROUP BY c.id`, [id]);
  const campaign = rows[0];
  if (!campaign) throw new BatchError('Campaign not found.', 404);
  return {
    ...summary(campaign),
    sites: campaign.jobs.map(row => ({
      id: row.id, input: row.input_json, sourceDomain: row.source_domain, brief: row.brief_json,
      warnings: row.warning_json, status: row.status, progress: row.progress,
      attempts: row.attempts, reservedCents: row.reserved_cents, error: row.error, qa: row.qa_json,
      remoteId: row.remote_site_id, previewUrl: row.preview_url,
      providerCostUsd: row.provider_cost_usd === null ? null : Number(row.provider_cost_usd),
      release: campaign.execution_mode === 'demo' ? null : {
        status: row.release_status, approvedAt: row.release_approved_at,
        publishedUrl: row.released_url, error: row.release_error,
      },
    })),
  };
}

export async function planBatchCampaign(data: z.infer<typeof batchPlanSchema>) {
  const previous = await pool.query('SELECT id FROM batch_campaigns WHERE id = $1', [data.id]);
  if (previous.rowCount) return getBatchCampaign(data.id);

  const provider = data.mode === 'demo' ? null : await requireBatchProvider(data.mode);
  const rows = (() => {
    try {
      const sites = parseBatchCsv(data.csv);
      const presets = allocateBatchPresets(sites, data.diversity);
      return sites.map((site, index) => ({ site, preset: presets[index] }));
    } catch (error) {
      throw new BatchError(error instanceof Error ? error.message : 'Invalid CSV.');
    }
  })();

  const blueprintResult = await pool.query('SELECT * FROM blueprints WHERE id = $1', [data.blueprintId]);
  const blueprint = blueprintResult.rows[0];
  if (!blueprint) throw new BatchError('Choose an existing content blueprint.');
  const planned: Array<{ input: CreateWebsiteInput; sourceDomain: string; brief: DryRunBrief; warnings: string[] }> = [];
  const errors = [];
  for (const { site, preset } of rows) {
    const sourceDomain = data.strategy === 'fresh' ? '' : site.sourceDomain;
    if (data.strategy === 'clone' && !sourceDomain) {
      errors.push(`${site.domain}: source_domain is required in Clone mode.`);
      continue;
    }
    const sourceResult = sourceDomain ? await pool.query(
      'SELECT * FROM websites WHERE LOWER(domain) = $1', [sourceDomain]) : null;
    if (sourceResult && !sourceResult.rows.length) {
      errors.push(`${site.domain}: source website ${sourceDomain} was not found.`);
      continue;
    }
    const source = sourceResult ? mapWebsiteRow(sourceResult.rows[0]) : null;
    const input: CreateWebsiteInput = {
      brandName: site.brandName, domain: site.domain, siteType: 'city',
      locationCity: site.city, locationState: site.state,
      niche: source?.niche ?? blueprint.niche,
      keywords: source?.keywords ?? blueprint.default_keywords,
      services: source?.services ?? blueprint.default_services,
      blogTopics: source?.blogTopics ?? blueprint.default_blog_topics,
      disclosureText: source?.disclosureText ?? blueprint.disclosure_template,
      blueprintId: source ? source.blueprintId : data.blueprintId,
      serviceAreas: site.areas ?? [`${site.city}, ${site.state}`],
      cloudflareAccount: site.cloudflareAccount,
      templatePresetId: preset.id,
      testBuild: data.mode === 'demo',
      noindex: true,
    };
    const validation = await validateWebsiteConfig(input);
    if (!validation.valid) {
      errors.push(`${site.domain}: ${validation.issues.filter(issue => issue.severity === 'error').map(issue => issue.message).join(' ')}`);
      continue;
    }
    let brief: DryRunBrief;
    try {
      brief = provider ? await provider.dryRun(input) : createDemoBrief(input);
    } catch (error) {
      throw new BatchError(`${site.domain}: provider dry-run failed. ${error instanceof Error ? error.message : ''}`, 502);
    }
    planned.push({ input, sourceDomain, brief, warnings: [
      ...new Set([...validation.issues.map(issue => issue.message), ...brief.warnings]),
    ] });
  }
  if (errors.length) throw new BatchError(errors.join('\n'));

  await inTransaction(async db => {
    const created = await db.query(
      `INSERT INTO batch_campaigns (id, name, concurrency, budget_cents, strategy, diversity, execution_mode, provider_fingerprint)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
      [data.id, data.name, data.concurrency, data.budgetCents, data.strategy, data.diversity, data.mode, provider?.fingerprint ?? null]);
    if (!created.rowCount) return;
    for (const [position, site] of planned.entries()) {
      await db.query(
        `INSERT INTO batch_campaign_jobs
          (id, campaign_id, position, input_json, source_domain, brief_json, warning_json, estimate_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [crypto.randomUUID(), data.id, position, JSON.stringify(site.input), site.sourceDomain,
          JSON.stringify(site.brief), JSON.stringify(site.warnings), Math.round(site.brief.estimatedTotalCostUsd * 100)]);
    }
  });
  return getBatchCampaign(data.id);
}

async function requireBatchProvider(mode: BatchProviderMode) {
  if (configuredBatchProviderMode() !== mode) throw new BatchError('This batch provider mode is disabled.', 409);
  try {
    const provider = await getBatchProvider(mode);
    await provider.checkDraftSupport();
    return provider;
  } catch (error) {
    throw new BatchError(error instanceof Error ? error.message : 'The batch provider is unavailable.', 409);
  }
}

export async function approveBatchRelease(id: string, approvalId: string, siteIds: string[]) {
  const selection = [...new Set(siteIds)].sort();
  await inTransaction(async db => {
    const { rows: [campaign] } = await db.query<CampaignRow>('SELECT * FROM batch_campaigns WHERE id = $1 FOR UPDATE', [id]);
    if (!campaign) throw new BatchError('Campaign not found.', 404);
    const previous = await db.query<{ campaign_id: string; site_ids: string[] }>(
      'SELECT campaign_id, site_ids FROM batch_release_approvals WHERE id = $1', [approvalId]);
    if (previous.rowCount) {
      if (previous.rows[0].campaign_id !== id || previous.rows[0].site_ids.join() !== selection.join()) {
        throw new BatchError('That approval was already used for a different selection.', 409);
      }
      return;
    }
    if (campaign.execution_mode === 'demo' || campaign.status !== 'completed' ||
      configuredBatchProviderMode() !== campaign.execution_mode) {
      throw new BatchError('Finish the provider draft campaign before approving publication.', 409);
    }
    const provider = await getBatchProvider(campaign.execution_mode, db).catch(() => null);
    if (provider?.fingerprint !== campaign.provider_fingerprint) {
      throw new BatchError('The provider configuration changed since the draft was planned.', 409);
    }
    const eligible = await db.query(`
      UPDATE batch_campaign_jobs SET release_status = 'queued', release_approval_id = $3,
        release_approved_at = NOW(), release_error = NULL, next_poll_at = NOW(), provider_deadline = NULL
      WHERE campaign_id = $1 AND id = ANY($2::uuid[]) AND status = 'completed'
        AND remote_site_id IS NOT NULL AND release_status IN ('unapproved', 'blocked')`,
      [id, selection, approvalId]);
    if (eligible.rowCount !== selection.length) {
      throw new BatchError('Choose drafts that are ready for approval and have not already been released.', 409);
    }
    await db.query('INSERT INTO batch_release_approvals (id, campaign_id, site_ids) VALUES ($1,$2,$3)',
      [approvalId, id, selection]);
  });
  return getBatchCampaign(id);
}

export async function changeBatchCampaign(id: string, action: BatchAction) {
  await inTransaction(async db => {
    const { rows } = await db.query<CampaignRow>('SELECT * FROM batch_campaigns WHERE id = $1 FOR UPDATE', [id]);
    const campaign = rows[0];
    if (!campaign) throw new BatchError('Campaign not found.', 404);
    const status = campaign.status;
    let next: BatchStatus;

    switch (action) {
      case 'approve': {
        if (status === 'running') return;
        if (status !== 'planned') throw new BatchError('This campaign is no longer awaiting approval.', 409);
        if (campaign.execution_mode !== 'demo') {
          const provider = await getBatchProvider(campaign.execution_mode, db).catch(() => null);
          if (provider?.fingerprint !== campaign.provider_fingerprint) {
            throw new BatchError('The provider configuration changed since the draft was planned.', 409);
          }
        }
        const total = await db.query<{ cents: number }>(
          'SELECT SUM(estimate_cents)::int AS cents FROM batch_campaign_jobs WHERE campaign_id = $1', [id]);
        if (total.rows[0].cents > campaign.budget_cents) {
          throw new BatchError('The estimated campaign cost exceeds your budget cap.', 409);
        }
        const jobs = await db.query<JobRow>(`SELECT * FROM batch_campaign_jobs WHERE campaign_id = $1 ORDER BY input_json->>'domain'`, [id]);
        // Reserve domains at approval, leaving an unapproved plan side-effect free.
        for (const job of jobs.rows) {
          const conflict = await db.query('SELECT 1 FROM websites WHERE LOWER(domain) = $1', [job.input_json.domain]);
          if (conflict.rowCount) throw new BatchError(`Domain ${job.input_json.domain} is already in use.`, 409);
          const input = await withExistingBlueprint(db, job.input_json);
          await mcpAdapter.create_website({ websiteId: job.id, input, dryRun: true, demo: { db, brief: job.brief_json } });
        }
        await db.query("UPDATE batch_campaign_jobs SET status = 'queued' WHERE campaign_id = $1", [id]);
        next = 'running';
        break;
      }
      case 'pause':
        if (status === 'paused') return;
        if (status !== 'running') throw new BatchError('Only running campaigns can be paused.', 409);
        next = 'paused';
        break;
      case 'resume':
        if (status === 'running') return;
        if (status !== 'paused') throw new BatchError('Only paused campaigns can be resumed.', 409);
        next = 'running';
        break;
      case 'retry': {
        if (campaign.execution_mode !== 'demo') {
          throw new BatchError('Check uncertain draft requests in the provider before planning replacements.', 409);
        }
        if (status !== 'completed' && status !== 'running' && status !== 'paused') {
          throw new BatchError('Only approved campaigns can retry failed sites.', 409);
        }
        const { rows: [counts] } = await db.query<{ retry_cents: number; committed_cents: number }>(`
          SELECT COALESCE(SUM(estimate_cents) FILTER (WHERE status = 'failed'), 0)::int AS retry_cents,
                 SUM(reserved_cents + CASE WHEN status = 'queued' THEN estimate_cents ELSE 0 END)::int AS committed_cents
          FROM batch_campaign_jobs WHERE campaign_id = $1`, [id]);
        if (!counts.retry_cents) return;
        if (counts.retry_cents + counts.committed_cents > campaign.budget_cents) {
          throw new BatchError('Retrying failed sites would exceed the campaign budget cap.', 409);
        }
        await db.query(`
          UPDATE batch_campaign_jobs SET status = 'queued', error = NULL, progress = 0
          WHERE campaign_id = $1 AND status = 'failed'`, [id]);
        next = status === 'paused' ? 'paused' : 'running';
        break;
      }
      case 'stop': {
        if (status === 'stopped') return;
        if (status === 'completed') throw new BatchError('This campaign has already finished.', 409);
        if (campaign.execution_mode === 'demo') {
          const running = await db.query<JobRow>(
            "SELECT * FROM batch_campaign_jobs WHERE campaign_id = $1 AND status = 'running'", [id]);
          for (const job of running.rows) await mcpAdapter.stop_website_build(job.id, false, db);
        }
        if (status !== 'planned') {
          await db.query(`UPDATE websites w SET status = 'draft', workflow_stage = 'configuration', updated_at = NOW()
            FROM batch_campaign_jobs j WHERE j.id = w.id AND j.campaign_id = $1
              AND (j.status = 'queued' OR ($2 AND j.status = 'running'))`, [id, campaign.execution_mode === 'demo']);
        }
        await db.query(`UPDATE batch_campaign_jobs SET status = 'stopped'
          WHERE campaign_id = $1 AND (status IN ('planned', 'queued') OR ($2 AND status = 'running'))`, [id, campaign.execution_mode === 'demo']);
        next = 'stopped';
        break;
      }
    }
    await db.query('UPDATE batch_campaigns SET status = $1, updated_at = NOW() WHERE id = $2', [next, id]);
  }).catch(error => {
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
      throw new BatchError('A domain was reserved by another website or campaign. Review the import.', 409);
    }
    throw error;
  });
  return getBatchCampaign(id);
}

async function withExistingBlueprint(db: PoolClient, input: CreateWebsiteInput): Promise<CreateWebsiteInput> {
  if (!input.blueprintId) return input;
  const blueprint = await db.query('SELECT id FROM blueprints WHERE id = $1 FOR KEY SHARE', [input.blueprintId]);
  return blueprint.rowCount ? input : { ...input, blueprintId: null };
}

// The queue tick, demo adapter work and resulting transitions commit together.
export async function runBatchWorkerTick() {
  await ensureDbReady();
  await inTransaction(async db => {
    await db.query('SELECT pg_advisory_xact_lock(1280262980, 1)');

    const { rows } = await db.query<CampaignRow>(`
      SELECT c.* FROM batch_campaigns c
      WHERE c.execution_mode = 'demo' AND c.status IN ('running', 'paused') AND (
        EXISTS (SELECT 1 FROM batch_campaign_jobs j WHERE j.campaign_id = c.id
                AND j.status = 'running' AND j.next_poll_at <= NOW())
        OR (c.status = 'running' AND
          (SELECT COUNT(*) FROM batch_campaign_jobs j WHERE j.campaign_id = c.id AND j.status = 'running') < c.concurrency
          AND (SELECT COUNT(*) FROM batch_campaign_jobs j WHERE j.status = 'running' OR j.release_status IN ('dispatching', 'monitoring')) < $1
          AND EXISTS (SELECT 1 FROM batch_campaign_jobs j WHERE j.campaign_id = c.id AND j.status = 'queued'))
      )
      ORDER BY c.updated_at, c.id LIMIT 1 FOR UPDATE OF c SKIP LOCKED`, [MAX_BATCH_WORKERS]);
    const campaign = rows[0];
    if (!campaign) return;
    const progress = await db.query<JobRow>(`
      SELECT * FROM batch_campaign_jobs WHERE campaign_id = $1 AND status = 'running' AND next_poll_at <= NOW()
      ORDER BY next_poll_at, position`, [campaign.id]);
    for (const job of progress.rows) {
      await performJobStep(db, job, async () => {
        const result = await mcpAdapter.get_website_status(job.id, db);
        if (!result.latestJob) throw new Error('The build record is missing.');
        const ready = result.latestJob.status === 'completed';
        if (result.latestJob.status === 'failed') throw new Error(result.latestJob.errorMessage || 'The build failed.');
        await db.query(`
          UPDATE batch_campaign_jobs SET status = $2, progress = $3, qa_json = $4,
            next_poll_at = NOW() + INTERVAL '1 second' WHERE id = $1`,
          [job.id, ready ? 'completed' : 'running', result.latestJob.progressPct,
            ready ? JSON.stringify(result.website.qaSummary) : null]);
      });
    }
    if (campaign.status === 'running') {
      const { rows: [capacity] } = await db.query<{ local: number; total: number }>(`
        SELECT COUNT(*) FILTER (WHERE campaign_id = $1)::int AS local, COUNT(*)::int AS total
        FROM batch_campaign_jobs WHERE status = 'running' OR release_status IN ('dispatching', 'monitoring')`, [campaign.id]);
      const slots = Math.min(campaign.concurrency - capacity.local, MAX_BATCH_WORKERS - capacity.total);
      const pending = await db.query<JobRow>(`
        SELECT * FROM batch_campaign_jobs WHERE campaign_id = $1 AND status = 'queued'
        ORDER BY position LIMIT $2`, [campaign.id, Math.max(0, slots)]);
      for (const job of pending.rows) {
        await performJobStep(db, job, async () => {
          const started = await db.query(`
            UPDATE batch_campaign_jobs j SET status = 'running', attempts = attempts + 1,
              reserved_cents = j.reserved_cents + j.estimate_cents, progress = 25,
              next_poll_at = NOW() + INTERVAL '1 second'
            WHERE id = $1 AND j.estimate_cents + (
              SELECT SUM(other.reserved_cents) FROM batch_campaign_jobs other WHERE other.campaign_id = $2
            ) <= $3`, [job.id, campaign.id, campaign.budget_cents]);
          if (!started.rowCount) throw new Error('The campaign budget cap has been reached.');
          const input = await withExistingBlueprint(db, job.input_json);
          await mcpAdapter.create_website({ websiteId: job.id, input, dryRun: false, demo: { db, brief: job.brief_json } });
        });
      }
    }

    await db.query(`
      UPDATE batch_campaigns c SET updated_at = NOW(), status = CASE WHEN EXISTS (
        SELECT 1 FROM batch_campaign_jobs j WHERE j.campaign_id = c.id AND j.status IN ('queued', 'running')
      ) THEN c.status ELSE 'completed' END WHERE c.id = $1`, [campaign.id]);
  });
}

async function performJobStep(db: PoolClient, job: JobRow, step: () => Promise<void>) {
  await db.query('SAVEPOINT batch_site_step');
  try {
    await step();
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT batch_site_step');
    if (job.status === 'running') await mcpAdapter.stop_website_build(job.id, false, db);
    const message = error instanceof Error ? error.message : 'The build step failed.';
    await db.query("UPDATE batch_campaign_jobs SET status = 'failed', error = $2 WHERE id = $1", [job.id, message]);
  }
  await db.query('RELEASE SAVEPOINT batch_site_step');
}

export function startBatchWorker() {
  async function tick() {
    try {
      const results = await Promise.allSettled([runBatchWorkerTick(), runProviderBatchTick()]);
      for (const result of results) {
        if (result.status === 'rejected') console.error('[Batch worker] Queue tick failed.', result.reason);
      }
    } finally {
      setTimeout(tick, 750).unref();
    }
  }
  void tick();
}
