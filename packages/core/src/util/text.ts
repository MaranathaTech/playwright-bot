export function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
}

/** Cuts text to at most `max` characters, marking the cut so the model knows content is missing. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const marker = '\n… [truncated]';
  return text.slice(0, Math.max(0, max - marker.length)) + marker;
}
