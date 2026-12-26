/** Whether this browser is a Chromium: Chrome, Chromium, Helium, Edge. */
export const isChromiumEngine = (
  nav: Pick<Navigator, 'userAgent' | 'vendor'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined,
  win: Record<string, unknown> | undefined = typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : undefined,
): boolean =>
  Boolean(
    nav && (/\b(?:Headless)?Chrom(?:e|ium)\//i.test(nav.userAgent) || nav.vendor === 'Google Inc.')
    || (win && 'chrome' in win),
  )
