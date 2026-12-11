// Bookmark Tidy background service worker (MV3)
// 目前只做一件事：安装后提供快捷入口。所有重活在 manager 页面里跑。

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage().catch?.(() => {});
  }
});

// 供 popup/manager 复用的消息通道（如未来扩展）
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'PING') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
  }
});
