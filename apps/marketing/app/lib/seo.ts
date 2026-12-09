import type { MetaDescriptor } from "react-router";

export const SITE_NAME = "SecretLobby";
export const DEFAULT_SITE_URL = "https://secretlobby.co";
export const OG_IMAGE_PATH = "/og-image.png";
export const INSTAGRAM_URL = "https://instagram.com/secretlobbymusic";

/** Public origin of the marketing site, without a trailing slash. Server-only. */
export function getSiteUrl(): string {
  return (process.env.SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, "");
}

/** Read the site URL the root loader exposed, from inside a route's meta(). */
export function siteUrlFromMatches(matches: ReadonlyArray<{ id: string; data?: unknown } | undefined>): string {
  const root = matches.find((m) => m?.id === "root")?.data as { siteUrl?: string } | undefined;
  return root?.siteUrl ?? DEFAULT_SITE_URL;
}

const OG_LOCALES: Record<string, string> = { en: "en_US", es: "es_ES" };

interface PageMetaOptions {
  siteUrl: string;
  /** Path of this page, e.g. "/" or "/privacy". */
  path: string;
  title: string;
  description: string;
  locale?: string;
  /** hreflang → path, rendered as <link rel="alternate">. */
  alternates?: Record<string, string>;
}

export function pageMeta({ siteUrl, path, title, description, locale = "en", alternates }: PageMetaOptions): MetaDescriptor[] {
  const url = `${siteUrl}${path}`;
  const image = `${siteUrl}${OG_IMAGE_PATH}`;
  const ogLocale = OG_LOCALES[locale] ?? OG_LOCALES.en;

  return [
    { title },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    ...Object.entries(alternates ?? {}).map(([hreflang, href]) => ({
      tagName: "link",
      rel: "alternate",
      hrefLang: hreflang,
      href: `${siteUrl}${href}`,
    })),
    { property: "og:type", content: "website" },
    { property: "og:site_name", content: SITE_NAME },
    { property: "og:title", content: title },
    { property: "og:description", content: description },
    { property: "og:url", content: url },
    { property: "og:locale", content: ogLocale },
    ...Object.values(OG_LOCALES)
      .filter((l) => alternates && l !== ogLocale)
      .map((l) => ({ property: "og:locale:alternate", content: l })),
    { property: "og:image", content: image },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { property: "og:image:alt", content: SITE_NAME },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description },
    { name: "twitter:image", content: image },
  ];
}
