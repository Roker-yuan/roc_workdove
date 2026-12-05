(() => {
  let target;
  let host;
  let menu;
  let ticket = 0;
  let restoringFocus = false;

  function fieldKind(input) {
    if (!(input instanceof HTMLInputElement) || input.disabled || input.readOnly) return;
    const tokens = input.autocomplete.toLowerCase().split(/\s+/);
    const name = [input.name, input.id].join(' ').toLowerCase();
    if (tokens.some(token => ['new-password', 'one-time-code'].includes(token)) ||
        /confirm.?password|new.?password|repeat.?password|verify.?password/.test(name)) return;
    if (input.form) {
      try {
        if (new URL(input.form.action || location.href, location.href).origin !== location.origin) return;
      } catch { return; }
    }
    if (input.type === 'password') return 'password';
    if (!['text', 'email', 'tel'].includes(input.type)) return;
    if (tokens.includes('username') || /user.?name|login|account/.test(name)) return 'username';
    const formHasPassword = input.form?.querySelector('input[type="password"]:not([autocomplete="new-password"])');
    if ((input.type === 'email' || tokens.includes('email')) && (formHasPassword || /login|sign.?in|auth/.test(location.pathname.toLowerCase()))) return 'username';
    if (formHasPassword) {
      const primary = [...input.form.elements].find(field => field instanceof HTMLInputElement &&
        ['text', 'email', 'tel'].includes(field.type) && !field.disabled && !field.readOnly && field.getClientRects().length);
      if (input === primary) return 'username';
    }
  }

  function close() {
    ticket++;
    host?.remove();
    host = undefined;
    menu = undefined;
    target = undefined;
  }

  function restoreFocus(input) {
    restoringFocus = true;
    input.focus();
    restoringFocus = false;
  }

  function position() {
    if (!host) return;
    const rect = target.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight || !rect.width) return close();
    const width = Math.min(320, innerWidth - 16);
    const height = menu.offsetHeight;
    const top = rect.bottom + height + 6 <= innerHeight ? rect.bottom + 5 : Math.max(8, rect.top - height - 5);
    host.style.setProperty('left', Math.max(8, Math.min(innerWidth - width - 8, rect.left)) + 'px', 'important');
    host.style.setProperty('top', top + 'px', 'important');
    host.style.setProperty('width', width + 'px', 'important');
  }

  async function request(message) {
    try { return await chrome.runtime.sendMessage(message); } catch { return {}; }
  }

  async function fill(event, id, input, field, ownTicket) {
    if (!event.isTrusted || ticket !== ownTicket || target !== input || !document.hasFocus()) return;
    const response = await request({ action: 'fill', id, field });
    if (ticket !== ownTicket || !input.isConnected || fieldKind(input) !== field || !document.hasFocus()) return;
    if (typeof response?.value !== 'string') {
      close();
      restoreFocus(input);
      return;
    }
    close();
    restoreFocus(input);
    if (fieldKind(input) !== field || document.activeElement !== input) return;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, response.value);
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function display(input, field, suggestions, ownTicket) {
    host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;z-index:2147483647!important;display:block!important';
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      div{padding:5px;border:1px solid #a7bebf;border-radius:9px;background:#f8fdfb;color:#172c41;
      box-shadow:0 8px 26px #172c4140;font:13px system-ui,sans-serif;max-height:min(250px,44vh);overflow:auto;scrollbar-width:none}
      div::-webkit-scrollbar{display:none}
      header{padding:5px 7px;color:#416462;font-size:11px;font-weight:bold}
      button{background:transparent;color:inherit;cursor:pointer;display:block;width:100%;padding:7px;
      border:0;text-align:left;border-radius:4px;font:inherit;overflow-wrap:anywhere}
      button:hover,button:focus-visible{background:#dfeee8;outline:0}
      small{display:block;color:#405968;margin-top:2px}
    `;
    menu = document.createElement('div');
    const title = document.createElement('header');
    title.textContent = field === 'password' ? 'WorkDove · 填入密码' : 'WorkDove · 填入用户名';
    menu.append(title);
    for (const suggestion of suggestions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = suggestion.title;
      const username = document.createElement('small');
      username.textContent = suggestion.username;
      button.append(username);
      button.addEventListener('pointerdown', event => event.preventDefault());
      button.addEventListener('click', event => fill(event, suggestion.id, input, field, ownTicket));
      menu.append(button);
    }
    shadow.append(style, menu);
    document.documentElement.append(host);
    position();
  }

  async function suggest(input) {
    if (target === input) return;
    close();
    const field = fieldKind(input);
    if (!field) return;
    target = input;
    const ownTicket = ticket;
    const response = await request({ action: 'suggest' });
    if (ticket !== ownTicket || document.activeElement !== input || !input.isConnected ||
        !Array.isArray(response?.suggestions) || !response.suggestions.length) {
      if (ticket === ownTicket) close();
      return;
    }
    display(input, field, response.suggestions, ownTicket);
  }

  document.addEventListener('focusin', event => {
    if (!restoringFocus && event.isTrusted && event.target !== host) suggest(event.target);
  }, true);
  document.addEventListener('pointerdown', event => {
    if (event.target !== host && event.target !== target) close();
  }, true);
  document.addEventListener('click', event => {
    if (event.isTrusted && event.target !== host && document.activeElement === event.target) suggest(event.target);
  }, true);
  document.addEventListener('keydown', event => {
    if (!host || !event.isTrusted) return;
    if (event.key === 'Escape') {
      const input = target;
      close();
      restoreFocus(input);
      event.preventDefault();
    } else if (event.key === 'ArrowDown' && event.target === target) {
      menu.querySelector('button')?.focus();
      event.preventDefault();
    }
  }, true);
  window.addEventListener('resize', position);
  window.addEventListener('scroll', position, true);
  window.addEventListener('blur', close);
  if (document.hasFocus()) suggest(document.activeElement);
})();
