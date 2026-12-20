import { getCurrentWindow } from '@tauri-apps/api/window';
import { createRoot } from 'react-dom/client';

// A pin owns its WebView. Keep the vault, network tools and editor out of its load path.
if ('__TAURI_INTERNALS__' in window && getCurrentWindow().label.startsWith('screenshot-float-')) {
  void import('./ScreenshotFloat').then(({ ScreenshotFloat }) => {
    createRoot(document.getElementById('root')!).render(<ScreenshotFloat />);
  });
} else {
  void import('./main');
}
