export type UiIconName =
  | 'play'
  | 'pending'
  | 'download'
  | 'pause'
  | 'close'
  | 'check'
  | 'retry'
  | 'chevronLeft'
  | 'chevronRight'
  | 'search'
  | 'grid'
  | 'upload'
  // Page icons for the bottom tab bars (MobileStudioShell, PlayKioskShell).
  | 'film'
  | 'board'
  | 'camera'
  | 'scissors'
  | 'hanger'
  | 'book'
  | 'page'
  | 'more'
  // The top bar's alerts.
  | 'bell'
  // The Cast step on the Film page's steps row (film-step-cards.ts).
  | 'person';

const common = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

export default function UiIcon({
  name,
  className = '',
  size = 14,
}: {
  name: UiIconName;
  className?: string;
  size?: number;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      aria-hidden
      className={`shrink-0 ${className}`.trim()}
      {...common}
    >
      {name === 'play' ? <path d="M5 3.5v9l8-4.5z" fill="currentColor" stroke="none" /> : null}
      {name === 'pending' ? (
        <>
          <circle cx="8" cy="8" r="5.25" />
          <path d="M8 5v3.25L10.25 10" />
        </>
      ) : null}
      {name === 'download' ? (
        <>
          <path d="M8 3v7.5" />
          <path d="M5.25 8.25 8 11l2.75-2.75" />
          <path d="M3.5 13h9" />
        </>
      ) : null}
      {name === 'pause' ? (
        <>
          <path d="M5.5 4v8" />
          <path d="M10.5 4v8" />
        </>
      ) : null}
      {name === 'close' ? (
        <>
          <path d="M4.5 4.5l7 7" />
          <path d="M11.5 4.5l-7 7" />
        </>
      ) : null}
      {name === 'check' ? <path d="M3.5 8.25 6.5 11l6-6.5" /> : null}
      {name === 'retry' ? (
        <>
          <path d="M3.75 8A4.25 4.25 0 0 1 11 4.6" />
          <path d="M11.25 2.75v2.75h-2.75" />
          <path d="M12.25 8A4.25 4.25 0 0 1 5 11.4" />
          <path d="M4.75 13.25V10.5H7.5" />
        </>
      ) : null}
      {name === 'chevronLeft' ? <path d="M10 3.5 5.5 8 10 12.5" /> : null}
      {name === 'chevronRight' ? <path d="M6 3.5 10.5 8 6 12.5" /> : null}
      {name === 'search' ? (
        <>
          <circle cx="7" cy="7" r="4.25" />
          <path d="m10.25 10.25 3 3" />
        </>
      ) : null}
      {name === 'upload' ? (
        <>
          <path d="M8 11V3.5" />
          <path d="M5.25 6.25 8 3.5l2.75 2.75" />
          <path d="M3.5 13h9" />
        </>
      ) : null}
      {name === 'grid' ? (
        <>
          <rect x="2.75" y="2.75" width="4" height="4" rx="1" />
          <rect x="9.25" y="2.75" width="4" height="4" rx="1" />
          <rect x="2.75" y="9.25" width="4" height="4" rx="1" />
          <rect x="9.25" y="9.25" width="4" height="4" rx="1" />
        </>
      ) : null}
      {name === 'film' ? (
        <>
          <rect x="2.75" y="2.75" width="10.5" height="10.5" rx="1.5" />
          <path d="M5.5 2.75v10.5" />
          <path d="M10.5 2.75v10.5" />
          <path d="M2.75 8h2.75" />
          <path d="M10.5 8h2.75" />
        </>
      ) : null}
      {name === 'board' ? (
        <>
          <rect x="1.75" y="4.75" width="3.5" height="6.5" rx="0.75" />
          <rect x="6.25" y="4.75" width="3.5" height="6.5" rx="0.75" />
          <rect x="10.75" y="4.75" width="3.5" height="6.5" rx="0.75" />
        </>
      ) : null}
      {name === 'camera' ? (
        <>
          <rect x="1.75" y="4.5" width="8.5" height="7" rx="1.5" />
          <path d="M10.25 7 14.25 5v6l-4-2" />
        </>
      ) : null}
      {name === 'scissors' ? (
        <>
          <circle cx="4.75" cy="11.25" r="1.75" />
          <circle cx="11.25" cy="11.25" r="1.75" />
          <path d="M5.9 9.9 11.5 2.75" />
          <path d="M10.1 9.9 4.5 2.75" />
        </>
      ) : null}
      {name === 'hanger' ? (
        <>
          <path d="M6.5 4.25A1.5 1.5 0 1 1 8 5.75V7" />
          <path d="M8 7 2.25 11.75h11.5z" />
        </>
      ) : null}
      {name === 'book' ? (
        <>
          <path d="M8 4.5C6.5 3.4 4.5 3 2.25 3.25v8.5c2.25-.25 4.25.15 5.75 1.25 1.5-1.1 3.5-1.5 5.75-1.25v-8.5C11.5 3 9.5 3.4 8 4.5z" />
          <path d="M8 4.5V13" />
        </>
      ) : null}
      {name === 'page' ? (
        <>
          <path d="M4 2.25h5.25L12 5v8.75H4z" />
          <path d="M9.25 2.25V5H12" />
          <path d="M6 8.25h4" />
          <path d="M6 10.75h4" />
        </>
      ) : null}
      {name === 'person' ? (
        <>
          <circle cx="8" cy="5.25" r="2.5" />
          <path d="M3 13.25c.5-2.6 2.6-4.25 5-4.25s4.5 1.65 5 4.25" />
        </>
      ) : null}
      {name === 'bell' ? (
        <>
          <path d="M3.5 11.25h9l-1.1-1.6V6.9a3.4 3.4 0 0 0-6.8 0v2.75z" />
          <path d="M6.75 13.5h2.5" />
        </>
      ) : null}
      {name === 'more' ? (
        <>
          <circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none" />
          <circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none" />
        </>
      ) : null}
    </svg>
  );
}
