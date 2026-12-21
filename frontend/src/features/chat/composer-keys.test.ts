import { expect, test } from "vitest";

import { isSendShortcut } from "./composer-keys";

function key(init: KeyboardEventInit & { keyCode?: number }) {
  const event = new KeyboardEvent("keydown", init);
  if (init.keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: init.keyCode });
  return event;
}

test("Return or Enter sends the message", () => {
  expect(isSendShortcut(key({ key: "Enter", code: "Enter" }))).toBe(true);
  expect(isSendShortcut(key({ key: "Enter", code: "NumpadEnter" }))).toBe(true);
});

test("Cmd+Enter and Ctrl+Enter also send", () => {
  expect(isSendShortcut(key({ key: "Enter", metaKey: true }))).toBe(true);
  expect(isSendShortcut(key({ key: "Enter", ctrlKey: true }))).toBe(true);
});

test("Shift+Enter and Option+Enter insert a new line instead of sending", () => {
  expect(isSendShortcut(key({ key: "Enter", shiftKey: true }))).toBe(false);
  expect(isSendShortcut(key({ key: "Enter", altKey: true }))).toBe(false);
});

test("Enter that confirms an IME composition does not send", () => {
  expect(isSendShortcut(key({ key: "Enter", isComposing: true }))).toBe(false);
  expect(isSendShortcut(key({ key: "Process", keyCode: 229 }))).toBe(false);
  expect(isSendShortcut(key({ key: "Enter", keyCode: 229 }))).toBe(false);
});

test("other keys and missing events do not send", () => {
  expect(isSendShortcut(key({ key: "a" }))).toBe(false);
  expect(isSendShortcut(null)).toBe(false);
});
