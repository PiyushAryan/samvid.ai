// keyCode 229 is reported while an input method editor (IME) is composing,
// e.g. confirming Hindi, Japanese, or Chinese input; Enter must not send then.
const IME_PROCESSING_KEY_CODE = 229;

/**
 * Whether a keydown in the chat composer should send the message.
 *
 * Return/Enter (including the numpad Enter) sends, as does Cmd/Ctrl+Enter.
 * Shift+Enter and Option/Alt+Enter keep the default and insert a new line.
 */
export function isSendShortcut(event: KeyboardEvent | null | undefined): boolean {
  if (!event || event.key !== "Enter") return false;
  if (event.isComposing || event.keyCode === IME_PROCESSING_KEY_CODE) return false;
  return !event.shiftKey && !event.altKey;
}
