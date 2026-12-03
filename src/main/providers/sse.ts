/**
 * Server-sent-event reading shared by every streaming chat adapter.
 * Yields the payload of each `data:` line; comment lines (starting with ":",
 * which OpenRouter uses as keep-alives) and `event:` lines are skipped.
 */
export async function* iterateServerSentEventData(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let pendingText = "";

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pendingText += decoder.decode(value, { stream: true });

      let newlineIndex: number;
      while ((newlineIndex = pendingText.indexOf("\n")) >= 0) {
        const line = pendingText.slice(0, newlineIndex).replace(/\r$/, "");
        pendingText = pendingText.slice(newlineIndex + 1);
        if (line.startsWith("data:")) yield line.slice(5).trimStart();
      }
    }
    const trailingLine = pendingText.trim();
    if (trailingLine.startsWith("data:")) yield trailingLine.slice(5).trimStart();
  } finally {
    // Stop the download if we exit early ([DONE], an error event, a caller that stopped reading);
    // otherwise the connection stays open until the server gives up.
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
