// Lets the Salvage button on the Dredged feed open the overlay.
document.documentElement.dataset.dredged = "ready";
document.addEventListener("dredged:salvage", (event) => {
  try {
    const { url, title, text, image } = JSON.parse(event.detail);
    chrome.runtime.sendMessage({ type: "salvage", item: { url, title, text, image } });
  } catch {
    // Not a valid item, or the extension was just reloaded.
  }
});
