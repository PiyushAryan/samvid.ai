import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ContractMentionComposer } from "./contract-mention-composer";

vi.mock("@/features/contracts/api", () => ({ listContracts: vi.fn().mockResolvedValue([]) }));

function renderComposer(props: { isSending: boolean; onStop?: () => void; onSubmit?: () => Promise<boolean> }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ContractMentionComposer
        chatId="chat-1"
        isNewChat={false}
        isSending={props.isSending}
        onScopeChange={vi.fn().mockResolvedValue(true)}
        onStop={props.onStop}
        onSubmit={props.onSubmit ?? vi.fn().mockResolvedValue(true)}
        scope={null}
      />
    </QueryClientProvider>
  );
}

test("while a response streams, the send button becomes an enabled stop button", () => {
  const onStop = vi.fn();
  const onSubmit = vi.fn().mockResolvedValue(true);
  renderComposer({ isSending: true, onStop, onSubmit });

  const stop = screen.getByRole("button", { name: "Stop generating" });
  expect(stop).toBeEnabled();
  fireEvent.click(stop);

  expect(onStop).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
});

test("when idle, the button is the disabled send button until there is text", () => {
  renderComposer({ isSending: false, onStop: vi.fn() });

  expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Stop generating" })).not.toBeInTheDocument();
});
