import { expect, it } from "vitest";
import { render } from "svelte/server";
import FileUnavailable from "../src/components/FileUnavailable.svelte";
import { unavailableFrameFile } from "../src/lib/fileUnavailable";

it("replaces a Panels file error with the shared message and escaped file name", () => {
  const href = "https://panels.test/files/tickets/t_1/missing%3Cfile%3E.html";
  const body = JSON.stringify({error:{code:"not_found",message:"ticket file not found",detail:{}}});
  const name = unavailableFrameFile(href, "https://panels.test", "application/json", body);
  expect(name).toBe("missing<file>.html");
  const html = render(FileUnavailable, {props:{name:name!}}).body;
  expect(html).toContain("This file is not available");
  expect(html).toContain("missing&lt;file>.html");
  expect(html).toContain("It was moved or deleted, or Panels does not serve it.");
  expect(unavailableFrameFile(href, "https://other.test", "application/json", body)).toBeNull();
  expect(unavailableFrameFile(href, "https://panels.test", "application/json", '{"result":true}')).toBeNull();
});
