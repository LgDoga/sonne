import assert from "node:assert/strict";
import test from "node:test";
import { loadChatConversation } from "../src/services/chat/chatRepository.ts";

const chat = { id: "A", title: "A", createdAt: 1, updatedAt: 2 };

test("restores ordered messages and keeps saved references separate from composer attachments", async t => {
  const get = async (cmd: string, args: { chatId?: string; messageId?: string }) => {
    if (cmd === "list_message_attachments") {
      assert.equal(args.messageId, "message");
      return [{ id: "saved", chatId: chat.id, messageId: args.messageId, purpose: "message" }];
    }
    assert.equal(args.chatId, chat.id);
    if (cmd === "list_messages") return [{ id: "system", role: "system", chatId: chat.id }, { id: "message", role: "user", chatId: chat.id }];
    assert.equal(cmd, "list_composer_attachments");
    return [{ id: "draft", chatId: chat.id, purpose: "composer" }];
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI_INTERNALS__: { invoke: get } } });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const result = await loadChatConversation(chat);
  assert.deepEqual(result.messages.map(m => [m.id, m.attachments.map(a => a.id)]), [["system", []], ["message", ["saved"]]]);
  assert.deepEqual(result.composerAttachments.map(a => a.id), ["draft"]);
});

test("rejects a reference returned for another conversation", async t => {
  const get = async (cmd: string) => {
    if (cmd === "list_messages") return [{ id: "message", role: "user", chatId: chat.id }];
    if (cmd === "list_composer_attachments") return [];
    return [{ id: "foreign", chatId: "B", messageId: "message", purpose: "message" }];
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { __TAURI_INTERNALS__: { invoke: get } } });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  await assert.rejects(loadChatConversation(chat), /належність вкладення/);
});
