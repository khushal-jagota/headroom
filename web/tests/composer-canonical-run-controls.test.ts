import { expect, it, vi } from "vitest";
import { sendBodyFor } from "../src/lib/conversation/composer";
import { mintOutgoingMessage, rememberOutgoingMessages, recallOutgoingMessages, moveRememberedOutgoingMessages, resetOutgoingImageReservationsForTest } from "../src/lib/conversation/outgoing";

// The outgoing store is the actual durable browser boundary used after transport
// uncertainty. Pure draft tests cannot prove its decoder retains explicit null.
it("reopens an uncertain outgoing send with the same whole pick, read from old loose fields too", async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("window", {sessionStorage: {
    get length() {return stored.size;}, key: (index: number) => [...stored.keys()][index] ?? null,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key)
  }});
  resetOutgoingImageReservationsForTest();
  try {
    // Stored before picks were whole: the pick sits in loose fields.
    const message = {
      ...mintOutgoingMessage({content:[{piece:"text",text:"exact words"},{piece:"attachment_upload",upload_id:"binary-ready-reference"}], senderLabel:"owner", mode:"queue"}),
      pickedModel:"opus", pickedReasoningEffort:null, effortIsSet:true, pickedBackend:"claude",
      sendTarget: {conversation_id: null, backend_key: "claude", model: "opus", reasoning_effort: null}
    };
    const old = mintOutgoingMessage({content:[{piece:"text",text:"old words"}], senderLabel:"owner", mode:"queue"});
    // A backend the apps do not name keeps its key, so the held prompt does not restart elsewhere.
    const fourth = mintOutgoingMessage({content:[{piece:"text",text:"fourth driver"}], senderLabel:"owner", mode:"queue", runSelection:{backendKey:"scripted-agent", model:"scripted", reasoningEffort:null}});
    // A resend of a refused message keeps naming the refused row, so sending it again after a
    // reload still folds the refused bubble away (hands-on test 1, item 14).
    const resend = {...mintOutgoingMessage({content:[{piece:"text",text:"resent words"}], senderLabel:"owner", mode:"queue"}), reconcilesSequence: 41};
    await rememberOutgoingMessages("owner:chief", [message, old]);
    await rememberOutgoingMessages("canonical-retry", [fourth, resend]);
    expect(await moveRememberedOutgoingMessages("owner:chief", "canonical-retry")).toBe(true);
    expect(await recallOutgoingMessages("owner:chief")).toEqual([]);
    const recalled = await recallOutgoingMessages("canonical-retry");
    const [reopened, historical, heldForFourth, reopenedResend] =
      [message, old, fourth, resend].map(sent => recalled.find(item => item.messageId === sent.messageId)!);
    expect(sendBodyFor({message:reopenedResend!, runsNow:{backendKey:null,model:null,reasoningEffort:null}, conversationId:"c"})).toMatchObject({reconciles_sequence:41});
    expect(reopened.sendTarget).toStrictEqual(message.sendTarget);
    expect(historical).not.toHaveProperty("sendTarget");
    expect(heldForFourth.runSelection).toEqual({backendKey:"scripted-agent", model:"scripted", reasoningEffort:null});
    expect(reopened.content).toEqual(message.content);
    expect(reopened).toMatchObject({runSelection:{backendKey:"claude",model:"opus",reasoningEffort:null},knownFate:"sent_before_this_page"});
    expect(reopened).not.toHaveProperty("pickedModel");
    const body = sendBodyFor({message:reopened, runsNow:{backendKey:"claude",model:"sonnet",reasoningEffort:"high"}, conversationId:null});
    expect(body).toMatchObject({model:"opus",reasoning_effort:null,backend_key:"claude",sender_message_id:message.messageId});
    expect(historical).not.toHaveProperty("runSelection");
    const oldBody = sendBodyFor({message:historical,runsNow:{backendKey:"claude",model:"opus",reasoningEffort:"high"},conversationId:"c"});
    for (const key of ["backend_key", "model", "reasoning_effort"]) expect(oldBody).not.toHaveProperty(key);
    expect(oldBody).not.toHaveProperty("reconciles_sequence");
  } finally {resetOutgoingImageReservationsForTest();vi.unstubAllGlobals();}
});
