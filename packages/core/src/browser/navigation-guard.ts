export type NavigationCheck = { allowed: true; url: string } | { allowed: false; reason: string };

/**
 * AI-chosen navigation must stay on the site under test: page content can steer the model
 * (prompt injection) toward local files, metadata endpoints, or excluded URLs like /logout.
 */
export function checkNavigation(
  target: string,
  currentUrl: string,
  isAllowed: (url: string) => boolean = () => true,
): NavigationCheck {
  let resolved: URL;
  try {
    resolved = new URL(target, currentUrl);
  } catch {
    return { allowed: false, reason: `invalid URL: ${target}` };
  }
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    return { allowed: false, reason: `scheme ${resolved.protocol} is not allowed` };
  }
  if (resolved.origin !== new URL(currentUrl).origin) {
    return { allowed: false, reason: `origin ${resolved.origin} is outside the site under test` };
  }
  const url = resolved.toString();
  if (!isAllowed(url)) return { allowed: false, reason: `${url} is excluded by the crawl rules` };
  return { allowed: true, url };
}
