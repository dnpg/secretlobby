import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useLoaderData,
  useRouteLoaderData,
} from "react-router";

import type { Route } from "./+types/root";
import "./app.css";
import { prisma } from "@secretlobby/db";
import { getPublicUrl } from "@secretlobby/storage";
import { CookieConsent } from "./components/CookieConsent";
import { getSiteUrl } from "./lib/seo";

const GA_ID_RE = /^G[T]?-[A-Z0-9]+$/i;
const GTM_ID_RE = /^GTM-[A-Z0-9]+$/i;

// Google Consent Mode v2 - Default consent state (must be set before loading any Google tags)
// This sets all consent types to "denied" by default, then updates when user consents
const CONSENT_MODE_DEFAULT_SCRIPT = `
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}

// Set default consent to denied for all regions (GDPR/CCPA compliant)
gtag('consent', 'default', {
  'analytics_storage': 'denied',
  'ad_storage': 'denied',
  'ad_user_data': 'denied',
  'ad_personalization': 'denied',
  'functionality_storage': 'granted',
  'personalization_storage': 'denied',
  'security_storage': 'granted',
  'wait_for_update': 500
});

// Enable URL passthrough for better measurement when cookies are denied
gtag('set', 'url_passthrough', true);

// Enable ads data redaction when ad_storage is denied
gtag('set', 'ads_data_redaction', true);
`;

export async function loader() {
  const gaMeasurementId = process.env.GA_MEASUREMENT_ID ?? "";
  const gtmContainerId = process.env.GTM_CONTAINER_ID ?? "";

  // Get favicon base URL from system settings
  let faviconBaseUrl: string | null = null;
  try {
    const settings = await prisma.systemSettings.findUnique({
      where: { id: "default" },
      select: { faviconConfig: true },
    });
    const config = settings?.faviconConfig as { generatedAt?: string } | null;
    if (config?.generatedAt) {
      faviconBaseUrl = getPublicUrl("system/favicons");
    }
  } catch {
    // Ignore errors - favicon is optional
  }

  return {
    gaMeasurementId: GA_ID_RE.test(gaMeasurementId) ? gaMeasurementId : null,
    gtmContainerId: GTM_ID_RE.test(gtmContainerId) ? gtmContainerId : null,
    faviconBaseUrl,
    siteUrl: getSiteUrl(),
  };
}

export const links: Route.LinksFunction = () => [
  {
    rel: "preload",
    href: "/fonts/roundo/Roundo-Regular.woff",
    as: "font",
    type: "font/woff",
    crossOrigin: "anonymous",
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const data = useLoaderData<typeof loader>();
  const gaMeasurementId = data?.gaMeasurementId ?? null;
  const gtmContainerId = data?.gtmContainerId ?? null;
  const faviconBaseUrl = data?.faviconBaseUrl ?? null;
  // Home routes resolve the locale (/es etc.); reflect it on <html lang>.
  const homeData = useRouteLoaderData("home") as { locale?: string } | undefined;
  const homeLocalizedData = useRouteLoaderData("home-localized") as { locale?: string } | undefined;
  const lang = homeData?.locale ?? homeLocalizedData?.locale ?? "en";

  return (
    <html lang={lang} className="bg-black">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
        {faviconBaseUrl ? (
          <>
            <link rel="icon" href={`${faviconBaseUrl}/favicon.ico`} sizes="48x48" />
            <link rel="icon" type="image/png" sizes="16x16" href={`${faviconBaseUrl}/favicon-16x16.png`} />
            <link rel="icon" type="image/png" sizes="32x32" href={`${faviconBaseUrl}/favicon-32x32.png`} />
            <link rel="apple-touch-icon" href={`${faviconBaseUrl}/apple-touch-icon.png`} />
            <link rel="manifest" href={`${faviconBaseUrl}/site.webmanifest`} />
          </>
        ) : (
          // No DB-generated favicon set: fall back to the static logo.
          <>
            <link rel="icon" type="image/svg+xml" href="/secret-lobby-logo.svg" />
            <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
          </>
        )}
        {/* Google Consent Mode v2 - MUST be set before loading any Google tags */}
        {(gaMeasurementId || gtmContainerId) && (
          <script dangerouslySetInnerHTML={{ __html: CONSENT_MODE_DEFAULT_SCRIPT }} />
        )}
        {/* Google Tag Manager */}
        {gtmContainerId && (
          <script
            dangerouslySetInnerHTML={{
              __html: `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer',${JSON.stringify(gtmContainerId)});`,
            }}
          />
        )}
        {/* Google Analytics 4 */}
        {gaMeasurementId && (
          <>
            <script async src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaMeasurementId)}`} />
            <script
              dangerouslySetInnerHTML={{
                __html: `gtag('js', new Date()); gtag('config', ${JSON.stringify(gaMeasurementId)});`,
              }}
            />
          </>
        )}
      </head>
      <body>
        {gtmContainerId && (
          <noscript>
            <iframe
              src={`https://www.googletagmanager.com/ns.html?id=${encodeURIComponent(gtmContainerId)}`}
              height="0"
              width="0"
              style={{ display: "none", visibility: "hidden" }}
            />
          </noscript>
        )}
        {children}
        <CookieConsent />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  const isNotFound = isRouteErrorResponse(error) && error.status === 404;
  let message = "Something went wrong";
  let details = "An unexpected error occurred. Please try again in a moment.";
  let stack: string | undefined;

  if (isNotFound) {
    message = "Page not found";
    details = "The page you're looking for doesn't exist or has moved.";
  } else if (isRouteErrorResponse(error)) {
    details = error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="min-h-screen bg-[#0a0a0a] text-white flex items-center justify-center px-4">
      <title>{`${isNotFound ? "Page not found" : "Error"} - SecretLobby`}</title>
      <meta name="robots" content="noindex" />
      <div className="max-w-md text-center">
        <a href="/" className="inline-block mb-8 cursor-pointer" aria-label="Secret Lobby home">
          <img src="/secret-lobby-logo.svg" alt="" className="w-16 h-16" />
        </a>
        {isNotFound && <p className="text-[#ed1b2f] font-semibold mb-2">404</p>}
        <h1 className="text-3xl md:text-4xl font-bold mb-4">{message}</h1>
        <p className="text-gray-400 mb-8">{details}</p>
        <a
          href="/"
          className="inline-block bg-[#ed1b2f] hover:bg-[#d4192a] text-white px-5 py-2.5 rounded-lg text-sm font-medium transition cursor-pointer"
        >
          Back to home
        </a>
        {stack && (
          <pre className="mt-8 w-full p-4 overflow-x-auto text-left text-xs text-gray-400">
            <code>{stack}</code>
          </pre>
        )}
      </div>
    </main>
  );
}
