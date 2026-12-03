import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const directory = process.env.LOCALSITES_BATCH_MOCK_STATE;
if (!directory) throw new Error('The mock state directory is required.');
await mkdir(directory, { recursive: true, mode: 0o700 });
const names = ['get_setup_status', 'create_website', 'get_website_status',
  'list_website_pages', 'update_website_details', 'publish_website'];
const server = new Server({ name: 'batch-local-only-mock', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: names.map(name => ({
    name, inputSchema: { type: 'object', properties: name === 'create_website' ? { start_build: { type: 'boolean' } } : {} },
  })),
}));

const response = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const { name, arguments: args = {} } = params;
  await appendFile(join(directory, 'calls.jsonl'), JSON.stringify({ name, args }) + '\n');
  if (name === 'get_setup_status') return response({ ready: true });
  if (name === 'create_website') {
    if (args.start_build !== false || args.generate_images !== false || args.noindex !== true || args.domain || args.go_live_at) {
      throw new Error('Mock rejects generation, custom domain or go-live settings during draft creation.');
    }
    if (args.dry_run === true) return response({ dry_run: true, brief: { pages: { home: 1 } } });
    if (args.dry_run !== false) throw new Error('Explicit dry-run flag required.');
    const site_id = randomUUID();
    const state = {
      site_id, status: 'draft', noindex: !args.company_name.startsWith('Unprotected'),
      go_live_at: null, live_url: null, cost_usd: 0,
      staged: !args.company_name.startsWith('Empty'), preview_url: `https://preview.example.test/${site_id}`,
    };
    await writeFile(join(directory, site_id + '.json'), JSON.stringify(state));
    if (args.company_name.startsWith('Lost draft')) throw new Error('Mock lost the draft response after creation.');
    return response({ site_id });
  }
  if (typeof args.site_id !== 'string' || !/^[0-9a-f-]{36}$/.test(args.site_id)) throw new Error('Invalid mock site ID.');
  const file = join(directory, args.site_id + '.json');
  const state = JSON.parse(await readFile(file, 'utf8'));
  if (name === 'get_website_status') {
    if (state.status === 'deploying') {
      const remaining = state.remaining - 1;
      await writeFile(file, JSON.stringify(remaining > 0 ? { ...state, remaining } :
        { ...state, status: 'deployed', live_url: `https://${state.canonical_domain}/` }));
    }
    return response(state);
  }
  if (name === 'list_website_pages') return response({ pages: state.staged ? [{ kind: 'home', title: 'Synthetic homepage' }] : [] });
  if (name === 'update_website_details') {
    if (state.status !== 'draft' || args.go_live_at !== null || !args.canonical_domain) throw new Error('Invalid release settings.');
    await writeFile(file, JSON.stringify({ ...state, canonical_domain: args.canonical_domain, noindex: args.noindex }));
    return response({ ok: true });
  }
  if (name === 'publish_website') {
    if (state.status !== 'draft' || !state.canonical_domain || !state.staged) throw new Error('Draft is not publishable.');
    await writeFile(file, JSON.stringify({ ...state, status: 'deploying', remaining: 2 }));
    return response({ status: 'queued' });
  }
  throw new Error('Unsupported mock operation.');
});
await server.connect(new StdioServerTransport());
