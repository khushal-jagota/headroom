import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import MachineIdentityWithQueryClient from "./fixtures/MachineIdentityWithQueryClient.svelte";
import { machineUpdateStatusLabel } from "../src/lib/machines/machineUpdateStatus";
import MachineStatus from "../src/components/machines/MachineStatus.svelte";
import { machineName, unknownActivityText, machineActivityKnown, machinePresenceLabel, machineTicketActivityLabel, type ExecutorIdentity, type MachineStatus as Health } from "../src/lib/ticketMachines";

const identity: ExecutorIdentity = { protocol_version: 18, application_revision: "old-mac-revision", spool_format_version: 5, executor_incarnation: "mac" };
const refused: Health = { presence: "refused", since_ms: 1000, identity: null, last_contact_at_ms: 1000,
  refusal: { reason: "needs an update", peer_identity: identity, server_identity: { ...identity, application_revision: "new-server-revision", protocol_version: 19 }, refused_at_ms: 1000 } };
const present: Health = { ...refused, presence: "present", refusal: null };
const now = Date.UTC(2026, 10, 9, 15, 0);
const at1402 = Date.UTC(2026, 10, 9, 14, 2);
const away = (presence: "asleep" | "not_heard_from" | "never"): Health => ({ ...present, presence, since_ms: presence === "never" ? null : at1402 });

// The lease reports presence, and each kind of absence reads as its own sentence. Sleep is
// ordinary and is told plainly, with no alarm and no claim about activity.
describe("Mac presence", () => {
  it.each([
    ["asleep today", away("asleep"), "Asleep since 14:02"],
    ["not heard from on another day", { ...away("not_heard_from"), since_ms: Date.UTC(2026, 10, 7, 14, 2) }, "Not heard from since 7 Nov, 14:02"],
    ["never connected", away("never"), "The machine has not connected yet."],
    ["refused", refused, "The machine needs an update"],
    ["present", present, null],
    ["unknown", { last_contact_at_ms: null }, null],
  ] as const)("labels %s", (_case, health, label) => {
    expect(machinePresenceLabel(health, now, "UTC")).toBe(label);
  });
  it("knows Mac activity only while the remote Mac is present", () => {
    expect(machineActivityKnown({ ...present, mode: "remote" })).toBe(true);
    expect(machineActivityKnown({ ...present, mode: "local" })).toBe(false);
    expect(machineActivityKnown({ ...away("asleep"), mode: "remote" })).toBe(false);
    expect(machineActivityKnown({ ...refused, mode: "remote" })).toBe(false);
    expect(machineActivityKnown({ mode: "remote", last_contact_at_ms: 1 })).toBe(false);
  });
  it("says what a Mac Ticket is doing while the Mac is away", () => {
    const working = { locale: "external" as const, group: "agent" as const, conversation_signal: { working: true } };
    const held = { locale: "external" as const, group: "agent" as const, conversation_signal: { working: false } };
    expect(machineTicketActivityLabel(away("asleep"), working)).toBe("Paused: the machine is away");
    expect(machineTicketActivityLabel(away("not_heard_from"), held, "Build host")).toBe("Waiting for Build host");
    expect(machineTicketActivityLabel(away("never"), { locale: "external", group: "agent" })).toBe("Waiting for the machine");
    expect(machineTicketActivityLabel(away("asleep"), { locale: "external", group: "awaiting_approval" })).toBeNull();
    expect(machineTicketActivityLabel(away("asleep"), { ...working, locale: "vps" })).toBeNull();
    expect(machineTicketActivityLabel(present, working)).toBeNull();
    expect(machineTicketActivityLabel(refused, working, "Build host")).toBe("Build host needs an update");
  });
});

// Existing activity uncertainty tests do not distinguish version refusal from absence.
// SSR proves the shared evidence component without a connected host.
describe("Mac version evidence", () => {
  it("shows both versions and labels refusal as historical, disconnected contact", () => {
    const html = render(MachineStatus, { props: { health: refused } }).body;
    expect(html).toContain("Machine needs an update");
    expect(html).toContain("Machine: old-mac-revi · protocol 18 · outbox 5");
    expect(html).toContain("Server: new-server-r · protocol 19 · outbox 5");
    expect(html).toContain("Last refusal:");
    expect(html).toContain("Machine is not connected.");
    expect(html).toContain("Last contact:");
  });
  it("refuses an old WebSocket Mac without a Mac version to show", () => {
    const html = render(MachineStatus, { props: { health: { ...refused, refusal: { ...refused.refusal!, peer_identity: null } } } }).body;
    expect(html).toContain("Machine needs an update");
    expect(html).not.toContain("Mac: ");
    expect(html).toContain("Server: new-server-r · protocol 19 · outbox 5");
  });
  it("shows a Mac Ticket paused while the Mac sleeps, not as an update refusal", () => {
    const ticket = { locale: "external" as const, group: "agent" as const, conversation_signal: { working: true } };
    const html = render(MachineStatus, { props: { health: { ...away("asleep"), refusal: refused.refusal, since_ms: Date.now() }, ticket } }).body;
    expect(html).toContain("Paused: Remote machine is away");
    expect(html).toMatch(/Asleep since \d{2}:\d{2}</);
    expect(html).not.toContain("Machine needs an update");
  });
  it("gives a present Mac priority over retained old evidence", () => {
    expect(render(MachineStatus, { props: { health: { ...present, refusal: refused.refusal } } }).body).not.toContain("Machine needs an update");
  });
  // VPS completion cannot stand in for Mac completion. Each actual Mac phase
  // needs its own label.
  it.each([
    ["waiting", "Mac waits to update"],
    ["downloading", "Mac downloads the update"],
    ["ready_to_restart", "Mac is ready to update"],
    ["current", "Mac is current"],
    ["failed", "Mac update failed"],
    ["reverted", "Mac returned to its previous version"],
    ["unavailable", "Mac needs a manual update"],
  ] as const)("shows %s separately from VPS completion", (phase, label) => {
    const update = { request_id: "approved", target_revision: "0123456789abcdef", phase, detail: null };
    const html = render(MachineStatus, { props: { health: { ...present, update } } }).body;
    expect(html).toContain(label.replace(/^Mac/, "Machine"));
    expect(html).toContain("Target 0123456789ab");
  });
  it("keeps update failure and version-refusal evidence distinct", () => {
    const update = { request_id: "approved", target_revision: "next", phase: "failed" as const, detail: "The previous version stayed active." };
    const html = render(MachineStatus, { props: { health: { ...refused, update } } }).body;
    expect(html).toContain("Machine update failed");
    expect(html).toContain("The previous version stayed active.");
    expect(html).toContain("Machine needs an update");
    expect(html).toContain("Last refusal:");
    expect(html).toContain("Last contact:");
  });
});


it("keeps mapped cleanup and legacy evidence visible while the executor is present", () => {
  const html = render(MachineStatus, { props: { health: {
    ...present,
    cleanup_uncertainties: [{ticket_id:"affected-ticket", conversation_id:"source", reason:"Recorded tool remains"}],
    legacy_cleanup_notice: "An older process record needs operator review",
  } } }).body;
  expect(html).toContain("Worker cleanup not proven");
  expect(html).toContain("Recorded tool remains");
  expect(html).toContain("#/workspace/affected-ticket");
  expect(html).toContain("Affected Ticket");
  expect(html).toContain("An older process record needs operator review");
});

// Existing presence checks do not prove identity lookup. One pure case checks that
// a different machine or a renamed shared response cannot supply stale locale text.
it("resolves only the recorded machine and follows its current stored name", () => {
  const machines = [{ machine_id: "mac", name: "Mac 1", icon: "laptop" as const, color: "jade" as const, is_home: false, available: false, running_workers: null, waiting_tickets: 0 },
    { machine_id: "home", name: "VPS 1", icon: "server" as const, color: "jade" as const, is_home: true, available: true, running_workers: 0, waiting_tickets: 0 }];
  const identity = (rows = machines, machineId: string | undefined = "mac") => render(MachineIdentityWithQueryClient, {
    props: { machines: rows, locale: "external", machineId }
  }).body;
  const html = identity();
  expect(html).toContain('aria-label="Runs on Mac 1"');
  expect(html).toContain('title="Runs on Mac 1"');
  expect(html).toContain('>Mac 1</span>');
  expect(identity(machines, "missing")).toContain('aria-label="Runs on Remote machine"');
  expect(machineName("external", "mac", machines)).toBe("Mac 1");
  expect(machineName("vps", "home", machines)).toBe("VPS 1");
  expect(machineName("vps", "mac", machines)).toBe("Mac 1");
  expect(machineName("external", "missing", machines)).toBe("Remote machine");
  expect(machineName("vps", undefined, machines)).toBe("Home");
  expect(machineName("external", undefined, machines)).toBe("Remote machine");
  expect(machineName(undefined, "missing", machines)).toBe("Machine");
  const renamed = machines.map(machine => machine.machine_id === "mac" ? {...machine, name: "Studio"} : machine);
  expect(identity(renamed)).toContain('aria-label="Runs on Studio"');
  expect(unknownActivityText(machineName("external", "mac", renamed))).toBe("Current activity on Studio is unknown.");
  expect(unknownActivityText()).toBe("Current activity is unknown.");
  expect(machineUpdateStatusLabel({request_id: "update", target_revision: "next", phase: "waiting", detail: null}, "Studio")).toBe("Studio waits to update");
  expect(unknownActivityText("Machine")).toBe("Current activity on Machine is unknown.");
});
