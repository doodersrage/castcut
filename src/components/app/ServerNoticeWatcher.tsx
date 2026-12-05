'use client';

import { useEffect } from 'react';
import { pushNotification } from '@/lib/app/notification-center';
import {
  fetchServerNotices,
  markServerNoticeSaid,
  noticesToSay,
  wasServerNoticeSaid,
  writeNoticeCursor,
} from '@/lib/app/server-notices-client';
import { loadTrackedClipJobs } from '@/lib/clip/clip-jobs-tracker';

/** How often a page asks for new notices (and whenever it is shown again). */
const ASK_EVERY_MS = 20_000;

/**
 * "Done" notices from the server (stage 1, jobs): every page asks the server what ended since it
 * last asked — a clip job, Make longer, a Cut film kept on its Cast, a render in Cut's queue — and
 * says each in the notification centre, and on the desktop when the tab is hidden. An end that
 * happened with no page open is said the next time one is. Said once per device.
 */
export default function ServerNoticeWatcher() {
  useEffect(() => {
    let stopped = false;
    let asking = false;
    const ask = async () => {
      if (asking || stopped) return;
      asking = true;
      try {
        const answer = await fetchServerNotices();
        if (!answer || stopped) return;
        const tracked = new Set(loadTrackedClipJobs().map(entry => entry.jobId));
        for (const notice of noticesToSay(answer.notices, wasServerNoticeSaid, tracked)) {
          markServerNoticeSaid(notice.key);
          pushNotification({
            kind: 'job',
            title: notice.title,
            ...(notice.body ? { body: notice.body } : {}),
            ...(notice.href ? { href: notice.href } : {}),
            desktop: true,
          });
        }
        writeNoticeCursor(answer.seq);
      } finally {
        asking = false;
      }
    };
    void ask();
    const timer = window.setInterval(() => void ask(), ASK_EVERY_MS);
    const onShown = () => {
      if (document.visibilityState === 'visible') void ask();
    };
    document.addEventListener('visibilitychange', onShown);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onShown);
    };
  }, []);
  return null;
}
