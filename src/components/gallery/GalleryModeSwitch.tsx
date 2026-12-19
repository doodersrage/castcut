'use client';

import { Tabs } from '@/components/ui/clickables';
import { setGalleryManageMode, useGalleryManageMode } from '@/lib/gallery/manage-mode';

export default function GalleryModeSwitch() {
  const manage = useGalleryManageMode();
  return (
    <Tabs
      aria-label="Gallery mode"
      value={manage ? 'manage' : 'browse'}
      onChange={value => setGalleryManageMode(value === 'manage')}
      options={[
        { value: 'browse', label: 'Browse' },
        { value: 'manage', label: 'Manage' },
      ]}
    />
  );
}
