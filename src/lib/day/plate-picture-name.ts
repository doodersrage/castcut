/** The file a plate reference names: a bare filename, or the `filename=` / last segment of a URL. */
export function platePictureName(ref: string | undefined): string {
  const value = ref?.trim() ?? '';
  if (!value) return '';
  if (/^(?:https?:|data:|blob:|\/)/i.test(value) || value.includes('?')) {
    if (/^(?:data|blob):/i.test(value)) return value.toLowerCase();
    try {
      const url = new URL(value, 'http://local');
      const named = url.searchParams.get('filename')?.trim();
      const leaf = named || url.pathname.split('/').pop() || '';
      return decodeURIComponent(leaf).toLowerCase();
    } catch {
      return value.toLowerCase();
    }
  }
  return (value.split(/[/\\]/).pop() ?? '').toLowerCase();
}
