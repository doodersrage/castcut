/** The name an imported file has in its Gallery entry (the page writes it, the server compares by it). */
export function sanitizeGalleryUploadFilename(name: string): string {
  const base = name.trim().split(/[/\\]/).pop() || 'upload.png';
  const cleaned = base
    .replace(/[^\w.\- ()[\]]+/g, '_')
    .slice(0, 180)
    .trim();
  return cleaned || 'upload.png';
}
