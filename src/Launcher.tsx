import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Palette, initialUI, type NoteInfo } from './Workspace';
import './style.css';
import './themes.css';
import './desktop.css';
import './studio.css';
import './workspace-design.css';

type Snapshot = { appearance?: string; unlocked: boolean; shortcut: string; pins: { id: string; text: string }[] };
export function Launcher() {
  const [data, set] = useState<Snapshot & { notes: NoteInfo[]; ui: ReturnType<typeof initialUI> }>();
  const [error, fail] = useState('');
  useEffect(() => {
    let seq = 0;
    function clear() {
      ++seq;
      set(undefined);
      fail('');
    }
    async function open() {
      clear();
      const request = seq;
      const ui = initialUI();
      try {
        const snapshot = await invoke<Snapshot>('launcher_data', { private: !!ui.hideItems });
        const notes = snapshot.unlocked ? await invoke<NoteInfo[]>('list_quick_notes', { titlesOnly: true }) : [];
        if (request === seq) set({ ...snapshot, notes, ui });
      } catch {
        if (request === seq) fail('无法读取工作区，请按 Esc 关闭后重试。');
      }
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]'))
        void invoke('launcher_action', { action: '' });
    }
    window.addEventListener('keydown', key);
    const events = [listen('launcher-open', open), listen('launcher-dismiss', clear)];
    void Promise.all(events).then(async () => {
      if (!seq && (await getCurrentWindow().isVisible())) void open();
    });
    return () => {
      ++seq;
      window.removeEventListener('keydown', key);
      events.forEach((p) => void p.then((stop) => stop()));
    };
  }, []);
  const run = (action: string) => {
    set(undefined);
    void invoke('launcher_action', { action }).catch(() => fail('执行失败，请重新打开面板。'));
  };
  if (!data) return <p role="status">{error}</p>;
  const { ui, unlocked, pins, notes, shortcut } = data;
  const light = matchMedia('(prefers-color-scheme: light)').matches;
  const theme = ui.follow
    ? light
      ? ui.lightSkin || 'paper'
      : ui.darkSkin || 'obsidian'
    : (ui.skin ?? (data.appearance === 'gold_noir' ? 'obsidian' : data.appearance || 'obsidian'));
  return (
    <div className="desktop5 workspace launcher" data-appearance={theme}>
      <Palette
        board={{ notes: pins }}
        status={{ unlocked, settings: { capture: { shortcut } } }}
        ui={ui}
        notes={notes}
        action={run}
        close={() => run('')}
        standalone
      />
    </div>
  );
}
