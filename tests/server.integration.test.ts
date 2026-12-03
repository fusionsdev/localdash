import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';

const connection = process.env.DATABASE_URL || process.env.DATABASE_URL_POOLED;
const skipReason = connection ? false : 'Integration test requires PostgreSQL DATABASE_URL';

test('real HTTP server: database, auth, dry-run, build, QA and publish guard', { skip: skipReason, timeout: 60000 }, async () => {
  const port = 34000 + Math.floor(Math.random() * 15000);
  const base = `http://127.0.0.1:${port}`;
  const child = spawn('bun', ['run', 'dev'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'development',
      LOCALSITES_MCP_TRANSPORT: 'demo',
      LOCALSITES_MCP_URL: '',
      LOCALSITES_MCP_API_KEY: '',
      OWNER_PASSCODE: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverOutput = '';
  child.stdout?.on('data', chunk => { serverOutput += String(chunk); });
  child.stderr?.on('data', chunk => { serverOutput += String(chunk); });

  async function request(path: string, method = 'GET', body?: unknown, token?: string) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json() as Record<string, any>;
    return { status: response.status, data };
  }

  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw new Error(`Server terminated: ${serverOutput}`);
      try {
        const health = await request('/api/health');
        if (health.status === 200 && health.data.database === 'connected') {
          ready = true;
          break;
        }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.equal(ready, true, `Server did not become healthy. Output: ${serverOutput}`);
    const unauthorized = await request('/api/overview');
    assert.equal(unauthorized.status, 401, 'Owner routes must be protected');

    const auth = await request('/api/auth/status');
    assert.equal(auth.status, 200);
    assert.equal(auth.data.initialized, false, 'Test database must be fresh');

    const setup = await request('/api/auth/setup', 'POST', { passcode: 'integration-demo-passcode-2026' });
    assert.equal(setup.status, 200, JSON.stringify(setup.data));
    assert.equal(setup.data.authenticated, true);
    assert.equal(typeof setup.data.sessionToken, 'string');
    const token = setup.data.sessionToken as string;

    const overview = await request('/api/overview', 'GET', undefined, token);
    assert.equal(overview.status, 200, JSON.stringify(overview.data));

    const mcpSetup = await request('/api/mcp/setup-status', 'GET', undefined, token);
    assert.equal(mcpSetup.status, 200, JSON.stringify(mcpSetup.data));
    assert.equal(mcpSetup.data.isDemoMode, true);
    assert.equal(mcpSetup.data.connected, false);

    const domain = `test-${Date.now()}-localdash.example`;
    const input = {
      brandName: 'Integration Test Loan Education',
      domain,
      niche: 'Independent loan education and referrals (not a lender)',
      siteType: 'city',
      locationCity: 'New Orleans',
      locationState: 'LA',
      keywords: ['personal loan education', 'loan repayment planning'],
      services: ['Loan Education', 'Repayment Planning'],
      serviceAreas: ['Mid-City'],
      blogTopics: ['Understanding APR', 'Loan Repayment Checklist'],
      disclosureText: 'This educational site is not a lender and does not make approval decisions.',
      testBuild: true,
      noindex: true,
      templatePresetId: 'fintech-2',
    };

    const dryRun = await request('/api/mcp/create-website', 'POST', { dryRun: true, input }, token);
    assert.equal(dryRun.status, 200, JSON.stringify(dryRun.data));
    assert.equal(dryRun.data.isDemo, true);
    assert.equal(dryRun.data.website.status, 'awaiting_approval');
    assert.equal(dryRun.data.website.visualPresetId, 'fintech-2');
    assert.equal(dryRun.data.dryRunBrief.isDemo, true);
    const websiteId = dryRun.data.website.id as string;
    assert.ok(websiteId);

    const build = await request('/api/mcp/create-website', 'POST', { websiteId, dryRun: false, input }, token);
    assert.equal(build.status, 200, JSON.stringify(build.data));
    assert.equal(build.data.isDemo, true);
    assert.equal(build.data.website.status, 'building');
    assert.equal(build.data.website.visualPresetId, 'fintech-2');
    assert.ok(build.data.job);

    let finalStatus = '';
    for (let i = 0; i < 4; i++) {
      const status = await request('/api/mcp/website-status', 'POST', { websiteId }, token);
      assert.equal(status.status, 200, JSON.stringify(status.data));
      assert.equal(status.data.isDemo, true);
      finalStatus = status.data.website.status;
      if (finalStatus === 'qa_review' || finalStatus === 'ready_to_publish') break;
    }
    assert.ok(['qa_review', 'ready_to_publish'].includes(finalStatus), `Expected QA stage, got ${finalStatus}`);

    const publish = await request('/api/mcp/publish-website', 'POST', { websiteId }, token);
    if (finalStatus === 'ready_to_publish') {
      assert.equal(publish.status, 200, JSON.stringify(publish.data));
      assert.equal(publish.data.isDemo, true);
      assert.equal(publish.data.website.status, 'published');
    } else {
      assert.equal(publish.status, 400, 'Blocking QA checks must prevent publishing');
    }

    const after = await request('/api/websites/' + websiteId, 'GET', undefined, token);
    assert.equal(after.status, 200);

    // Exercise the real Model Context Protocol over stdio, not the Demo adapter.
    // The fixture only implements read-only tools; real LocalSites.pro is never contacted.
    const settingsResult = await request('/api/settings', 'GET', undefined, token);
    assert.equal(settingsResult.status, 200, JSON.stringify(settingsResult.data));
    const originalSettings = settingsResult.data.settings;
    const configureMcp = await request('/api/settings', 'PUT', {
      transportMode: 'stdio',
      mcpEndpointUrl: '',
      mcpAuthType: 'none',
      clearMcpApiKey: true,
      stdioCommand: 'bun',
      stdioArgs: 'tests/fixtures/localSitesStdioMock.mjs',
      contentModel: originalSettings.contentModel,
      imageModel: originalSettings.imageModel,
      monthlyBudgetLimitUsd: originalSettings.monthlyBudgetLimitUsd,
      requireQaPassBeforePublish: true,
    }, token);
    assert.equal(configureMcp.status, 200, JSON.stringify(configureMcp.data));
    assert.equal(configureMcp.data.mcpStatus.isDemoMode, false);
    assert.equal(configureMcp.data.mcpStatus.connected, true);
    assert.equal(configureMcp.data.mcpStatus.remoteAccount?.account, 'local-fixture@example.invalid');
    assert.deepEqual(configureMcp.data.mcpStatus.missingTools, []);

    const remoteSetup = await request('/api/mcp/setup-status', 'GET', undefined, token);
    assert.equal(remoteSetup.status, 200, JSON.stringify(remoteSetup.data));
    assert.equal(remoteSetup.data.connected, true);
    assert.equal(remoteSetup.data.remoteAccount?.remoteWebsitesCount, 2);

    const sync = await request('/api/mcp/list-websites', 'POST', {}, token);
    assert.equal(sync.status, 200, JSON.stringify(sync.data));
    assert.equal(sync.data.isDemo, false);
    assert.equal(sync.data.remoteCount, 2);
    assert.equal(sync.data.syncedCount, 2);
    const deployed = sync.data.websites.find((site: any) =>
      site.externalMcpId === 'dceab042-a4e1-4c84-873b-1af97907b66d');
    const draft = sync.data.websites.find((site: any) =>
      site.externalMcpId === 'afc413a6-02f7-4a31-8cd0-0fc748acba62');
    assert.ok(deployed, 'Remote deployed site must be synced');
    assert.ok(draft, 'Remote draft site must be synced');
    assert.equal(deployed.status, 'published');
    assert.equal(deployed.domain, 'mcp-fixture-deployed.pages.dev');
    assert.equal(deployed.isDemo, false);
    assert.equal(draft.status, 'draft');
    assert.equal(draft.isDemo, false);
    assert.equal(draft.domain, 'afc413a6-02f7-4a31-8cd0-0fc748acba62.localsites.pro');

    // Repeat read-only sync to verify the same remote sites are not duplicated.
    const syncAgain = await request('/api/mcp/list-websites', 'POST', {}, token);
    assert.equal(syncAgain.status, 200, JSON.stringify(syncAgain.data));
    assert.equal(syncAgain.data.syncedCount, 2);
    assert.equal(syncAgain.data.websites.filter((site: any) =>
      site.externalMcpId === 'dceab042-a4e1-4c84-873b-1af97907b66d').length, 1);

    // Run a genuine MCP protocol dry-run (fixture only, no provider write).
    const remoteDryRun = await request('/api/mcp/create-website', 'POST', {
      dryRun: true,
      input: {
        ...input,
        domain: 'localdash-visual-protocol-test.example',
        templatePresetId: 'editorial-3',
      },
    }, token);
    assert.equal(remoteDryRun.status, 200, JSON.stringify(remoteDryRun.data));
    assert.equal(remoteDryRun.data.isDemo, false);
    assert.equal(remoteDryRun.data.website.visualPresetId, 'editorial-3');
    assert.ok(remoteDryRun.data.dryRunBrief.rawMcpSummary.includes('"design"'));
    assert.ok(remoteDryRun.data.dryRunBrief.rawMcpSummary.includes('"theme"'));

  } finally {
    child.kill('SIGTERM');
    await new Promise<void>(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 1500).unref();
    });
  }
});
