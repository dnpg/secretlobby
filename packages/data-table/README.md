# @secretlobby/data-table

Shared table UI for the console and super-admin apps: `DataTable` plus its
toolbar, pagination, faceted filter, column helpers, and the loader-side URL
param parsers in `params.ts`.

It was duplicated byte-for-byte in both apps before this package existed.

## Tailwind

The components carry their own utility classes, so **every consuming app's
`app.css` must list this package in an `@source`** — the Tailwind scanner does
not follow imports into workspace packages:

```css
@source "../../../packages/data-table/src/**/*.{ts,tsx}";
```
