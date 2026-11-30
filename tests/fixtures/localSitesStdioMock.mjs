import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

/**
 * Local-only MCP protocol fixture. All responses are synthetic.
 * Mutating tools are listed for capability discovery but never execute.
 * No network, OpenRouter, Cloudflare, or LocalSites.pro connection is made.
 */
const tools = [
  'get_setup_status',
  'list_websites',
  'create_website',
  'get_website_status',
  'clone_website',
  'retry_website_images',
  'publish_website',
].map(name => ({
  name,
  description: 'Fixture only. Read-only MCP contract test.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
}));

const server = new Server(
  { name: 'localdash-localsites-fixture', version: '1.0.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async request => {
  const name = request.params.name;
  if (name === 'get_setup_status') {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          account: 'local-fixture@example.invalid',
          plan: 'pro',
          local_access: 'pro',
          ready: true,
          can_create_website: true,
          openrouter_key_configured: false,
          cloudflare_accounts: [],
          websites: 2,
          missing: [],
        }),
      }],
    };
  }
  if (name === 'list_websites') {
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          count: 2,
          local_count: 2,
          php_count: 0,
          websites: [
            {
              engine: 'local',
              site_type: 'city',
              site_id: 'dceab042-a4e1-4c84-873b-1af97907b66d',
              company: 'MCP Fixture Deployed',
              niche: 'loan education',
              location: 'New Orleans, Louisiana',
              status: 'deployed',
              domain: null,
              live_url: 'https://mcp-fixture-deployed.pages.dev',
              indexed_pages: null,
            },
            {
              engine: 'local',
              site_type: 'city',
              site_id: 'afc413a6-02f7-4a31-8cd0-0fc748acba62',
              company: 'MCP Fixture Draft',
              niche: 'loan education',
              location: 'Raleigh, North Carolina',
              status: 'draft',
              domain: null,
              live_url: null,
              indexed_pages: null,
            },
          ],
        }),
      }],
    };
  }
  if (name === 'create_website' && request.params.arguments?.dry_run === true) {
    const args = request.params.arguments;
    if (!args.theme?.skin || !args.design?.hero || !args.design?.services) {
      return { isError: true, content: [{ type: 'text', text: 'Visual theme/design missing from dry-run request' }] };
    }
    return {
      content: [{
        type: 'text',
        text: JSON.stringify({
          dry_run: true,
          brief: {
            website: String(args.company_name || 'Fixture'),
            pages: { home: 1, services: '2 (Loan Education, Repayment Planning)', areas: 2, blogs: 1, other: 'about, contact, privacy, terms, accessibility' },
            theme: args.theme,
            design: args.design,
            cost: 'No charges in fixture.',
          },
          missing_business_facts: [],
        }),
      }],
    };
  }
  return {
    isError: true,
    content: [{ type: 'text', text: 'Fixture blocks all mutating MCP calls: ' + name }],
  };
});

await server.connect(new StdioServerTransport());
