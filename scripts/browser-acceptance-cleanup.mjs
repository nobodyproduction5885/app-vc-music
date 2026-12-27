// Acceptance-only lifecycle: Edge may relaunch and detach from the original
// ChildProcess. Close the live, task-owned CDP browser, then prove its endpoint
// closed before permitting profile removal. A launcher exit is insufficient.
export async function shutdownAcceptanceBrowser({ requestClose, waitForEndpointClosed }) {
  let closeRequestError = null;
  try {
    await requestClose();
  } catch (error) {
    // Browser.close can disconnect before replying; only the independent
    // endpoint postcondition can establish success in that case.
    closeRequestError = String(error.message);
  }
  await waitForEndpointClosed();
  return { endpointClosed: true, closeRequestError };
}
