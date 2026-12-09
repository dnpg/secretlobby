import { describe, expect, it, vi } from "vitest";
import { safeRedirect } from "../safe-redirect";

vi.mock("~/lib/subdomain.server", () => ({
  getClearPreviewCookieHeader: () => "preview=; Max-Age=0",
}));

describe("safeRedirect (lobby copy)", () => {
  it.each(["/", "/my-lobby", "/my-lobby?tab=1"])("allows %s", (v) => {
    expect(safeRedirect(v)).toBe(v);
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/%09/evil.example",
    "/%0a/evil.example",
    "/%5Cevil.example",
  ])("rejects %s", (v) => {
    expect(safeRedirect(v)).toBe("/");
  });
});

describe("exit-preview", () => {
  async function go(redirect: string) {
    const { loader } = await import("../../routes/exit-preview");
    const url = `http://lobby.test/exit-preview?redirect=${encodeURIComponent(redirect)}`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = (await loader({ request: new Request(url) } as any)) as Response;
    return res.headers.get("Location");
  }

  it("keeps a same-origin path", async () => {
    expect(await go("/my-lobby")).toBe("/my-lobby");
  });

  it.each(["https://evil.example", "//evil.example", "/\t/evil.example"])(
    "does not redirect off-site to %s",
    async (target) => {
      expect(await go(target)).toBe("/");
    },
  );
});
