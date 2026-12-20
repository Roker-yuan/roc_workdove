import { getCurrentWindow } from '@tauri-apps/api/window';
import { createRoot } from 'react-dom/client';
import './button-focus.css';

// A dialog can autofocus a button even when opened by a mouse or a native event.
const root = document.documentElement;
window.addEventListener(
  'keydown',
  (event) => {
    if (event.key === 'Tab' || event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') {
      root.setAttribute('data-keyboard-nav', '');
    }
  },
  true,
);
window.addEventListener('pointerdown', () => root.removeAttribute('data-keyboard-nav'), true);

// A pin owns its WebView. Keep the vault, network tools and editor out of its load path.
if ('__TAURI_INTERNALS__' in window && getCurrentWindow().label.startsWith('screenshot-float-')) {
  void import('./ScreenshotFloat').then(({ ScreenshotFloat }) => {
    createRoot(document.getElementById('root')!).render(<ScreenshotFloat />);
  });
} else if ('__TAURI_INTERNALS__' in window && getCurrentWindow().label === 'launcher') {
  void import('./Launcher').then(({ Launcher }) => {
    createRoot(document.getElementById('root')!).render(<Launcher />);
  });
} else {
  void import('./main');
}
