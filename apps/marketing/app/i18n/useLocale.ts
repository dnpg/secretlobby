import { type Locale, defaultLocale, locales } from "./translations";

export function getLocaleFromUrl(pathname: string): Locale {
  // Check if URL starts with a locale prefix
  for (const loc of locales) {
    if (pathname === `/${loc}` || pathname.startsWith(`/${loc}/`)) {
      return loc;
    }
  }
  return defaultLocale;
}
