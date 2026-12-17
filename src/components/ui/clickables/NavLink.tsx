'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useState, type ReactNode } from 'react';
import { ReasonTip } from './ReasonTip';
import { isInert, swallowInertClick, swallowInertKey } from './inert';

/**
 * Line 1 (docs/ui-clickables.md): go to another page. Blue underlined text ending in "→" (added
 * here when the words don't already end in one). A real link, so a new tab and middle-click work.
 *
 * `before` runs a step first (save the Cast, write the short) and returns false to stay on the
 * page, which then shows its own error. A plain left click waits for it, then goes; a click
 * that opens a new tab or window runs it without waiting.
 *
 * `go` is for a handler that checks, saves and navigates by itself (Short's "Story →"): a plain
 * left click runs it instead of following `href`; a new-tab click follows `href` as it is.
 *
 * When leaving is the page's main step, that step is the page's MainButton instead.
 */
export function NavLink({
  href,
  before,
  go,
  replace,
  disabledReason,
  className = '',
  testId,
  title,
  children,
  'aria-label': ariaLabel,
}: {
  href: string;
  before?: () => boolean | Promise<boolean>;
  go?: () => void;
  replace?: boolean;
  disabledReason?: string | null;
  /** Layout only (margin, width, flex, grid). */
  className?: string;
  testId?: string;
  /** What it opens, on hover. */
  title?: string;
  children: ReactNode;
  'aria-label'?: string;
}) {
  const router = useRouter();
  const reasonId = useId();
  const [going, setGoing] = useState(false);
  const inert = isInert(disabledReason);
  const endsWithArrow = typeof children === 'string' && /→\s*$/.test(children);
  const link = (
    <Link
      href={href}
      replace={replace}
      data-testid={testId}
      data-clickable="link"
      aria-label={ariaLabel}
      title={title}
      aria-disabled={inert || undefined}
      aria-busy={going || undefined}
      aria-describedby={inert ? reasonId : undefined}
      className={`ui-text-link ui-clickable ui-focus ui-hit ${inert ? '' : className}`.trim()}
      onKeyDown={event => {
        swallowInertKey(event, inert && event.key === 'Enter');
      }}
      onClick={event => {
        if (swallowInertClick(event, inert)) return;
        const newTab = event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0;
        if (go) {
          if (newTab) return;
          event.preventDefault();
          go();
          return;
        }
        if (!before) return;
        if (newTab) {
          void before();
          return;
        }
        event.preventDefault();
        if (going) return;
        setGoing(true);
        void Promise.resolve(before())
          .then(ok => {
            if (!ok) return;
            if (replace) router.replace(href);
            else router.push(href);
          })
          .finally(() => setGoing(false));
      }}
    >
      {/* inline-block: the underline stays one clean line under the words, not under the arrow. */}
      {endsWithArrow ? (
        // A "→" typed into the text: in the same kind of span, its space with it, so the text
        // (textContent) stays exactly as written.
        <>
          {(children as string).replace(/\s*→\s*$/, '')}
          <span className="inline-block whitespace-pre" data-nav-arrow>
            {' →'}
          </span>
        </>
      ) : (
        <>
          {children}
          <span aria-hidden className="ml-1 inline-block" data-nav-arrow>
            →
          </span>
        </>
      )}
    </Link>
  );
  if (!inert) return link;
  return (
    <ReasonTip id={reasonId} reason={disabledReason as string} className={className}>
      {link}
    </ReasonTip>
  );
}
