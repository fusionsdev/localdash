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
    };

    const dryRun = await request('/api/mcp/create-website', 'POST', { dryRun: true, input }, token);
    assert.equal(dryRun.status, 200, JSON.stringify(dryRun.data));
    assert.equal(dryRun.data.isDemo, true);
    assert.equal(dryRun.data.website.status, 'awaiting_approval');
    assert.equal(dryRun.data.dryRunBrief.isDemo, true);
    const websiteId = dryRun.data.website.id as string;
    assert.ok(websiteId);

    const build = await request('/api/mcp/create-website', 'POST', { websiteId, dryRun: false, input }, token);
    assert.equal(build.status, 200, JSON.stringify(build.data));
    assert.equal(build.data.isDemo, true);
    assert.equal(build.data.website.status, 'building');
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
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', () => resolve());
      setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 1500).unref();
    });
  }
});
