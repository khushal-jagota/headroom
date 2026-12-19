import { expect, it } from "vitest";
import { squarePortrait } from "../src/lib/review/finalSquare";
import { reviewPlaceFacts } from "../src/lib/review/pass";
import type { NavigationReviewItem } from "../src/lib/types";

const mastheads = new Map([["t1", { manager: "Atlas Harbour" }]]);
const ticketCard = { review_item_type: "ticket", ticket_id: "t1", title: "Survey the pier", waiting_since: 1, proposal: null, messages: [], ask: null } as NavigationReviewItem;
const conversation = (owner_kind: "ticket" | "manager" | "chief", owner_id: string, title: string) =>
  ({ review_item_type: "message", owner_kind, owner_id, title, conversation_id: "c", address_id: "a", waiting_since: 1, owner_read_through_sequence: 0, recap: "", recap_reference: null }) as NavigationReviewItem;

it("identifies each Review card owner and shows only active Managers or the Chief on the final page", () => {
  expect(reviewPlaceFacts(ticketCard, mastheads)).toEqual(["Atlas Harbour"]);
  expect(reviewPlaceFacts(conversation("manager", "m1", "Atlas Harbour"), mastheads)).toEqual(["Atlas Harbour"]);
  expect(reviewPlaceFacts(conversation("chief", "chief", "Chief of Staff"), mastheads)).toEqual(["Chief of Staff"]);
  expect(reviewPlaceFacts(conversation("ticket", "t1", "Survey the pier"), mastheads)).toEqual(["Atlas Harbour"]);
  // Before the navigation view knows the Ticket, and on the final page, the line says Review.
  expect(reviewPlaceFacts(ticketCard, undefined)).toEqual(["Review"]);
  expect(reviewPlaceFacts(null, mastheads)).toEqual(["Review"]);

  const avatar = { character: "wizard", eyes: "round" } as const;
  const chief = { avatar, avatar_default: avatar, colour: "colour-steel", colour_default: "colour-steel" } as const;
  const managers = (["ghost", "racer", "diver"] as const).map((character) => ({
    ...chief, id: character, settled: character === "ghost", avatar: { ...avatar, character },
  }));
  expect([0, 1, 2].map(visit => squarePortrait({ chief, managers }, visit).character))
    .toEqual(["racer", "diver", "racer"]);
  expect(squarePortrait({ chief, managers: [managers[0]] }, 1)).toEqual(chief.avatar);
});
