'use client';

import { UI_LABELS } from '@/lib/app/ui-labels';
import { useEffect, useState } from 'react';
import { scheduleAfterCommit } from '@/lib/batch/schedule-after-commit';
import { wantsGetModels } from '@/lib/app/setting-links';
import { SegmentedControl } from '@/components/ui/ToolPageShell';
import { useComfyModelAssets } from '@/components/settings/comfy-model-assets/useComfyModelAssets';
import ModelDownloadsView from './ModelDownloadsView';
import ModelFilesView from './ModelFilesView';

type Tab = 'disk' | 'get';

/** Settings → Models: what's on disk (size, use, delete) and what to download, per engine. */
export default function ModelsManager({
  onStatus,
  onInstalled,
}: {
  onStatus?: (message: string) => void;
  onInstalled?: () => void;
}) {
  const [tab, setTab] = useState<Tab>('disk');
  // A note's "… → Get models" link (NoteText, ?models=get): open on the download view.
  useEffect(() => {
    if (wantsGetModels(window.location.search)) scheduleAfterCommit(() => setTab('get'));
  }, []);
  const vm = useComfyModelAssets({ onStatus, onInstalled });
  const active = vm.activeQueueCount;
  return (
    <div className="space-y-3">
      <SegmentedControl<Tab>
        aria-label="Models view"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'disk', label: 'On disk' },
          {
            value: 'get',
            label: active ? `${UI_LABELS.getModels} (${active} downloading)` : UI_LABELS.getModels,
          },
        ]}
      />
      {tab === 'disk' ? (
        <ModelFilesView
          catalogRows={vm.rows}
          onStatus={onStatus}
          onChanged={() => void vm.load(true)}
        />
      ) : (
        <ModelDownloadsView vm={vm} />
      )}
    </div>
  );
}
