/** Include/exclude regex rules shared by the crawler, journey planning, and AI navigation. */
export function createUrlFilter(include: string[] = [], exclude: string[] = []): (url: string) => boolean {
  const includePatterns = include.map((p) => new RegExp(p));
  const excludePatterns = exclude.map((p) => new RegExp(p));
  return (url) =>
    (includePatterns.length === 0 || includePatterns.some((p) => p.test(url)))
    && !excludePatterns.some((p) => p.test(url));
}
