import { GalleryMenuButton, GalleryMenuGroup } from '@/components/gallery/GalleryMenuPrimitives';
import type { GalleryCardMenuSectionProps } from '@/components/gallery/gallery-card-menu-types';
import { useGalleryExperimentToolsHidden } from '@/components/gallery/GalleryExperimentToolsContext';

export function GalleryLineageSection({
  hasDerivatives,
  onShowDerivatives,
  setMenuOpen,
}: GalleryCardMenuSectionProps) {
  // Film level, "Show experiment tools" off: no Lineage section.
  const experimentsHidden = useGalleryExperimentToolsHidden();
  if (experimentsHidden || !hasDerivatives || !onShowDerivatives) {
    return null;
  }

  return (
    <GalleryMenuGroup label="Lineage" collapsible>
      <GalleryMenuButton
        label="Show derivatives"
        onClick={() => {
          onShowDerivatives();
          setMenuOpen(false);
        }}
      />
    </GalleryMenuGroup>
  );
}
