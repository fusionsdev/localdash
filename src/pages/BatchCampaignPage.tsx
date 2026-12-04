import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Download, Layers3, Upload } from 'lucide-react';
import { apiRequest, formatRelativeDate, formatUsd } from '../lib/api.ts';
import { MAX_BATCH_CSV_LENGTH, MAX_BATCH_WORKERS } from '../shared/batchPlan.ts';
import type { BatchAction, BatchCampaign, BatchCampaignSummary, BatchMode, BatchProviderMode, BatchReleaseStatus, BatchSite } from '../shared/batchPlan.ts';
import { getVisualPreset, TEMPLATE_FAMILIES, VISUAL_PRESETS } from '../shared/templateCatalog.ts';
import type { BlueprintRecord } from '../shared/types.ts';

const endpoint = '/api/batch-campaigns';
const panel = 'rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900';
const inputStyle = 'w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950';
const labelStyle = 'space-y-1.5 text-sm font-medium min-w-0';
const button = 'inline-flex items-center justify-center gap-2 rounded-md border border-zinc-200 px-3 py-2 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800';
const primary = 'inline-flex items-center justify-center gap-2 rounded-md bg-zinc-950 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-300';
const muted = 'text-zinc-600 dark:text-zinc-400';
const statuses = {
  planned: 'Awaiting approval', running: 'Running', paused: 'Paused',
  completed: 'Completed', stopped: 'Stopped', queued: 'Queued', failed: 'Failed',
};
const actions: Record<BatchAction, string> = {
  approve: 'Approve demo batch', pause: 'Pause', resume: 'Resume',
  retry: 'Retry failed sites', stop: 'Stop campaign',
};

const modeLabels: Record<BatchMode, string> = { demo: 'Demo Mode', mock: 'Provider mock', live: 'Live draft' };
const releaseLabels: Record<BatchReleaseStatus, string> = {
  unapproved: 'Awaiting publish approval', queued: 'Publish queued', dispatching: 'Submitting publish request',
  monitoring: 'Verifying publication', published: 'Published', blocked: 'Publish blocked', review: 'Provider review required',
};

function readyForApproval(site: BatchSite) {
  return site.status === 'completed' && (site.release?.status === 'unapproved' || site.release?.status === 'blocked');
}

function providerCost(campaign: BatchCampaign): number | null {
  if (campaign.mode !== 'live') return 0;
  return campaign.sites.some(site => site.providerCostUsd === null) ? null :
    campaign.sites.reduce((sum, site) => sum + (site.providerCostUsd ?? 0), 0);
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The request could not be completed.';
}

function downloadReport(campaign: BatchCampaign) {
  const report = {
    ...campaign,
    reportGeneratedAt: new Date().toISOString(),
    estimatedUsd: campaign.sites.reduce((sum, site) => sum + Math.round(site.brief.estimatedTotalCostUsd * 100), 0) / 100,
    ...(campaign.mode === 'demo' ? {
      simulatedReservedUsd: campaign.sites.reduce((sum, site) => sum + site.reservedCents, 0) / 100,
    } : {}),
    providerCostUsd: providerCost(campaign),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `batch-${campaign.id}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BatchCampaignPage() {
  const [campaigns, setCampaigns] = useState<BatchCampaignSummary[]>([]);
  const [providerMode, setProviderMode] = useState<BatchProviderMode | null>(null);
  const [mode, setMode] = useState<BatchMode>('demo');
  const [blueprints, setBlueprints] = useState<BlueprintRecord[]>([]);
  const [selected, setSelected] = useState('');
  const [campaign, setCampaign] = useState<BatchCampaign | null>(null);
  const [csv, setCsv] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pollError, setPollError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [approved, setApproved] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);

  function storeCampaign(next: BatchCampaign) {
    setCampaign(next);
    setCampaigns(current => {
      const { sites: _sites, ...entry } = next;
      return current.some(item => item.id === entry.id)
        ? current.map(item => item.id === entry.id ? entry : item)
        : [entry, ...current];
    });
  }

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ campaigns: BatchCampaignSummary[]; providerMode: BatchProviderMode | null }>(endpoint),
      apiRequest<{ blueprints: BlueprintRecord[] }>('/api/blueprints'),
    ]).then(([history, library]) => {
      if (!active) return;
      setCampaigns(history.campaigns);
      setProviderMode(history.providerMode);
      setBlueprints(library.blueprints);
    }).catch(err => {
      if (active) setError(errorText(err));
    }).finally(() => {
      if (active) setLoaded(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!selected || busy) return;
    let timer: number | undefined;
    const controller = new AbortController();
    async function refresh() {
      try {
        const current = await apiRequest<BatchCampaign>(`${endpoint}/${selected}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        storeCampaign(current);
        setPollError('');
        const inFlight = current.sites.some(site => site.status === 'running' ||
          (site.release && ['queued', 'dispatching', 'monitoring'].includes(site.release.status)));
        if (current.status === 'running' || current.status === 'paused' || inFlight) {
          timer = window.setTimeout(refresh, 1200);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setPollError(errorText(err));
        timer = window.setTimeout(refresh, 3000);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [selected, busy]);

  function select(id: string) {
    setSelected(id);
    setCampaign(null);
    setApproved(false);
    setConfirmStop(false);
    setError('');
    setPollError('');
  }

  async function plan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const next = await apiRequest<BatchCampaign>(`${endpoint}/plan`, {
        method: 'POST',
        body: JSON.stringify({
          id: requestId, mode, name: form.get('name'), csv, blueprintId: form.get('blueprintId'),
          strategy: form.get('strategy'), diversity: form.get('diversity'),
          concurrency: Number(form.get('concurrency')), budgetCents: Math.round(Number(form.get('budget')) * 100),
        }),
      });
      select(next.id);
      storeCampaign(next);
      setCsv('');
      setRequestId(crypto.randomUUID());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function act(action: BatchAction) {
    setBusy(true);
    setError('');
    try {
      const next = await apiRequest<BatchCampaign>(`${endpoint}/${selected}/actions`, {
        method: 'POST', body: JSON.stringify({ action }),
      });
      storeCampaign(next);
      setConfirmStop(false);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function publish(approvalId: string, siteIds: string[]) {
    setBusy(true);
    setError('');
    try {
      const next = await apiRequest<BatchCampaign>(`${endpoint}/${selected}/publish`, {
        method: 'POST', body: JSON.stringify({ approvalId, siteIds, confirm: true }),
      });
      storeCampaign(next);
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">Batch Campaign Studio</h1>
          <p className={`mt-1 text-sm ${muted}`}>Plan batches, review dry-runs, and track each site.</p>
        </div>
        {selected && <button type="button" className={primary} disabled={busy} onClick={() => select('')}>New campaign</button>}
      </header>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_16rem]">
        <div className="min-w-0 space-y-4">
          {error && <p role="alert" className="whitespace-pre-line rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{error}</p>}
          {pollError && <p role="status" className={`text-sm ${muted}`}>Status refresh failed. Retrying. {pollError}</p>}
          {selected ? (campaign ? (
            <CampaignDetail
              key={campaign.id} campaign={campaign} busy={busy} approved={approved} setApproved={setApproved}
              confirmStop={confirmStop} setConfirmStop={setConfirmStop}
              act={action => void act(action)}
              publish={publish} providerAvailable={campaign.mode === providerMode}
            />
          ) : <p role="status" className={`text-sm ${muted}`}>Loading campaign…</p>) : (
            <form onSubmit={plan} className={`${panel} space-y-5 p-4 sm:p-6`}>
              <h2 className="text-base font-semibold">Campaign setup</h2>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className={`${labelStyle} sm:col-span-2`}>Campaign name
                  <input name="name" className={inputStyle} required maxLength={120} placeholder="Southwest education sites" />
                </label>
                {providerMode && (
                  <label className={labelStyle}>Execution mode
                    <select name="mode" className={inputStyle} value={mode} onChange={event =>
                      setMode(event.target.value === providerMode ? providerMode : 'demo')}>
                      <option value="demo">Demo Mode</option>
                      <option value={providerMode}>{modeLabels[providerMode]}</option>
                    </select>
                  </label>
                )}
                <label className={labelStyle}>Content blueprint
                  <select name="blueprintId" className={inputStyle} required disabled={!blueprints.length}>
                    {blueprints.length === 0 && <option value="">{loaded ? 'No blueprints available' : 'Loading…'}</option>}
                    {blueprints.map(blueprint => <option key={blueprint.id} value={blueprint.id}>{blueprint.name}</option>)}
                  </select>
                </label>
                <label className={labelStyle}>Build strategy
                  <select name="strategy" className={inputStyle} defaultValue="hybrid">
                    <option value="hybrid">Hybrid (clone rows with a source)</option>
                    <option value="fresh">Fresh build</option>
                    <option value="clone">Clone source configuration</option>
                  </select>
                </label>
                <label className={labelStyle}>Template assignment
                  <select name="diversity" className={inputStyle} defaultValue="auto">
                    <option value="auto">Auto diversity</option>
                    <option value="rotation">Sequential rotation</option>
                    <option value="manual">Manual (preset column)</option>
                  </select>
                </label>
                <label className={labelStyle}>Parallel workers
                  <select name="concurrency" className={inputStyle} defaultValue="2">
                    {Array.from({ length: MAX_BATCH_WORKERS }, (_, i) => <option key={i}>{i + 1}</option>)}
                  </select>
                </label>
                <label className={labelStyle}>Campaign budget cap (USD)
                  <input key={mode} name="budget" defaultValue={mode === 'demo' ? undefined : 0} className={inputStyle} type="number" min="0" max="100000" step="0.01" required placeholder="50.00" />
                </label>
              </div>

              {mode !== 'demo' && (
                <p className={`text-sm ${muted}`}>
                  The first approval creates noindex drafts. Review their content before selecting sites for a separate publish approval.
                  {mode === 'mock' && ' This mode uses a local mock and creates no real sites.'}
                </p>
              )}
              <div className="space-y-2 border-t border-zinc-200 pt-5 dark:border-zinc-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor="batch-csv" className="text-sm font-semibold">Website CSV</label>
                  <label className={`${button} relative cursor-pointer focus-within:ring-2 focus-within:ring-blue-500`}>
                    <Upload className="size-4" aria-hidden="true" /> Upload CSV
                    <input aria-label="Upload CSV" type="file" accept=".csv,text/csv" className="sr-only"
                      onChange={async event => {
                        const file = event.currentTarget.files?.[0];
                        event.currentTarget.value = '';
                        if (!file) return;
                        try {
                          if (file.size > MAX_BATCH_CSV_LENGTH) throw new Error('The CSV is too large.');
                          setCsv(await file.text());
                          setError('');
                        } catch (err) { setError(errorText(err)); }
                      }}
                    />
                  </label>
                </div>
                <p id="batch-csv-help" className={`text-xs leading-relaxed ${muted}`}>
                  Use <code>brand_name,domain,city,state</code> as the header. Add <code>source_domain</code> to copy a site’s configuration, or <code>preset</code> for manual assignment. For one website covering several areas, use <code>brand_name,domain,areas,cloudflare_account</code>. Separate areas with semicolons or quoted newlines. One row creates one website. Import up to 100 sites.
                </p>
                <textarea id="batch-csv" aria-describedby="batch-csv-help" className={`${inputStyle} min-h-36 resize-y font-mono`}
                  required maxLength={MAX_BATCH_CSV_LENGTH} value={csv} onChange={event => setCsv(event.target.value)}
                  placeholder={'brand_name,domain,city,state\nMesa Education,mesa-education.example,Mesa,AZ'} />
                <details className={`text-xs ${muted}`}>
                  <summary className="cursor-pointer">Preset IDs</summary>
                  <p className="mt-2">{VISUAL_PRESETS.map(preset => preset.id).join(', ')}</p>
                </details>
              </div>
              <button type="submit" className={primary} disabled={busy || !blueprints.length}>{busy ? 'Planning…' : 'Run campaign dry-run'}</button>
            </form>
          )}
        </div>

        <aside aria-label="Recent campaigns" className={`${panel} overflow-hidden`}>
          <h2 className="flex items-center gap-2 px-4 py-3 text-sm font-semibold">
            <Layers3 className="size-4" aria-hidden="true" /> Recent campaigns
          </h2>
          {campaigns.length === 0 && <p className={`px-4 pb-4 text-sm ${muted}`}>{loaded ? 'No saved campaigns yet.' : 'Loading…'}</p>}
          <ul className="max-h-[32rem] overflow-y-auto divide-y divide-zinc-200 dark:divide-zinc-800">
            {campaigns.map(item => (
              <li key={item.id}>
                <button type="button" aria-current={item.id === selected} disabled={busy}
                  className={`w-full px-4 py-3 text-left hover:bg-zinc-50 dark:hover:bg-zinc-800 ${item.id === selected ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`}
                  onClick={() => { if (item.id !== selected) select(item.id); }}>
                  <span className="block break-words text-sm font-medium">{item.name}</span>
                  <span className={`mt-1 block text-xs ${muted}`}>{statuses[item.status]} · {formatRelativeDate(item.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}

function CampaignDetail({
  campaign, busy, approved, setApproved, confirmStop, setConfirmStop, act, publish, providerAvailable,
}: {
  campaign: BatchCampaign;
  busy: boolean;
  approved: boolean;
  setApproved: (checked: boolean) => void;
  confirmStop: boolean;
  setConfirmStop: (checked: boolean) => void;
  act: (action: BatchAction) => void;
  publish: (approvalId: string, siteIds: string[]) => Promise<boolean>;
  providerAvailable: boolean;
}) {
  const { sites, status, mode } = campaign;
  const [selectedForPublish, setSelectedForPublish] = useState<string[]>([]);
  const [publishApprovalId, setPublishApprovalId] = useState<string | null>(null);
  const [releaseConfirmed, setReleaseConfirmed] = useState(false);
  const providerDrafts = mode !== 'demo';
  const publishable = status === 'completed' && providerAvailable;
  const releaseSelection = sites.filter(site => selectedForPublish.includes(site.id) && readyForApproval(site));
  const charges = providerCost(campaign);
  const published = sites.filter(site => site.release?.status === 'published').length;
  const estimated = sites.reduce((sum, site) => sum + Math.round(site.brief.estimatedTotalCostUsd * 100), 0);
  const reserved = sites.reduce((sum, site) => sum + site.reservedCents, 0);
  const completed = sites.filter(site => site.status === 'completed').length;
  const failed = sites.filter(site => site.status === 'failed').length;
  const active = sites.filter(site => site.status === 'running').length;
  const queued = sites.filter(site => site.status === 'queued').length;
  const stopped = sites.filter(site => site.status === 'stopped').length;
  const distribution = TEMPLATE_FAMILIES.map(family => ({
    ...family, count: sites.filter(site => site.input.templatePresetId &&
      getVisualPreset(site.input.templatePresetId)?.familyId === family.id).length,
  })).filter(family => family.count);
  const overBudget = estimated > campaign.budgetCents;

  return (
    <>
      <section aria-label="Campaign report" className={`${panel} space-y-5 p-4 sm:p-6`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="break-words text-xl font-semibold">{campaign.name}</h2>
            <p role="status" className={`mt-1 text-sm ${muted}`}>{statuses[status]} · {campaign.concurrency} {campaign.concurrency === 1 ? 'worker' : 'parallel workers'}</p>
          </div>
          {providerDrafts && <p className={`text-sm ${muted}`}>{modeLabels[mode]}</p>}
          <button type="button" className={button} onClick={() => downloadReport(campaign)}>
            <Download className="size-4" aria-hidden="true" /> Download report
          </button>
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            [providerDrafts ? 'Drafts confirmed' : 'Sites completed', `${completed} / ${sites.length}`],
            ['Estimated cost', formatUsd(estimated / 100)],
            ['Budget cap', formatUsd(campaign.budgetCents / 100)],
            ['Provider charges', charges === null ? 'Unreported' : formatUsd(charges)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg bg-zinc-50 p-3 dark:bg-zinc-950">
              <dt className={`text-xs ${muted}`}>{label}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        {status !== 'planned' &&
          <p className={`text-sm ${muted}`}>{active} running · {queued} queued · {failed} failed · {stopped} stopped · {providerDrafts ? `${published} published` : `${formatUsd(reserved / 100)} reserved in simulation`}</p>}
        <div className="flex flex-wrap gap-2" aria-label="Template distribution">
          {distribution.map(family => <span key={family.id} className="rounded-md border border-zinc-200 px-2 py-1 text-xs dark:border-zinc-700">{family.name} · {family.count}</span>)}
        </div>

        {status === 'planned' && (
          <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/50">
            {overBudget ? <p className="text-sm">The estimate exceeds the budget cap. Start a new plan to adjust the import or budget.</p> :
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={approved} onChange={event => setApproved(event.target.checked)} />
                {providerDrafts
                  ? 'I reviewed the dry-run and approve creating drafts with indexing disabled.'
                  : 'I reviewed the dry-run and approve this Demo Mode build.'}
              </label>}
            <button type="button" className={primary} disabled={busy || !approved || overBudget || (providerDrafts && !providerAvailable)} onClick={() => act('approve')}>{providerDrafts ? 'Approve draft creation' : actions.approve}</button>
          </div>
        )}
        {(status === 'running' || status === 'paused' || (status === 'completed' && failed > 0 && !providerDrafts)) && (
          <div className="flex flex-wrap gap-2">
            {status === 'running' && <button type="button" className={button} disabled={busy} onClick={() => act('pause')}>{actions.pause}</button>}
            {status === 'paused' && <button type="button" className={primary} disabled={busy} onClick={() => act('resume')}>{actions.resume}</button>}
            {!providerDrafts && failed > 0 && <button type="button" className={button} disabled={busy} onClick={() => act('retry')}>{actions.retry}</button>}
            {status !== 'completed' && !confirmStop && (
              <button type="button" className={button} disabled={busy} onClick={() => setConfirmStop(true)}>{actions.stop}</button>
            )}
            {status !== 'completed' && confirmStop && (
              <>
                <span className={`self-center text-sm ${muted}`}>{providerDrafts ? 'Stop queued drafts? Submitted requests can still complete.' : 'Stop queued and running sites?'}</span>
                <button type="button" className={button} disabled={busy} onClick={() => act('stop')}>Confirm stop</button>
                <button type="button" className={button} disabled={busy} onClick={() => setConfirmStop(false)}>Cancel</button>
              </>
            )}
          </div>
        )}
      </section>
      {providerDrafts && status === 'completed' && (
        <section aria-label="Publish approval" className={`${panel} space-y-3 p-4 sm:p-6`}>
          <h3 className="text-base font-semibold">Publish approval</h3>
          <p className={`text-sm ${muted}`}>
            Review the staged pages in the provider and select the sites to publish below.
            {mode === 'mock' && ' Publish is simulated for this campaign.'}
          </p>
          {!providerAvailable && <p className="text-sm">This campaign’s provider mode is unavailable.</p>}
          {!publishApprovalId ? (
            <button type="button" className={primary} disabled={busy || !publishable || !releaseSelection.length}
              onClick={() => { setPublishApprovalId(crypto.randomUUID()); setReleaseConfirmed(false); }}>
              Review publish selection ({releaseSelection.length})
            </button>
          ) : (
            <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/50">
              <ul className="list-inside list-disc break-words text-sm">
                {releaseSelection.map(site => <li key={site.id}>{site.input.domain}</li>)}
              </ul>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={releaseConfirmed}
                  onChange={event => setReleaseConfirmed(event.target.checked)} />
                I reviewed the staged content and approve publishing these sites to the listed domains.
              </label>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={primary}
                  disabled={busy || !releaseConfirmed || !publishable || !releaseSelection.length}
                  onClick={async () => {
                    if (await publish(publishApprovalId, releaseSelection.map(site => site.id))) {
                      setPublishApprovalId(null);
                      setSelectedForPublish([]);
                      setReleaseConfirmed(false);
                    }
                  }}>
                  {mode === 'mock' ? 'Confirm mock publish' : 'Confirm publish'}
                </button>
                <button type="button" className={button} disabled={busy} onClick={() => setPublishApprovalId(null)}>Back</button>
              </div>
            </div>
          )}
        </section>
      )}
      <section aria-label="Website plan and results" className={panel}>
        <h3 className="border-b border-zinc-200 px-4 py-3 text-sm font-semibold dark:border-zinc-800">Website plan and results</h3>
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {sites.map(site => (
            <li key={site.id} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold">{site.input.domain}</p>
                  <p className={`break-words text-xs ${muted}`}>{site.input.brandName} · {site.input.locationCity}, {site.input.locationState}</p>
                  <p className={`break-words text-xs ${muted}`}>{site.input.serviceAreas.length} areas · {site.input.serviceAreas.join(', ')}</p>
                </div>
                <span className="rounded-md bg-zinc-100 px-2 py-1 text-xs font-medium dark:bg-zinc-800">
                  {site.status === 'planned' ? 'Dry-run ready' : providerDrafts && site.status === 'completed' ? 'Draft confirmed' : statuses[site.status]}{site.status === 'running' ? ` · ${site.progress}%` : ''}
                </span>
              </div>
              <p className={`break-words text-xs ${muted}`}>
                {getVisualPreset(site.input.templatePresetId ?? '')?.name} · {site.brief.estimatedPages} pages · {site.brief.estimatedImages} images · {formatUsd(site.brief.estimatedTotalCostUsd)}
                {site.sourceDomain ? ` · Source ${site.sourceDomain}` : ''}
              </p>
              {site.error && <p className="break-words text-xs text-red-700 dark:text-red-400">{site.error}</p>}
              {site.remoteId && <p className={`break-words text-xs ${muted}`}>Provider draft ID · {site.remoteId}</p>}
              {site.previewUrl && mode === 'live' && (
                <a className="text-sm underline" href={site.previewUrl} target="_blank" rel="noreferrer">Open draft preview</a>
              )}
              {site.release && site.status === 'completed' && (
                <div className="space-y-2">
                  <p role="status" className={`text-xs ${muted}`}>{releaseLabels[site.release.status]}</p>
                  {site.release.error && <p className="break-words text-xs text-red-700 dark:text-red-400">{site.release.error}</p>}
                  {site.release.publishedUrl && (
                    mode === 'mock' ? <p className="break-words text-xs">Mock destination · {site.release.publishedUrl}</p> :
                      <a className="break-words text-sm underline" href={site.release.publishedUrl} target="_blank" rel="noreferrer">{site.release.publishedUrl}</a>
                  )}
                  {publishable && readyForApproval(site) && (
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" disabled={busy || Boolean(publishApprovalId)} checked={selectedForPublish.includes(site.id)}
                        onChange={event => {
                          const checked = event.target.checked;
                          setSelectedForPublish(current => checked ? [...current, site.id] : current.filter(id => id !== site.id));
                        }} />
                      Select {site.input.domain} for publish
                    </label>
                  )}
                </div>
              )}
              {site.qa && <p className={`text-xs ${muted}`}>Simulated QA · {site.qa.passed} passed · {site.qa.warned} warnings · {site.qa.failed} failed</p>}
              <details className={`text-xs ${muted}`}>
                <summary className="cursor-pointer">Dry-run brief{site.warnings.length > 0 ? ` · ${site.warnings.length} warnings` : ''}</summary>
                <ul className="mt-2 space-y-1 break-words">
                  {site.brief.siteArchitecture.map(page => <li key={page.path}>{page.path} · {page.title}</li>)}
                  {site.warnings.map(warning => <li key={warning}>{warning}</li>)}
                  {providerDrafts && site.brief.complianceNotes.map(note => <li key={note}>{note}</li>)}
                </ul>
                {providerDrafts && site.brief.rawMcpSummary && (
                  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words">{site.brief.rawMcpSummary}</pre>
                )}
              </details>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
