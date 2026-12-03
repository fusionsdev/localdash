import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Pool } from 'pg';
import type { BatchCampaign } from '../src/shared/batchPlan.ts';

const connection = process.env.DATABASE_URL_POOLED || process.env.DATABASE_URL;

test('campaign approval, durable worker, pause, retry, stop and cost cap', {
  skip: !connection && 'Integration test requires PostgreSQL DATABASE_URL',
  timeout: 90_000,
}, async () => {
  if (!connection) return;
  const mockState = await mkdtemp(join(tmpdir(), 'localdash-batch-mcp-'));
  const admin = new Pool({ connectionString: connection });
  const schema = `batch_test_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const database = new URL(connection);
  database.searchParams.set('options', `-c search_path=${schema}`);
  const db = new Pool({ connectionString: database.href });
  const port = 35000 + Math.floor(Math.random() * 10000);
  const base = `http://127.0.0.1:${port}`;
  const passcode = 'integration-batch-passcode-local-only';
  let child: ChildProcess | undefined;
  let output = '';
  let token = '';

  async function request<T>(path: string, body?: unknown, expected = 200): Promise<T> {
    const response = await fetch(base + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }

  async function until<T>(sample: () => Promise<T>, condition: (value: T) => boolean): Promise<T> {
    let latest: T | undefined;
    for (let i = 0; i < 120; i++) {
      latest = await sample();
      if (condition(latest)) return latest;
      await delay(100);
    }
    throw new Error(`Condition did not become true: ${JSON.stringify(latest)}\n${output}`);
  }

  async function start() {
    child = spawn('bun', ['server.ts'], {
      env: { ...process.env, DATABASE_URL: database.href, DATABASE_URL_POOLED: '', PORT: String(port),
        HOST: '127.0.0.1', NODE_ENV: 'development', DISABLE_HMR: 'true', OWNER_PASSCODE: passcode, LOCALSITES_MCP_TRANSPORT: 'demo',
        LOCALSITES_BATCH_MODE: 'mock', LOCALSITES_BATCH_MOCK_STATE: mockState },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', chunk => { output += String(chunk); });
    child.stderr?.on('data', chunk => { output += String(chunk); });
    await until(async () => {
      if (child?.exitCode !== null) throw new Error(output);
      try { return (await request<{ database: string }>('/health')).database; } catch { return ''; }
    }, value => value === 'connected');
  }

  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }

  function input(prefix: string, count: number, budgetCents = 10000) {
    const csv = ['brand_name,domain,city,state', ...Array.from({ length: count }, (_, index) =>
      `Example ${index + 1},${prefix}-${index}.example,Mesa,AZ`)].join('\n');
    return {
      id: randomUUID(), name: prefix, csv, concurrency: 1, budgetCents, strategy: 'fresh', diversity: 'auto',
      blueprintId: '11111111-1111-4111-8111-111111111101',
    };
  }

  const root = '/batch-campaigns';
  const get = (id: string) => request<BatchCampaign>(`${root}/${id}`);
  const act = (id: string, action: string, expected = 200) => request<BatchCampaign>(
    `${root}/${id}/actions`, { action }, expected);

  try {
    await start();
    await request(root, undefined, 401);
    token = (await request<{ sessionToken: string }>('/auth/login', { passcode })).sessionToken;

    const live = { ...input('live-release', 2, 0), mode: 'mock' };
    const approvalId = randomUUID();
    const releases = (siteIds: string[], expected = 200) =>
      request<BatchCampaign>(`${root}/${live.id}/publish`, { siteIds, approvalId, confirm: true }, expected);
    const calls = async () => (await readFile(join(mockState, 'calls.jsonl'), 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line) as { name: string; args: Record<string, unknown> });
    const livePlan = await request<BatchCampaign>(root + '/plan', live);
    assert.equal(livePlan.mode, 'mock');
    assert.equal((await calls()).filter(call => call.name === 'create_website' && call.args.dry_run === true).length, 2);
    assert.equal((await calls()).some(call => call.args.dry_run === false), false);
    const first = livePlan.sites[0].id;
    const second = livePlan.sites[1].id;
    await releases([first], 409);
    await act(live.id, 'approve');
    const drafted = await until(() => get(live.id), state => state.status === 'completed');
    assert.ok(drafted.sites.every(site => site.status === 'completed' && site.release?.status === 'unapproved'));
    assert.equal((await calls()).some(call => call.name === 'publish_website'), false);
    await request('/mcp/publish-website', { websiteId: first }, 409);
    await request(`${root}/${live.id}/publish`, { siteIds: [first], approvalId, confirm: false }, 400);
    await stop();
    await start();
    await Promise.all([releases([first]), releases([first])]);
    await until(() => get(live.id), state => state.sites[0].release?.status === 'monitoring');
    await stop();
    await start();
    const published = await until(() => get(live.id), state => state.sites[0].release?.status === 'published');
    assert.equal(published.sites[0].release?.publishedUrl, 'https://live-release-0.example/');
    assert.equal(published.sites[1].id, second);
    assert.equal(published.sites[1].release?.status, 'unapproved');
    assert.equal((await calls()).filter(call => call.name === 'publish_website').length, 1);
    const draftCalls = (await calls()).filter(call => call.name === 'create_website' && call.args.dry_run === false);
    assert.equal(draftCalls.length, 2);
    assert.ok(draftCalls.every(call => call.args.start_build === false && call.args.noindex === true && !call.args.domain));
    await request(root + '/plan', { ...input('forbidden-live', 1), mode: 'live' }, 409);

    const blocked = { ...input('empty-draft', 1, 0), mode: 'mock',
      csv: 'brand_name,domain,city,state\nEmpty brand,empty-brand.example,Mesa,AZ' };
    const blockedPlan = await request<BatchCampaign>(root + '/plan', blocked);
    await act(blocked.id, 'approve');
    await until(() => get(blocked.id), state => state.status === 'completed');
    await request(`${root}/${blocked.id}/publish`, {
      siteIds: [blockedPlan.sites[0].id], approvalId: randomUUID(), confirm: true,
    });
    const unpublished = await until(() => get(blocked.id), state => state.sites[0].release?.status === 'blocked');
    assert.match(unpublished.sites[0].release?.error ?? '', /staged homepage/);
    assert.equal((await calls()).filter(call => call.name === 'publish_website').length, 1);
    assert.equal((await calls()).filter(call => call.name === 'update_website_details').length, 1);

    const lost = { ...input('lost-draft', 1, 0), mode: 'mock',
      csv: 'brand_name,domain,city,state\nLost draft brand,lost-draft-brand.example,Mesa,AZ' };
    await request(root + '/plan', lost);
    await act(lost.id, 'approve');
    const uncertain = await until(() => get(lost.id), state => state.status === 'completed');
    assert.equal(uncertain.sites[0].status, 'failed');
    assert.match(uncertain.sites[0].error ?? '', /will not be repeated/);
    await act(lost.id, 'retry', 409);
    assert.equal((await calls()).filter(call =>
      call.name === 'create_website' && call.args.company_name === 'Lost draft brand' && call.args.dry_run === false).length, 1);

    const unsafe = { ...input('unsafe-draft', 1, 0), mode: 'mock',
      csv: 'brand_name,domain,city,state\nUnprotected brand,unprotected-brand.example,Mesa,AZ' };
    const unsafePlan = await request<BatchCampaign>(root + '/plan', unsafe);
    await act(unsafe.id, 'approve');
    const unprotected = await until(() => get(unsafe.id), state => state.status === 'completed');
    assert.equal(unprotected.sites[0].status, 'failed');
    assert.match(unprotected.sites[0].error ?? '', /did not confirm a protected draft/);
    await request(`${root}/${unsafe.id}/publish`, {
      siteIds: [unsafePlan.sites[0].id], approvalId: randomUUID(), confirm: true,
    }, 409);
    assert.equal((await calls()).filter(call => call.name === 'publish_website').length, 1);

    const capped = input('capped', 2, 1);
    const cappedPlan = await request<BatchCampaign>(root + '/plan', capped);
    assert.equal(cappedPlan.status, 'planned');
    await act(capped.id, 'approve', 409);

    const run = input('durable', 3);
    const planned = await request<BatchCampaign>(root + '/plan', run);
    assert.equal(planned.status, 'planned');
    assert.ok(planned.sites.every(site => site.brief.isDemo && site.input.noindex && site.attempts === 0));
    assert.deepEqual((await request<BatchCampaign>(root + '/plan', run)).sites, planned.sites);
    assert.equal((await db.query("SELECT 1 FROM websites WHERE domain LIKE 'durable-%' OR domain LIKE 'capped-%'")).rowCount, 0);
    await Promise.all([act(run.id, 'approve'), act(run.id, 'approve')]);
    const underway = await until(() => get(run.id), state => state.sites[0].status === 'running');
    assert.equal(underway.sites.filter(site => site.status === 'running').length, 1);
    await request('/mcp/publish-website', { websiteId: underway.sites[0].id }, 409);
    await stop();
    await start();
    const paused = await act(run.id, 'pause');
    assert.equal(paused.status, 'paused');
    const drained = await until(() => get(run.id), state => state.sites[0].status === 'completed');
    assert.ok(drained.sites.slice(1).every(site => site.attempts === 0 && site.status === 'queued'));
    // A change to the single-site transport cannot turn approved demo work into a live build.
    await db.query("UPDATE app_settings SET transport_mode = 'stdio' WHERE id = 1");
    await act(run.id, 'resume');
    const completed = await until(() => get(run.id), state => state.status === 'completed');
    assert.ok(completed.sites.every(site => site.status === 'completed' && site.attempts === 1 && site.qa));
    const jobs = await db.query(`
      SELECT bj.id, w.is_demo, w.published_url FROM build_jobs bj JOIN websites w ON bj.website_id = w.id
      WHERE w.domain LIKE 'durable-%'`);
    assert.equal(jobs.rowCount, 3);
    assert.ok(jobs.rows.every(job => job.is_demo && job.published_url === null));

    await db.query(`
      CREATE FUNCTION fail_batch_build() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.domain = 'retry-0.example' AND NEW.status = 'building' THEN
          RAISE EXCEPTION 'Injected test build error';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_batch_build BEFORE UPDATE ON websites
        FOR EACH ROW EXECUTE FUNCTION fail_batch_build();
    `);
    const retry = input('retry', 1);
    await request(root + '/plan', retry);
    await act(retry.id, 'approve');
    const failed = await until(() => get(retry.id), state => state.status === 'completed');
    assert.equal(failed.sites[0].status, 'failed');
    assert.match(failed.sites[0].error ?? '', /Injected test build error/);
    assert.equal(failed.sites[0].reservedCents, 0);
    await db.query('DROP TRIGGER fail_batch_build ON websites');
    await act(retry.id, 'retry');
    const retried = await until(() => get(retry.id), state => state.status === 'completed');
    assert.equal(retried.sites[0].status, 'completed');
    assert.equal(retried.sites[0].attempts, 1);

    const budgetRetry = input('budget-retry', 1);
    const estimate = retried.sites[0].reservedCents;
    await request(root + '/plan', { ...budgetRetry, budgetCents: estimate });
    await act(budgetRetry.id, 'approve');
    const dispatched = await until(() => get(budgetRetry.id), state => state.sites[0].status === 'running');
    await db.query("UPDATE build_jobs SET status = 'failed' WHERE website_id = $1", [dispatched.sites[0].id]);
    const failedAfterStart = await until(() => get(budgetRetry.id), state => state.status === 'completed');
    assert.equal(failedAfterStart.sites[0].status, 'failed');
    assert.equal(failedAfterStart.sites[0].reservedCents, estimate);
    await act(budgetRetry.id, 'retry', 409);

    const cancel = input('cancel', 2);
    await request(root + '/plan', cancel);
    await act(cancel.id, 'approve');
    await until(() => get(cancel.id), state => state.sites[0].status === 'running');
    const cancelled = await act(cancel.id, 'stop');
    assert.equal(cancelled.status, 'stopped');
    assert.ok(cancelled.sites.every(site => site.status === 'stopped'));
    assert.equal(cancelled.sites[1].attempts, 0);
    await act(cancel.id, 'resume', 409);
  } finally {
    await stop();
    await db.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    await rm(mockState, { recursive: true, force: true });
  }
});
