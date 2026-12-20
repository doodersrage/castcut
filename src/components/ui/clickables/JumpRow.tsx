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
      /** Optional hook fired when following the anchor (e.g. to expand a collapsed section). */
      onJump?: () => void;
      onClick?: never;
    }
  | {
      /** Use only when the target mounts after a state change (e.g. switching tabs first). */
      to?: never;
      onJump?: never;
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
    <a
      href={`#${props.to}`}
      onClick={props.onJump}
      data-testid={testId}
      data-clickable="jump"
      className={classes}
    >
      <span aria-hidden>↓ </span>
      {children}
    </a>
  );
}

export function JumpRow({
  items,
  label = 'Jump to',
  onJump,
  className = '',
  testId,
}: {
  items: ReadonlyArray<{ id: string; label: ReactNode; testId?: string }>;
  label?: string;
  /** Optional hook fired when an item is clicked (e.g. to expand a collapsed target section). */
  onJump?: (id: string) => void;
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
        <JumpLink
          key={item.id}
          to={item.id}
          testId={item.testId}
          onJump={onJump ? () => onJump(item.id) : undefined}
        >
          {item.label}
        </JumpLink>
      ))}
    </nav>
  );
}
