import type { ReactNode } from 'react';

/**
 * Line 5 (docs/ui-clickables.md): jump within the page. A "Jump to" row of grey text items that
 * start with "↓". Not chips and not blue: chips toggle, blue goes somewhere else.
 */
type JumpLinkProps = {
  /** Layout only. */
  className?: string;
  testId?: string;
  children: ReactNode;
} & (
  | {
      /** The id of the place on this page, without "#". */
      to: string;
      onClick?: never;
    }
  | {
      /** Use only when the target mounts after a state change (e.g. switching tabs first). */
      to?: never;
      onClick: () => void;
    }
);

export function JumpLink(props: JumpLinkProps) {
  const { className = '', testId, children } = props;
  const classes = `ui-jump-link ui-clickable ui-focus ui-hit ${className}`.trim();
  if ('onClick' in props && props.onClick) {
    return (
      <button
        type="button"
        onClick={props.onClick}
        data-testid={testId}
        data-clickable="jump"
        className={classes}
      >
        <span aria-hidden>↓ </span>
        {children}
      </button>
    );
  }
  return (
    <a href={`#${props.to}`} data-testid={testId} data-clickable="jump" className={classes}>
      <span aria-hidden>↓ </span>
      {children}
    </a>
  );
}

export function JumpRow({
  items,
  label = 'Jump to',
  className = '',
  testId,
}: {
  items: ReadonlyArray<{ id: string; label: ReactNode; testId?: string }>;
  label?: string;
  /** Layout only. */
  className?: string;
  testId?: string;
}) {
  return (
    <nav aria-label={label} data-testid={testId} className={`ui-jump-row ${className}`.trim()}>
      <span className="ui-jump-row-label" aria-hidden>
        {label}
      </span>
      {items.map(item => (
        <JumpLink key={item.id} to={item.id} testId={item.testId}>
          {item.label}
        </JumpLink>
      ))}
    </nav>
  );
}
