const open = (order) => chrome.tabs.create({ url: `prove.html${order === undefined ? "" : `?order=${order}`}` });
chrome.action.onClicked.addListener(() => open());
chrome.runtime.onMessage.addListener((m) => { if (Number.isSafeInteger(m?.order) && m.order >= 0) open(m.order); });
