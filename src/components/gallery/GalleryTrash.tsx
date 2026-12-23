'use client';

import { TrashRecentlyDeleted, useTrash } from '@/components/trash/TrashRecentlyDeleted';
import { pushAppToast } from '@/lib/app/toast';
import { restoreGalleryTrashItem } from '@/lib/gallery/trash-restore';
import { GalleryFullError } from '@/lib/gallery/trash-undo';

/** Gallery entries deleted in the last 14 days, each with Restore (M10 T2). */
export default function GalleryTrash() {
  const items = useTrash().filter(item => item.kind === 'gallery-entry');
  return (
    <TrashRecentlyDeleted
      items={items}
      what="renders"
      testId="gallery-trash"
      onRestore={async item => {
        const failed = 'That render could not be put back.';
        const said = await restoreGalleryTrashItem(item.id).then(
          restored => (restored ? null : failed),
          (error: unknown) => (error instanceof GalleryFullError ? error.message : failed)
        );
        if (said) pushAppToast({ text: said, tone: 'danger' });
      }}
    />
  );
}
