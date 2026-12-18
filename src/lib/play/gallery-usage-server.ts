import 'server-only';

/**
 * The film's places, registered with the Gallery's server lookup (gallery/usage-server.ts).
 * Imported by the Play route /api/gallery/usage; the Gallery never imports it.
 */
import { registerGalleryUsageSource } from '../gallery/usage-server';
import { playGalleryUseRecords } from './gallery-usage';

registerGalleryUsageSource('play', playGalleryUseRecords);

export { galleryUsageForUser, galleryUseRecordsForUser } from '../gallery/usage-server';
