'use client';

import { useId, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { confirmLoss } from '@/components/ui/confirm-loss';
import type { LossQuestionInput } from '@/lib/app/loss-question';
import { loadToastPreferenceEnabled, pushAppToast } from '@/lib/app/toast';
import { undoNotice } from '@/lib/app/undo-notice';
import { ReasonTip } from './ReasonTip';
import { describedBy, isInert, swallowInertClick, swallowInertKey } from './inert';

/**
 * The button looks of the clickable rule (docs/ui-clickables.md), one per rule line. Each carries
 * the shared focus ring and phone hit area (line 10) and `disabledReason` (line 9). `className`
 * is for layout only (margin, width, flex, grid, position); scripts/check-clickables.mts rejects
 * colour, border, padding, size, weight and the like on them.
 *
 * There is no `disabled` prop: a control that can't apply right now says why (`disabledReason`),
 * and one that is working shows `loading`.
 */
export type ClickableProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'disabled' | 'className' | 'style' | 'children'
> & {
  /** Why it can't apply right now. Set: greyed in its look, focusable, the reason on hover/focus/tap. */
  disabledReason?: string | null;
  /** Working: a spinner, and the control is disabled until it finishes. */
  loading?: boolean;
  /** Something else on the page is working: disabled until it is done, no spinner. */
  busy?: boolean;
  loadingLabel?: string;
  /** Layout only (margin, width, flex, grid, position). */
  className?: string;
  testId?: string;
  ref?: Ref<HTMLButtonElement>;
};

type Look = 'primary' | 'secondary' | 'ghost' | 'overlay' | 'icon' | 'chip';

function LookButton({
  look,
  size = 'default',
  lookClassName = '',
  selected,
  disabledReason,
  loading = false,
  busy = false,
  loadingLabel,
  className = '',
  testId,
  onClick,
  onKeyDown,
  children,
  'aria-describedby': ariaDescribedBy,
  ...rest
}: ClickableProps & {
  look: Look;
  size?: 'default' | 'sm';
  /** The component's own extra look class (never from a caller). */
  lookClassName?: string;
  selected?: boolean;
  children: ReactNode;
}) {
  const reasonId = useId();
  const inert = isInert(disabledReason);
  const button = (
    <Button
      {...rest}
      variant={look}
      size={size}
      selected={selected}
      disabled={busy}
      loading={loading}
      loadingLabel={loadingLabel}
      data-testid={testId}
      data-clickable={look}
      aria-disabled={inert || undefined}
      aria-describedby={describedBy(ariaDescribedBy, inert && reasonId)}
      className={`ui-clickable ui-focus ui-hit ${lookClassName} ${inert ? '' : className}`
        .replace(/\s+/g, ' ')
        .trim()}
      onClick={event => {
        if (swallowInertClick(event, inert)) return;
        onClick?.(event);
      }}
      onKeyDown={event => {
        if (swallowInertKey(event, inert)) return;
        onKeyDown?.(event);
      }}
    >
      {children}
    </Button>
  );
  if (!inert) return button;
  return (
    <ReasonTip id={reasonId} reason={disabledReason as string} className={className}>
      {button}
    </ReasonTip>
  );
}

/** MainButton as a link: no click handler, busy or spinner (it only goes somewhere). */
type MainLinkProps = {
  href: string;
  size?: 'default' | 'sm';
  disabledReason?: string | null;
  testId?: string;
  title?: string;
  'aria-label'?: string;
  /** Layout only. */
  className?: string;
  children: ReactNode;
  onClick?: never;
  busy?: never;
  loading?: never;
};

/**
 * Line 2: the page's one main step (solid). Exactly one per page state; see one-main-action.
 * With `href` it is a link (leaving is the main step: "Open Cut →"); it still says why it can't
 * go (`disabledReason`), as NavLink does.
 */
export function MainButton(
  props:
    | (ClickableProps & { size?: 'default' | 'sm'; href?: undefined; children: ReactNode })
    | MainLinkProps
) {
  const reasonId = useId();
  if (props.href !== undefined) {
    const { href, size, disabledReason, testId, title, className = '', children } = props;
    const inert = isInert(disabledReason);
    const link = (
      <ButtonLink
        href={href}
        variant="primary"
        size={size}
        title={title}
        aria-label={props['aria-label']}
        aria-disabled={inert || undefined}
        aria-describedby={inert ? reasonId : undefined}
        data-testid={testId}
        data-clickable="primary"
        className={`ui-clickable ui-focus ui-hit ${inert ? '' : className}`.trim()}
        onClick={event => {
          swallowInertClick(event, inert);
        }}
        onKeyDown={event => {
          swallowInertKey(event, inert && event.key === 'Enter');
        }}
      >
        {children}
      </ButtonLink>
    );
    if (!inert) return link;
    return (
      <ReasonTip id={reasonId} reason={disabledReason as string} className={className}>
        {link}
      </ReasonTip>
    );
  }
  const { size, children, href: _href, ...rest } = props;
  void _href;
  return (
    <LookButton look="primary" size={size} {...rest}>
      {children}
    </LookButton>
  );
}

/** Line 3: the page's other steps (grey bordered). */
export function StepButton({
  size,
  children,
  ...props
}: ClickableProps & { size?: 'default' | 'sm'; children: ReactNode }) {
  return (
    <LookButton look="secondary" size={size} {...props}>
      {children}
    </LookButton>
  );
}

/**
 * A step that is the page's one solid button in some states and a grey bordered step in the
 * others (one-main-action picks `main` per state).
 */
export function StepOrMain({
  main,
  ...props
}: ClickableProps & { main: boolean; size?: 'default' | 'sm'; children: ReactNode }) {
  return main ? <MainButton {...props} /> : <StepButton {...props} />;
}

/**
 * Line 4: act on this card or row (blue text, no underline, fills on hover), inside the card.
 * `on="picture"` for a button over a picture, `on="text"` for a word inside a sentence (sized as the
 * text around it). With `icon`, an icon-only button whose
 * `aria-label` is `label`. Rarer card actions go in the card's "⋯" menu.
 */
export function CardAction({
  label,
  icon,
  on = 'card',
  children,
  ...props
}: ClickableProps & {
  /** The words (and the icon button's accessible name). */
  label: string;
  icon?: ReactNode;
  on?: 'card' | 'picture' | 'text';
  /** Shown instead of `label` (a count, a short form); `label` stays the name. */
  children?: ReactNode;
}) {
  if (icon) {
    return (
      <LookButton look="icon" aria-label={label} title={props.title ?? label} {...props}>
        {icon}
      </LookButton>
    );
  }
  const named = children !== undefined && children !== null ? { 'aria-label': label } : {};
  return (
    <LookButton
      look={on === 'picture' ? 'overlay' : 'ghost'}
      size="sm"
      lookClassName={on === 'text' ? 'ui-in-text' : ''}
      {...named}
      {...props}
    >
      {children ?? label}
    </LookButton>
  );
}

export type DangerDeps = {
  ask: (question: LossQuestionInput) => Promise<boolean>;
  noticesOn: () => boolean;
  undoNotice: (input: { text: string; undo: () => void }) => boolean;
  showError: (text: string) => void;
};

const DANGER_DEPS: DangerDeps = {
  ask: confirmLoss,
  noticesOn: loadToastPreferenceEnabled,
  undoNotice,
  showError: text => void pushAppToast({ text, tone: 'danger' }),
};

type DangerStep = DangerGuard & { onClick: () => unknown };

/**
 * DangerAction's click, testable: asks (`confirm`) or acts with Undo (`undo`; asks instead with
 * notices off, or when the notice can't show). A second click while one is running is ignored; a
 * failure shows as the danger notice.
 */
export function dangerRunner(deps: DangerDeps): (step: DangerStep) => Promise<void> {
  let pending = false;
  const go = async ({ onClick, confirm, undo }: DangerStep) => {
    if (undo) {
      if (!deps.noticesOn()) {
        if (!(await deps.ask(undo.ask))) return;
        await onClick();
        return;
      }
      await onClick();
      if (deps.undoNotice({ text: undo.text, undo: undo.undo })) return;
      // No notice to offer Undo from: put it back and ask instead.
      undo.undo();
      if (!(await deps.ask(undo.ask))) return;
      await onClick();
      return;
    }
    if (confirm && !(await deps.ask(confirm))) return;
    await onClick();
  };
  return async step => {
    if (pending) return;
    pending = true;
    try {
      await go(step);
    } catch (error) {
      deps.showError(
        error instanceof Error && error.message ? error.message : 'Something went wrong.'
      );
    } finally {
      pending = false;
    }
  };
}

type DangerGuard =
  /** Can't be put back: ask first, naming what is lost and how many. `null`: nothing is lost, so it acts at once. */
  | { confirm: LossQuestionInput | null; undo?: never }
  /**
   * Can be put back: act at once, then an Undo notice. `ask` is the question used instead when
   * notices are off.
   */
  | {
      confirm?: never;
      undo: { text: string; undo: () => void; ask: LossQuestionInput };
    };

/**
 * Line 6: delete or lose work (red text). Never solid, never blue. It always asks first
 * (`confirm`, through confirmLoss) or offers Undo (`undo`): the types refuse one with neither.
 * On a card it goes in the card's "⋯" menu instead. The confirm dialog's own red button is
 * ConfirmDialog's.
 */
export function DangerAction({
  onClick,
  confirm,
  undo,
  children,
  ...props
}: Omit<ClickableProps, 'onClick'> &
  DangerGuard & {
    onClick: () => unknown;
    children: ReactNode;
  }) {
  const [runner] = useState(() => dangerRunner(DANGER_DEPS));
  const run = () => runner({ onClick, confirm, undo } as DangerStep);
  return (
    <LookButton
      look="ghost"
      size="sm"
      lookClassName="ui-danger-action"
      onClick={() => void run()}
      {...props}
    >
      {children}
    </LookButton>
  );
}

/** Line 7: toggle or filter (a bordered pill that fills when on). Never navigates or jumps. */
export function ToggleChip({
  selected,
  onChange,
  children,
  ...props
}: Omit<ClickableProps, 'onClick'> & {
  selected: boolean;
  onChange: (next: boolean) => void;
  children: ReactNode;
}) {
  return (
    <LookButton
      look="chip"
      lookClassName="ui-toggle-chip"
      selected={selected}
      aria-pressed={selected}
      onClick={() => onChange(!selected)}
      {...props}
    >
      {children}
    </LookButton>
  );
}
