import { expect, it, vi } from "vitest";
import { sendBodyFor } from "../src/lib/conversation/composer";
import { recallSentMessages, resetSentMessageBytesForTest, saveSentMessages } from "../src/lib/conversation/sentMessages/store";
import type { SentMessage } from "../src/lib/conversation/sentMessages/fate";

// The sent-message store is the durable browser boundary used after transport uncertainty.
// Pure draft tests cannot prove that its decoder keeps an explicit null and absent fields.
it("reopens an uncertain outgoing send with the same exact run intent and old absent fields", async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("window", {sessionStorage: {
    get length() {return stored.size;}, key: (index: number) => [...stored.keys()][index] ?? null,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key)
  }});
  resetSentMessageBytesForTest();
  try {
    const sent = (messageId: string, text: string, request: Partial<SentMessage["request"]>, extra: Partial<SentMessage> = {}): SentMessage => ({
      messageId, restored: false, conversationId: null, content: [{piece:"text",text}], senderLabel: "owner", mode: "queue",
      sentAtUnixMilliseconds: 1, fate: {kind: "sending"},
      request: {conversation_id: null, sender_label: "owner", mode: "queue", sender_message_id: messageId, sent_at_unix_milliseconds: 1, ...request},
      ...extra
    });
    const {content: _content, ...exact} = sendBodyFor({
      message: {content:[{piece:"text",text:"exact words"}], senderLabel:"owner", mode:"queue", messageId:"exact", sentAtUnixMilliseconds:1},
      runsNow: {backendKey:"claude",model:"sonnet",reasoningEffort:"high"}, selection: {backendKey:"claude",model:"opus",reasoningEffort:null}, conversationId: null
    });
    expect(exact).toMatchObject({model:"opus",reasoning_effort:null,backend_key:"claude",sender_message_id:"exact"});
    const message = sent("exact", "exact words", exact, {runSelection: {backendKey:"claude",model:"opus",reasoningEffort:null},
      uploads: [{id:1,fileName:"a.png",byteCount:1,mediaType:"image/png",phase:"ready",receivedBytes:1,uploadId:"binary-ready-reference",
        destination:{kind:"chief",id:"chief",expected_conversation_id:null}}]});
    const old = sent("old", "old words", {});
    // A backend the apps do not name keeps its key, so the held prompt does not restart elsewhere.
    const fourth = sent("fourth", "fourth driver", {}, {runSelection: {backendKey:"scripted-agent",model:"scripted",reasoningEffort:null}});
    // A message an earlier build saved with loose picks reads back whole, or with no pick.
    const looseWhole = sent("loose-whole", "loose whole", {}, {picks: {model:"opus",reasoningEffort:null,effortIsSet:true,backendKey:"claude"}} as Partial<SentMessage>);
    const looseModelOnly = sent("loose-model", "loose model", {}, {picks: {model:"opus",reasoningEffort:"high"}} as Partial<SentMessage>);
    // A resend of a refused message keeps naming the refused row, so sending it again after a
    // reload still folds the refused bubble away (hands-on test 1, item 14).
    const resend = sent("resend", "resent words", {reconciles_sequence: 41});
    await saveSentMessages("owner:chief", [message, old, fourth, resend, looseWhole, looseModelOnly]);
    const recalled = await recallSentMessages("owner:chief");
    const [reopened, historical, heldForFourth, reopenedResend] =
      [message, old, fourth, resend].map(item => recalled.find(entry => entry.messageId === item.messageId)!);
    expect(reopened!.request).toStrictEqual(message.request);
    expect(reopened).toMatchObject({runSelection: {backendKey:"claude",model:"opus",reasoningEffort:null}, fate: {kind:"checking"},
      uploads: [{uploadId:"binary-ready-reference",phase:"ready"}]});
    expect(historical!.request).not.toHaveProperty("reasoning_effort");
    expect(historical!.request).not.toHaveProperty("reconciles_sequence");
    expect(heldForFourth).toMatchObject({runSelection:{backendKey:"scripted-agent"}});
    const byId = (id: string) => recalled.find(entry => entry.messageId === id)!;
    expect(byId("loose-whole").runSelection).toEqual({backendKey:"claude",model:"opus",reasoningEffort:null});
    expect(byId("loose-model").runSelection).toBeUndefined();
    expect(reopenedResend!.request).toMatchObject({reconciles_sequence:41});
  } finally {resetSentMessageBytesForTest();vi.unstubAllGlobals();}
});
