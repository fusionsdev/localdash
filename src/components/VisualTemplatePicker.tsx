import {
  TEMPLATE_FAMILIES,
  VISUAL_PRESETS,
  getVisualPreset,
  resolveVisualPreset,
} from '../shared/templateCatalog.ts';

interface VisualTemplatePickerProps {
  selection: string;
  seed: string;
  onChange: (value: string) => void;
  compact?: boolean;
}

/** CSS-only schematic. The final website is rendered by LocalSites.pro. */
export function VisualTemplatePicker({
  selection, seed, onChange, compact = false,
}: VisualTemplatePickerProps) {
  const preset = resolveVisualPreset(selection, seed);
  const variants = VISUAL_PRESETS.filter(p => p.familyId === preset.familyId);
  const isAuto = selection === 'auto';
  const accent = preset.theme.accent;
  const ink = preset.theme.ink;
  const paper = preset.theme.paper;

  const heroSplit = preset.design.hero === 'split-with-photo';
  const heroImage = preset.design.hero === 'photo-background';
  const heroCompact = preset.design.hero === 'compact-banner';

  return (
    <section aria-label="Visual Template" className="space-y-3 rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-semibold">Visual Template</h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
            6 design families · 4 variations each · 24 curated presets
          </p>
        </div>
        <button
          type="button"
          aria-pressed={isAuto}
          onClick={() => onChange('auto')}
          className={`px-3 py-1.5 rounded-md text-xs border ${isAuto
            ? 'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-900/30 dark:text-blue-200'
            : 'border-zinc-200 dark:border-zinc-700'}`}
        >
          Auto Diversity {isAuto ? '✓' : ''}
        </button>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
        {TEMPLATE_FAMILIES.map(family => (
          <button
            type="button"
            key={family.id}
            aria-pressed={preset.familyId === family.id && !isAuto}
            onClick={() => onChange(`${family.id}-1`)}
            className={`rounded-md border text-left p-2.5 transition-colors ${preset.familyId === family.id
              ? 'border-blue-500 bg-blue-50/70 dark:bg-blue-900/20'
              : 'border-zinc-200 dark:border-zinc-800 hover:border-zinc-400'}`}
          >
            <span className="flex gap-1 mb-1.5">
              <span className="w-6 h-2 rounded-sm" style={{ background: family.theme.ink }}/>
              <span className="w-3 h-2 rounded-sm" style={{ background: family.theme.accent }}/>
              <span className="w-4 h-2 rounded-sm border" style={{ background: family.theme.paper }}/>
            </span>
            <span className="text-xs font-semibold block">{family.name}</span>
            {!compact && <span className="text-[10px] leading-4 text-zinc-500 dark:text-zinc-400 block mt-0.5">{family.description}</span>}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        <span className="text-xs text-zinc-500 dark:text-zinc-400">Variation</span>
        {variants.map((variant, index) => (
          <button
            type="button"
            key={variant.id}
            aria-pressed={variant.id === preset.id}
            onClick={() => onChange(variant.id)}
            className={`px-2.5 py-1 rounded-md text-xs border ${variant.id === preset.id
              ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20'
              : 'border-zinc-200 dark:border-zinc-800'}`}
          >
            {index + 1}
          </button>
        ))}
        <span className="text-[11px] text-zinc-500 ml-auto">{isAuto ? 'Auto chose: ' : ''}{preset.name}</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
        <div className="sm:col-span-3">
          <div className="text-[11px] text-zinc-500 mb-1">Desktop schematic</div>
          <div className="rounded-md border overflow-hidden" style={{ background: paper, color: ink }}>
            <div className="flex items-center justify-between px-3 py-2 border-b border-black/10">
              <div className="w-16 h-2 rounded-full" style={{ background: ink }}/>
              <div className="flex gap-1.5"><div className="w-7 h-1.5 bg-black/15 rounded-full"/><div className="w-7 h-1.5 bg-black/15 rounded-full"/></div>
            </div>
            <div className={`p-3 ${heroSplit ? 'grid grid-cols-2 gap-2' : ''}`} style={heroImage ? { background: ink, color: paper } : {}}>
              <div className="space-y-1.5">
                <div className="w-12 h-1.5 rounded-full opacity-70" style={{ background: accent }}/>
                <div className="w-4/5 h-3 rounded-sm" style={{ background: heroImage ? paper : ink }}/>
                <div className="w-3/5 h-2 rounded-sm opacity-60" style={{ background: heroImage ? paper : ink }}/>
                {!heroCompact && <div className="w-2/3 h-1.5 rounded-full opacity-30" style={{ background: ink }}/>}
                <div className="w-14 h-4 rounded-sm" style={{ background: accent }}/>
              </div>
              {heroSplit && <div className="rounded-md min-h-20" style={{ background: accent, opacity: 0.24 }}/>}
            </div>
            <div className="grid grid-cols-3 gap-2 px-3 py-3">
              {preset.previewSections.slice(1, 4).map((name,i)=>(
                <div key={name} className="rounded-md border border-black/10 p-2 space-y-1.5" style={{ background: i===1 ? accent+'12' : '#FFFFFF' }}>
                  <div className="h-2 w-3/4 rounded-sm" style={{ background: accent, opacity: 0.6 }}/>
                  <div className="h-1 w-full bg-black/10 rounded-full"/>
                  <div className="h-1 w-2/3 bg-black/10 rounded-full"/>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="sm:col-span-2">
          <div className="text-[11px] text-zinc-500 mb-1">Mobile schematic</div>
          <div className="max-w-36 mx-auto border-[3px] rounded-xl overflow-hidden" style={{ background: paper, borderColor: ink }}>
            <div className="p-2 border-b border-black/10 flex justify-between">
              <div className="h-1.5 w-10 rounded-full" style={{ background: ink }}/>
              <div className="h-1.5 w-3 rounded-full bg-black/20"/>
            </div>
            <div className="p-2.5 space-y-1.5">
              <div className="h-2.5 w-11/12 rounded-sm" style={{ background: ink }}/>
              <div className="h-1.5 w-9/12 rounded-sm bg-black/15"/>
              <div className="h-4 w-14 rounded-sm" style={{ background: accent }}/>
              <div className="mt-2 h-10 rounded-sm" style={{ background: accent, opacity: 0.18 }}/>
              <div className="h-5 border border-black/10 rounded-sm"/>
              <div className="h-5 border border-black/10 rounded-sm"/>
            </div>
          </div>
        </div>
      </div>
      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
        This is a schematic, not a rendered website. Actual page sections and imagery are controlled by LocalSites.pro.
        Preset v{preset.version}: {preset.theme.skin} / {preset.design.hero} / {preset.design.services}.
      </p>
    </section>
  );
}
