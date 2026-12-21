// Only the four basic operations. Never evaluate user input as JavaScript.
export function calculate(input: string): string | undefined {
  const source = input.trim().replace(/^=/, '').replaceAll('×', '*').replaceAll('÷', '/');
  if (source.length > 160 || !/[+*/-]/.test(source)) return;
  const tokens = source.match(/\d+(?:\.\d*)?|\.\d+|[^\s]/g) ?? [];
  let i = 0;
  function atom(): number {
    const token = tokens[i++];
    if (token === '-' || token === '+') return (token === '-' ? -1 : 1) * atom();
    if (token === '(') {
      const value = sum();
      return tokens[i++] === ')' ? value : NaN;
    }
    return Number(token);
  }
  function product(): number {
    let n = atom();
    while (tokens[i] === '*' || tokens[i] === '/') {
      const op = tokens[i++],
        part = atom();
      n = op === '*' ? n * part : part === 0 ? NaN : n / part;
    }
    return n;
  }
  function sum(): number {
    let n = product();
    while (tokens[i] === '+' || tokens[i] === '-') n += (tokens[i++] === '+' ? 1 : -1) * product();
    return n;
  }
  const value = sum();
  if (i === tokens.length && Number.isFinite(value))
    return String(Number.isSafeInteger(value) ? value : Number(value.toPrecision(15)));
}

export const aliases: Record<string, string[]> = {
  capture: ['jt', 'jietu', '截图'],
  'float-clipboard': ['dt', 'dingtu', '钉图'],
  'capture-ocr': ['ocr', 'tqwz'],
  'capture-window': ['ckjt'],
  'capture-full': ['qpjt'],
  'capture-scroll': ['cdjt', '滚动截图'],
  newpin: ['bj', 'bianqian'],
  newnote: ['sj', 'suishouji'],
  'vpn-switch': ['vpn', '切换vpn'],
  network: ['wl', '网络诊断'],
  vault: ['mm', '密码'],
  settings: ['sz'],
};

export function usage(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem('roc:command-use') || '{}') ?? {};
  } catch {
    return {};
  }
}
export function recordUse(id: string) {
  if (id.includes(':')) return;
  const scores = usage();
  for (const key of Object.keys(scores)) scores[key] *= 0.93;
  scores[id] = (scores[id] || 0) + 1;
  try {
    localStorage.setItem('roc:command-use', JSON.stringify(scores));
  } catch {}
}
