import { getSiteUrl } from "~/lib/seo";

const HOME_ALTERNATES: Record<string, string> = { en: "/", es: "/es", "x-default": "/" };

const PAGES: { path: string; alternates?: Record<string, string> }[] = [
  { path: "/", alternates: HOME_ALTERNATES },
  { path: "/es", alternates: HOME_ALTERNATES },
  { path: "/privacy" },
  { path: "/terms" },
];

export function loader() {
  const siteUrl = getSiteUrl();

  const urls = PAGES.map(({ path, alternates }) => {
    const links = Object.entries(alternates ?? {})
      .map(([lang, href]) => `\n    <xhtml:link rel="alternate" hreflang="${lang}" href="${siteUrl}${href}"/>`)
      .join("");
    return `  <url>\n    <loc>${siteUrl}${path}</loc>${links}\n  </url>`;
  }).join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls}
</urlset>
`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
