/** The link pop-up's words: what a link is and where a press takes it.
 *
 * The pop-up names a link and only says where it opens when it leaves Panels.
 * The pointer wiring needs a real browser; these are the words. */
import { describe, expect, it } from "vitest";
import { describeLink, getsLinkHover, titleInHtmlHead } from "../src/lib/linkHover.svelte";

const page = { origin: "https://panels.test" };
const names = {
  ticket: (id: string) => (id === "t_abc123" ? "Links hide what they open" : null),
  manager: (id: string) => (id === "si_one" ? "Artifact viewer" : null)
};
const say = (href: string, desktop = false) => {
  const description = describeLink(new URL(href, page.origin), page, desktop, names);
  return description && { what: description.what, detail: description.detail, where: description.where, address: description.address };
};

describe("describeLink", () => {
  it("names a Panels file by its kind and its owner, from a raw link or a preview link", () => {
    const expected = { what: "findings.html", detail: "HTML page in Ticket “Links hide what they open”", where: null, address: null };
    expect(say("/files/tickets/t_abc123/artifacts/findings.html")).toEqual(expected);
    expect(say("/#/preview?source=ticket&ticket=t_abc123&path=artifacts%2Ffindings.html")).toEqual(expected);
    expect(say("/files/managers/si_one/plan.md")?.detail).toBe("Markdown document in Manager “Artifact viewer”");
    // A file the viewer cannot show leaves it.
    expect(say("/files/tickets/t_abc123/artifacts/data.zip")?.where).toBe("Opens the file in your browser");
  });

  it("names a Panels screen, and falls back to the id it does not know", () => {
    expect(say("/#/workspace/t_abc123")).toEqual({ what: "Links hide what they open", detail: "Ticket", where: null, address: null });
    expect(say("/#/workspace/manager/si_one")?.what).toBe("Artifact viewer");
    expect(say("/#/workspace/t_zzz999")?.what).toBe("t_zzz999");
    expect(say("/#/review")?.what).toBe("Review");
  });

  it("shows an outside page's site and address, and where it opens on each platform", () => {
    expect(say("https://www.github.com/khushal/panels/pull/1")).toEqual({
      what: "github.com", detail: "Outside page", where: "Opens in a new tab", address: "https://www.github.com/khushal/panels/pull/1"
    });
    expect(say("https://github.com/", true)?.where).toBe("Opens in your browser");
  });

  it("says an app link opens its app, an email link opens mail, and a script says nothing", () => {
    expect(say("slack://channel?id=C1")).toMatchObject({ what: "slack link", where: "Opens its app" });
    expect(say("mailto:someone@example.com")).toMatchObject({ what: "someone@example.com", where: "Opens your email app" });
    expect(say("javascript:void(0)")).toBeNull();
  });
});

describe("titleInHtmlHead", () => {
  it("reads the title with its character references, or nothing", () => {
    expect(titleInHtmlHead("<html><head><title>\n  Plan &amp; review &#8212; v2 </title>")).toBe("Plan & review — v2");
    expect(titleInHtmlHead("<html><head><title> </title>")).toBeNull();
    expect(titleInHtmlHead("<html><body>no title")).toBeNull();
  });
});

describe("getsLinkHover", () => {
  // A link as the rule sees it: inside rendered Markdown or not, and opted in or not.
  const link = (inMarkdown: boolean, optedIn = false) => ({
    closest: (selector: string) => (selector === ".markdown" && inMarkdown ? ({} as Element) : null),
    hasAttribute: (name: string) => name === "data-link-hover-on" && optedIn
  });

  it("on the Panels page, names written links and opted-in links, not Panels' own controls", () => {
    expect(getsLinkHover(link(true), "written")).toBe(true);
    expect(getsLinkHover(link(false, true), "written")).toBe(true);
    expect(getsLinkHover(link(false), "written")).toBe(false);
  });

  it("inside an artifact, names every link", () => {
    expect(getsLinkHover(link(false), "every")).toBe(true);
  });
});
