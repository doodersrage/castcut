/**
 * The base of the clickable looks. Pages use the components in `@/components/ui/clickables`
 * (one per line of the clickable rule, docs/ui-clickables.md), not <Button variant=…> directly;
 * scripts/check-clickables.mts counts what still does.
 */
import Link from 'next/link';
import type { ButtonHTMLAttributes, ComponentProps, HTMLAttributes, ReactNode, Ref } from 'react';

type ButtonVariant =
  | 'primary'
  /**
   * Neutral filled (the text colour as fill): a control that must read as pressed-in-place, such
   * as a player's Play, without taking the page's one accent `primary`.
   */
  | 'filled'
  | 'secondary'
  | 'ghost'
  | 'danger'
  | 'info'
  | 'accent-outline'
  /** Inline underlined action in running text ("Clear", "Show all"). */
  | 'link'
  /** Small rounded toggle / filter; aria-pressed or data-active shows it on. */
  | 'pill'
  /** Tiny action over a picture (gallery card hover row); see `tone`. */
  | 'overlay'
  /** 32 px square icon-only button (↑ ↓ ✕); give it an aria-label. */
  | 'icon'
  /** Muted text action ("Clear", "Reset", "Use these"); size, underline and padding from className. */
  | 'quiet'
  /** Small tinted chip action; colours from `tone` (accent by default), shape and size from className. */
  | 'tint'
  /**
   * No chrome of its own: a picture you click to open, a full-bleed hit area over media, a
   * backdrop, a selectable picture tile, or a look kept in its own CSS class (a menu star, a sheet's
   * Done). className carries the whole look; children are not wrapped.
   */
  | 'plain'
  /**
   * Neutral bordered action ("Export backup", "Restore pictures"): 1 px border, primary text, a
   * stronger border on hover. `tone` accent | danger tints border and text. Shape, padding and
   * size from className.
   */
  | 'outline'
  /**
   * Bordered toggle / filter chip; `selected` shows it on (accent border, fill and text). Off: a
   * subtle border and muted text that brighten on hover. Shape, padding and size from className.
   */
  | 'chip'
  /** Text action that underlines on hover ("Show all", "Retry"); colour from className or inherited. */
  | 'underline'
  /** Destructive text action with no chrome ("Remove", "Revoke"): danger-coloured text. */
  | 'danger-text'
  /** Full-width list row / menu entry: left-aligned, hover fill. Layout from className. */
  | 'row';
type ButtonSize = 'default' | 'sm';
/**
 * Colour of an `overlay`, `tint` or `outline` button (`strong` is overlay-only, `info` tint-only;
 * outline takes `accent` and `danger`).
 */
type ButtonTone = 'default' | 'strong' | 'success' | 'warning' | 'accent' | 'info' | 'danger';

type LoadingProps = {
  loading?: boolean;
  loadingLabel?: string;
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  LoadingProps & {
    variant?: ButtonVariant;
    size?: ButtonSize;
    /** Colour of an `overlay`, `tint` or `outline` button (ignored by the other variants). */
    tone?: ButtonTone;
    /** A `chip` (or `pill`) that is on: sets data-active, which those variants style. */
    selected?: boolean;
    fullWidth?: boolean;
    children?: ReactNode;
    /** React 19: a ref is a plain prop, passed through to the <button>. */
    ref?: Ref<HTMLButtonElement>;
  };

const variantClasses: Record<ButtonVariant, string> = {
  primary: 'ui-btn-primary',
  filled: 'ui-btn-filled',
  secondary: 'ui-btn-secondary',
  ghost: 'ui-btn-ghost',
  danger: 'ui-btn-danger',
  info: 'ui-btn-info',
  'accent-outline': 'ui-btn-accent-outline',
  link: 'ui-text-link',
  pill: 'ui-btn-pill',
  overlay: 'ui-btn-overlay',
  icon: 'ui-btn-icon',
  quiet: 'ui-btn-quiet',
  tint: 'ui-btn-tint',
  plain: 'ui-btn-plain',
  outline: 'ui-btn-outline',
  chip: 'ui-btn-chip',
  underline: 'ui-btn-underline',
  'danger-text': 'ui-btn-danger-text',
  row: 'ui-btn-row',
};

/** Variants whose children render as given (no label <span>), so a flex / grid className lays them out. */
const UNWRAPPED_VARIANTS = new Set<ButtonVariant>([
  'quiet',
  'tint',
  'plain',
  'outline',
  'chip',
  'underline',
  'danger-text',
  'row',
]);

/** The small variants carry their own size (and sit in the components layer, so utilities win). */
const SIZED_VARIANTS = new Set<ButtonVariant>([
  'primary',
  'filled',
  'secondary',
  'ghost',
  'danger',
  'info',
  'accent-outline',
]);

function buttonClassName({
  variant = 'secondary',
  size = 'default',
  fullWidth = false,
  className = '',
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
  className?: string;
}) {
  const sizeClass = size === 'sm' && SIZED_VARIANTS.has(variant) ? 'ui-btn-sm' : '';
  return `${variantClasses[variant]} ${sizeClass} ${fullWidth ? 'ui-btn-full' : ''} ${className}`.trim();
}

function ButtonContent({
  loading,
  loadingLabel,
  children,
}: {
  loading?: boolean;
  loadingLabel?: string;
  children: ReactNode;
}) {
  return (
    <>
      {loading ? <span className="ui-spinner ui-spinner-sm" aria-hidden /> : null}
      <span className={loading ? 'opacity-90' : undefined}>{children}</span>
      {loading && loadingLabel ? <span className="sr-only">{loadingLabel}</span> : null}
    </>
  );
}

export function Spinner({
  size = 'md',
  className = '',
}: {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const sizeClass = size === 'sm' ? 'ui-spinner-sm' : size === 'lg' ? 'ui-spinner-lg' : '';
  return (
    <span
      className={`ui-spinner ${sizeClass} ${className}`.trim()}
      role="status"
      aria-label="Loading"
    />
  );
}

export function Skeleton({ className = '', ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`ui-skeleton ${className}`.trim()} {...props} />;
}

export function Button({
  variant = 'secondary',
  size = 'default',
  tone,
  selected,
  fullWidth = false,
  loading = false,
  loadingLabel,
  className = '',
  children,
  disabled,
  ...props
}: ButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-tone={tone && tone !== 'default' ? tone : undefined}
      data-active={selected ? 'true' : undefined}
      className={buttonClassName({ variant, size, fullWidth, className })}
      {...props}
    >
      {UNWRAPPED_VARIANTS.has(variant) && !loading ? (
        children
      ) : (
        <ButtonContent loading={loading} loadingLabel={loadingLabel}>
          {children}
        </ButtonContent>
      )}
    </button>
  );
}

type ButtonLinkProps = Omit<ComponentProps<typeof Link>, 'className' | 'children'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children: ReactNode;
};

export function ButtonLink({
  variant = 'secondary',
  size = 'default',
  className = '',
  children,
  ...props
}: ButtonLinkProps) {
  return (
    <Link className={buttonClassName({ variant, size, className })} {...props}>
      {children}
    </Link>
  );
}

export function PrimaryButton({
  accentClassName = 'ui-btn-primary',
  className = '',
  loading = false,
  loadingLabel,
  children,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> &
  LoadingProps & {
    accentClassName?: string;
    children: ReactNode;
  }) {
  const isDisabled = Boolean(disabled) || Boolean(loading);
  return (
    <button
      type="button"
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={`${accentClassName} ${className}`.trim()}
      suppressHydrationWarning
      {...props}
    >
      <ButtonContent loading={loading} loadingLabel={loadingLabel}>
        {children}
      </ButtonContent>
    </button>
  );
}
