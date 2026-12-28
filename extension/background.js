chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "image", title: "Salvage this image", contexts: ["image"] });
    chrome.contextMenus.create({ id: "salvage", title: "Salvage this page", contexts: ["page", "selection"] });
    chrome.contextMenus.create({ id: "source", title: "Dredge this site", contexts: ["page", "selection"] });
  });
});

// Runs inside the page.
function mount(src) {
  document.getElementById("dredged-overlay")?.remove();
  const frame = document.createElement("iframe");
  frame.id = "dredged-overlay";
  frame.src = src;
  frame.setAttribute("popover", "manual");
  frame.style.cssText =
    "all:initial;position:fixed;inset:0;width:100vw;height:100vh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:transparent;color-scheme:normal;z-index:2147483647";
  document.documentElement.append(frame);
  frame.showPopover?.(); // top layer, so it also covers open dialogs of the page
  frame.focus();
}

async function openOverlay(tab, { mode = "salvage", image = null, item = null } = {}) {
  if (!tab?.id) return;
  // Only an overlay that the extension opened itself knows a valid ticket.
  const ticket = crypto.randomUUID();
  await chrome.storage.session.set({
    [ticket]: { tabId: tab.id, windowId: tab.windowId, url: tab.url, mode, image, item },
  });
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: mount,
      args: [chrome.runtime.getURL(`overlay.html#${ticket}`)],
    });
    chrome.action.setBadgeText({ tabId: tab.id, text: "" });
  } catch {
    // Browser pages and extension stores do not allow overlays.
    await chrome.storage.session.remove(ticket);
    chrome.action.setBadgeText({ tabId: tab.id, text: "–" });
    chrome.action.setTitle({ tabId: tab.id, title: "Dredged cannot open on this page" });
  }
}

chrome.action.onClicked.addListener((tab) => openOverlay(tab));
chrome.commands.onCommand.addListener((mode, tab) => openOverlay(tab, { mode }));
chrome.contextMenus.onClicked.addListener((info, tab) =>
  openOverlay(tab, { mode: info.menuItemId === "source" ? "source" : "salvage", image: info.menuItemId === "image" ? info.srcUrl : null }),
);
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === "salvage" && sender.id === chrome.runtime.id && sender.tab) openOverlay(sender.tab, { item: message.item });
});
