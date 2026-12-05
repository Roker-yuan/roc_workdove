chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0 || !sender.url) return;
  let url;
  try { url = new URL(sender.url); } catch { return; }
  if (url.protocol !== 'https:' || sender.origin !== url.origin) return;
  if (!message || !['suggest', 'fill'].includes(message.action)) return;
  const request = { action: message.action, origin: url.origin };
  if (message.action === 'fill') {
    if (typeof message.id !== 'string' || !/^[\da-f-]{36}$/i.test(message.id) ||
        !['username', 'password'].includes(message.field)) return;
    request.id = message.id;
    request.field = message.field;
  }
  chrome.runtime.sendNativeMessage('com.workdove.browser', request).then(respond, () => respond({ error: 'unavailable' }));
  return true;
});
