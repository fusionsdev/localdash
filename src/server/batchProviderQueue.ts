import { inTransaction, pool } from './db.ts';
import { configuredBatchProviderMode, getBatchProvider, httpsUrl, protectedDraft } from './batchProvider.ts';
import { readRemoteBuild } from './mcpState.ts';
import { MAX_BATCH_WORKERS } from '../shared/batchPlan.ts';
import type { BatchProviderMode } from '../shared/batchPlan.ts';
import type { CreateWebsiteInput } from '../shared/types.ts';

type Operation = 'create' | 'check_draft' | 'release' | 'check_release';

interface ProviderJob {
  id: string;
  campaign_id: string;
  execution_mode: BatchProviderMode;
  provider_fingerprint: string;
  provider_deadline: Date;
  input_json: CreateWebsiteInput;
  remote_site_id: string | null;
  operation: Operation;
}

function message(error: unknown) {
  return error instanceof Error ? error.message.slice(0, 500) : 'Unknown provider response.';
}

export async function runProviderBatchTick() {
  const mode = configuredBatchProviderMode();
  if (!mode) return;
  const tasks = await inTransaction(async db => {
    // Share the admission lock and worker cap with the demo queue.
    await db.query('SELECT pg_advisory_xact_lock(1280262980, 1)');
    await db.query(`
      UPDATE batch_campaign_jobs j SET status = 'failed', error =
        'Draft outcome needs review in the provider. The request will not be repeated.'
      FROM batch_campaigns c WHERE j.campaign_id = c.id AND c.execution_mode = $1
        AND j.status = 'running' AND j.provider_deadline < NOW()
        AND (j.remote_site_id IS NULL OR j.next_poll_at <= NOW())`, [mode]);
    // A restart during dispatch can lose the response. Poll the known draft ID
    // to reconcile the outcome, without another publish call.
    await db.query(`
      UPDATE batch_campaign_jobs j SET release_status = 'monitoring',
        next_poll_at = NOW(), provider_deadline = NOW() + INTERVAL '5 minutes'
      FROM batch_campaigns c WHERE j.campaign_id = c.id AND c.execution_mode = $1
        AND j.release_status = 'dispatching' AND j.provider_deadline < NOW()`, [mode]);
    await db.query(`
      UPDATE batch_campaigns c SET status = 'completed', updated_at = NOW()
      WHERE c.execution_mode = $1 AND c.status IN ('running', 'paused') AND NOT EXISTS (
        SELECT 1 FROM batch_campaign_jobs j WHERE j.campaign_id = c.id AND j.status IN ('queued', 'running')
      )`, [mode]);

    const work: ProviderJob[] = [];
    for (let slot = 0; slot < MAX_BATCH_WORKERS; slot++) {
      const { rows: [job] } = await db.query<ProviderJob>(`
        SELECT j.*, c.execution_mode, c.provider_fingerprint, CASE
          WHEN j.release_status = 'monitoring' THEN 'check_release'
          WHEN j.status = 'running' THEN 'check_draft'
          WHEN j.release_status = 'queued' THEN 'release'
          ELSE 'create' END AS operation
        FROM batch_campaign_jobs j JOIN batch_campaigns c ON c.id = j.campaign_id
        WHERE c.execution_mode = $1 AND (
          ((j.release_status = 'monitoring' OR (j.status = 'running' AND j.remote_site_id IS NOT NULL))
            AND j.next_poll_at <= NOW())
          OR (
            ((c.status = 'running' AND j.status = 'queued') OR (c.status = 'completed' AND j.release_status = 'queued'))
            AND (SELECT COUNT(*) FROM batch_campaign_jobs active WHERE
              active.status = 'running' OR active.release_status IN ('dispatching', 'monitoring')) < $2
            AND (SELECT COUNT(*) FROM batch_campaign_jobs active WHERE active.campaign_id = c.id AND
              (active.status = 'running' OR active.release_status IN ('dispatching', 'monitoring'))) < c.concurrency
          )
        )
        ORDER BY COALESCE(j.next_poll_at, c.updated_at), j.position
        LIMIT 1 FOR UPDATE OF j, c SKIP LOCKED`, [mode, MAX_BATCH_WORKERS]);
      if (!job) break;
      if (job.operation === 'create' || job.operation === 'release') {
        const next = job.operation === 'create' ? 'draft' : 'release';
        await db.query(`
          UPDATE batch_campaign_jobs SET next_poll_at = NOW() + INTERVAL '2 minutes',
            provider_deadline = NOW() + INTERVAL '2 minutes',
            status = CASE WHEN $2 = 'draft' THEN 'running' ELSE status END,
            progress = CASE WHEN $2 = 'draft' THEN 25 ELSE progress END,
            attempts = attempts + CASE WHEN $2 = 'draft' THEN 1 ELSE 0 END,
            release_status = CASE WHEN $2 = 'release' THEN 'dispatching' ELSE release_status END
          WHERE id = $1`, [job.id, next]);
      } else {
        await db.query("UPDATE batch_campaign_jobs SET next_poll_at = NOW() + INTERVAL '90 seconds' WHERE id = $1", [job.id]);
      }
      work.push(job);
    }
    return work;
  });
  await Promise.allSettled(tasks.map(runTask)).then(results => {
    for (const result of results) {
      if (result.status === 'rejected') console.error('[Batch provider] Could not store queue result.', result.reason);
    }
  });
}

async function runTask(job: ProviderJob) {
  let provider;
  try {
    provider = await getBatchProvider(job.execution_mode);
    if (provider.fingerprint !== job.provider_fingerprint) {
      throw new Error('The provider connection changed since planning. Restore the original connection and review the draft.');
    }
  } catch (error) {
    if (job.operation === 'create' || job.operation === 'check_draft') {
      await finishDraft(job.id, { error: message(error) });
    } else {
      await markRelease(job.id, job.operation === 'release' ? 'blocked' : 'review', message(error));
    }
    return;
  }

  if (job.operation === 'create') {
    let remoteId: string;
    try {
      remoteId = await provider.createDraft(job.input_json);
    } catch (error) {
      await finishDraft(job.id, { error: `Draft needs review. The request will not be repeated. ${message(error)}` });
      return;
    }
    await inTransaction(async db => {
      const existing = await db.query('SELECT 1 FROM websites WHERE external_mcp_id = $1 AND id <> $2', [remoteId, job.id]);
      if (existing.rowCount) {
        await db.query(`UPDATE batch_campaign_jobs SET status = 'failed',
          error = 'The provider returned a site ID already in the portfolio. Review the provider.' WHERE id = $1`, [job.id]);
        return;
      }
      const assigned = await db.query(`
        UPDATE batch_campaign_jobs SET remote_site_id = $2, progress = 60, next_poll_at = NOW(),
          provider_deadline = NOW() + INTERVAL '5 minutes'
        WHERE id = $1 AND status = 'running' AND remote_site_id IS NULL`, [job.id, remoteId]);
      if (!assigned.rowCount) return;
      await db.query(`
        UPDATE websites SET external_mcp_id = $2, is_demo = $3, status = 'draft', updated_at = NOW()
        WHERE id = $1`, [job.id, remoteId, job.execution_mode === 'mock']);
    });
    return;
  }

  const remoteId = job.remote_site_id;
  if (!remoteId) throw new Error('A draft ID is required to check or publish it.');
  if (job.operation === 'release') {
    try {
      const state = await provider.status(remoteId);
      if (!protectedDraft(state)) throw new Error('The provider did not confirm an unpublished, noindex draft.');
      if (!await provider.hasStagedContent(remoteId)) {
        throw new Error('Add and review staged homepage content in the provider, then approve publication again.');
      }
    } catch (error) {
      await markRelease(job.id, 'blocked', message(error));
      return;
    }
    try {
      await provider.setReleaseDetails(remoteId, job.input_json.domain);
      await provider.publish(remoteId);
      await markRelease(job.id, 'monitoring', null);
    } catch (error) {
      await markRelease(job.id, 'monitoring', `Checking the provider after an uncertain release response. ${message(error)}`);
    }
    return;
  }

  let details: Record<string, unknown>;
  try {
    details = await provider.status(remoteId);
  } catch (error) {
    if (job.provider_deadline.getTime() <= Date.now()) {
      if (job.operation === 'check_draft') await finishDraft(job.id, { error: message(error) });
      else await markRelease(job.id, 'review', `Could not verify publication. ${message(error)}`);
    } else {
      await rescheduleCheck(job);
    }
    return;
  }
  const snapshot = readRemoteBuild(details);
  if (job.operation === 'check_draft') {
    if (protectedDraft(details) && (snapshot.costUsd === null || snapshot.costUsd === 0)) {
      await finishDraft(job.id, { previewUrl: httpsUrl(details.preview_url), cost: snapshot.costUsd });
    } else {
      // A provider that starts a build, deploys, or bills unexpectedly must not
      // be eligible for approval, even if a preview link is returned.
      await finishDraft(job.id, { error: 'Provider did not confirm a protected draft. Review its status before taking further action.' });
    }
    return;
  }

  const url = httpsUrl(details.live_url ?? details.published_url);
  const expectedDomain = url && [job.input_json.domain, `www.${job.input_json.domain}`].includes(new URL(url).hostname);
  if (snapshot.state === 'completed' && url && expectedDomain &&
      ['deployed', 'published', 'live'].includes(String(details.status).toLowerCase())) {
    await inTransaction(async db => {
      const result = await db.query(`
        UPDATE batch_campaign_jobs SET release_status = 'published', released_url = $2, release_error = NULL,
          provider_cost_usd = COALESCE($3, provider_cost_usd)
        WHERE id = $1 AND release_status = 'monitoring'`, [job.id, url, snapshot.costUsd]);
      if (result.rowCount) await db.query(`
        UPDATE websites SET status = 'published', workflow_stage = 'published', published_url = $2, updated_at = NOW()
        WHERE id = $1`, [job.id, url]);
    });
  } else if (snapshot.state === 'failed' || job.provider_deadline.getTime() <= Date.now()) {
    await markRelease(job.id, 'review', 'Publication on the approved domain could not be confirmed. Check the provider before taking further action.');
  } else {
    await rescheduleCheck(job);
  }
}

async function rescheduleCheck(job: ProviderJob) {
  const interval = job.execution_mode === 'mock' ? '1 second' : '10 seconds';
  await pool.query(`UPDATE batch_campaign_jobs SET next_poll_at = NOW() + $2::interval
    WHERE id = $1 AND (status = 'running' OR release_status = 'monitoring')`, [job.id, interval]);
}

async function finishDraft(id: string, result: { error: string } | { previewUrl: string | null; cost: number | null }) {
  const error = 'error' in result ? result.error : null;
  await pool.query(`
    UPDATE batch_campaign_jobs SET status = $2, progress = CASE WHEN $2 = 'completed' THEN 100 ELSE progress END,
      error = $3, preview_url = $4, provider_cost_usd = $5
    WHERE id = $1 AND status = 'running'`,
    [id, error ? 'failed' : 'completed', error, 'previewUrl' in result ? result.previewUrl : null,
      'cost' in result ? result.cost : null]);
}

async function markRelease(id: string, status: 'blocked' | 'monitoring' | 'review', error: string | null) {
  await pool.query(`
    UPDATE batch_campaign_jobs SET release_status = $2, release_error = $3, next_poll_at = NOW(),
      provider_deadline = CASE WHEN $2 = 'monitoring' THEN NOW() + INTERVAL '15 minutes' ELSE provider_deadline END
    WHERE id = $1 AND release_status IN ('dispatching', 'monitoring')`, [id, status, error]);
}
