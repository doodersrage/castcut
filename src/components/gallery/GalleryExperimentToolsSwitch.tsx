'use client';

/**
 * "Show experiment tools" at Film level (Gallery item 7): off by default, a view preference on
 * this device. On, the Gallery shows its experiment tools (Compare's tournament and Mutate,
 * experiment groups, seed sweeps and grids, A/B exports, the ⋯ menu's Studio tools) as Studio
 * does. Not shown in Studio, which always shows them.
 */
export function GalleryExperimentToolsSwitch({
  show,
  onChange,
}: {
  show: boolean;
  onChange: (show: boolean) => void;
}) {
  return (
    <div className="flex justify-end px-1">
      <label
        className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]"
        title="Compare's tournament and Mutate, experiment groups, seed sweeps and grids, A/B exports, and the Studio tools in each picture's ⋯ menu"
      >
        <input
          type="checkbox"
          checked={show}
          onChange={event => onChange(event.target.checked)}
          data-testid="gallery-show-experiment-tools"
          className="h-3.5 w-3.5 rounded border-[var(--border-default)] bg-[var(--bg-base)] accent-[var(--accent)]"
        />
        Show experiment tools
      </label>
    </div>
  );
}
