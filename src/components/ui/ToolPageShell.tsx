import type { ReactNode } from 'react';
import { memo } from 'react';
import BrandBars from '@/components/BrandBars';
import { ToolSectionHeading } from '@/components/ui/ToolSectionHeading';
import { type ToolAccent } from '@/lib/app/tool-theme';

export type ToolPageWidth = 'default' | 'wide' | 'full';
export type ToolSectionVariant = 'primary' | 'secondary';

const widthClasses: Record<ToolPageWidth, string> = {
  default: 'max-w-5xl',
  wide: 'max-w-6xl',
  full: 'max-w-7xl',
};

const sectionSurfaceClasses: Record<ToolSectionVariant, string> = {
  primary: 'ui-card',
  secondary: 'ui-meta-panel shadow-none',
};

export const ToolBadge = memo(function ToolBadge({
  accent: _accent = 'brand',
  children,
}: {
  accent?: ToolAccent;
  children: ReactNode;
}) {
  void _accent;
  return (
    <div className="type-overline inline-flex max-w-full items-center gap-2 text-[var(--text-muted)]">
      <BrandBars />
      <span className="truncate">{children}</span>
    </div>
  );
});

export const ToolPageHeader = memo(function ToolPageHeader({
  badge,
  title,
  description,
  actions,
}: {
  badge?: ReactNode;
  title: string;
  description?: ReactNode;
  /** Optional controls aligned with the badge row (e.g. Engine toggle). */
  actions?: ReactNode;
}) {
  return (
    <header className="ui-tool-header">
      {badge ? (
        <div className="ui-tool-header-top">
          <div className="ui-tool-header-badge">{badge}</div>
          {actions ? <div className="ui-tool-header-actions">{actions}</div> : null}
        </div>
      ) : null}
      {/* No overline (every Film page): the Engine and Cast chips share the title's row — a row of
          their own above it put the page's content a line lower on every page (2026-11-04). */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div className="ui-tool-header-row min-w-0">
          <h1 className="type-display min-w-0">{title}</h1>
          {description ? (
            typeof description === 'string' ? (
              <p className="ui-tool-header-desc" title={description}>
                <span className="line-clamp-1">{description}</span>
              </p>
            ) : (
              <div className="ui-tool-header-desc">
                <div className="line-clamp-1">{description}</div>
              </div>
            )
          ) : null}
        </div>
        {!badge && actions ? <div className="ui-tool-header-actions">{actions}</div> : null}
      </div>
    </header>
  );
});

export function ToolMetaPanel({
  children,
  className = '',
  title,
}: {
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <div className={`ui-meta-panel ${className}`.trim()}>
      {title ? <h3 className="type-heading mb-4">{title}</h3> : null}
      <div className="ui-block-group">{children}</div>
    </div>
  );
}

export function ToolContentPanel({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`ui-content-panel ${className}`.trim()}>{children}</div>;
}

export function ToolBlockGroup({
  children,
  title,
  className = '',
}: {
  children: ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <section className={`ui-block-group ${className}`.trim()}>
      {title ? <h3 className="type-heading">{title}</h3> : null}
      {children}
    </section>
  );
}

export const ToolSection = memo(function ToolSection({
  children,
  className = '',
  padded = true,
  title,
  description,
  variant = 'primary',
  id,
  'data-testid': testId,
  'aria-label': ariaLabel,
  'data-sticky-bottom': stickyBottom,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
  title?: string;
  description?: string;
  variant?: ToolSectionVariant;
  id?: string;
  'data-testid'?: string;
  /** Names a section shown without a title. */
  'aria-label'?: string;
  /** Kept at the bottom of the screen: the page leaves room for it when scrolling to focus. */
  'data-sticky-bottom'?: string | boolean;
}) {
  return (
    <section
      id={id}
      data-testid={testId}
      aria-label={ariaLabel}
      data-sticky-bottom={stickyBottom}
      className={`${id ? 'scroll-mt-28 ' : ''}${sectionSurfaceClasses[variant]} ${padded ? 'p-[var(--card-padding)] sm:p-[var(--card-padding-lg)]' : ''} ${className}`.trim()}
    >
      {title ? (
        <ToolSectionHeading
          title={title}
          description={description}
          titleClassName={variant === 'primary' ? 'type-title' : 'type-heading'}
        />
      ) : null}
      <div className="ui-block-group">{children}</div>
    </section>
  );
});

export { CollapsibleSection } from '@/components/ui/CollapsibleSection';

export function ActionButtonBar({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`grid gap-3 sm:grid-cols-2 xl:grid-cols-3 ${className}`.trim()}>{children}</div>
  );
}

export function ToolActionRow({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`flex flex-wrap gap-2 ${className}`.trim()}>{children}</div>;
}

export function StatCard({
  label,
  value,
  detail,
  valueClassName = '',
}: {
  label: string;
  value: string;
  detail?: string;
  valueClassName?: string;
}) {
  return (
    <div className="ui-stat-card">
      <p className="ui-stat-card-label">{label}</p>
      {/* A stat is a number — long text values ("model-a 45% · model-b 62%") drop to body
          size instead of wrapping in headline type. */}
      <p
        className={`ui-stat-card-value ${value.length > 18 ? '!text-sm !leading-snug' : ''} ${valueClassName}`.trim()}
      >
        {value}
      </p>
      {detail ? <p className="type-caption mt-1">{detail}</p> : null}
    </div>
  );
}

export function HealthCard({
  title,
  ok,
  detail,
}: {
  title: string;
  /** 'off': turned off on purpose (grey dot, not a red error). */
  ok: boolean | 'off';
  detail: string;
}) {
  return (
    <div className="ui-health-card">
      <div className="ui-health-card-title">
        <span
          className="ui-health-dot"
          data-status={ok === 'off' ? 'off' : ok ? 'ok' : 'error'}
          aria-hidden
        />
        {title}
      </div>
      <p className="type-caption mt-2 break-all">{detail || '—'}</p>
    </div>
  );
}

export function CodeBlock({
  children,
  className = '',
}: {
  children: ReactNode;
  className?: string;
}) {
  return <pre className={`ui-code-block ${className}`.trim()}>{children}</pre>;
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  wrap = false,
  'aria-label': ariaLabel,
}: {
  value: T;
  onChange: (value: T) => void;
  /** Wrap onto a second line instead of scrolling (a narrow panel with many tabs: Cut). */
  wrap?: boolean;
  options: ReadonlyArray<{
    value: T;
    label: string;
    tone?: 'default' | 'danger';
    testId?: string;
  }>;
  'aria-label'?: string;
}) {
  return (
    <div
      className={wrap ? 'ui-segmented ui-segmented-wrap' : 'ui-segmented'}
      role="tablist"
      aria-label={ariaLabel}
    >
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          data-active={value === option.value ? 'true' : 'false'}
          data-tone={option.tone}
          data-testid={option.testId}
          className="ui-segmented-item"
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export const actionButtonClassName = 'ui-btn-secondary ui-btn-full';

export const ToolPageShell = memo(function ToolPageShell({
  children,
  width = 'default',
  className = '',
}: {
  children: ReactNode;
  width?: ToolPageWidth;
  className?: string;
}) {
  return (
    <div
      // Bottom padding clears the floating Engine pill (~4rem) so the last row isn't under it.
      className={`page-enter mx-auto flex w-full flex-col gap-[var(--section-gap)] px-[var(--page-gutter)] pt-5 pb-28 sm:pt-6 md:pb-24 lg:pt-6 ${widthClasses[width]} ${className}`.trim()}
    >
      {children}
    </div>
  );
});

export { ToolLayout } from '@/components/ui/ToolLayout';

export { accentButtonClass, accentFocusClass, accentRingClass } from '@/lib/app/tool-theme';

/** @deprecated Use ROUTE_TINT_CLASSES */
export { ROUTE_TINT_CLASSES as ROUTE_TINT_CLASSES } from '@/lib/app/tool-theme';
