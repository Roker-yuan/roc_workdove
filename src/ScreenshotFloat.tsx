import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Copy } from 'lucide-react';

export function ScreenshotFloat() {
  const [image, setImage] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    void invoke<string>('floating_screenshot').then(setImage).catch(() => setNotice('无法打开贴图。'));
  }, []);
  return <section className="screenshot-float" aria-label="截图贴图">
    {image && <img src={image} alt="置顶截图" draggable={false}/>}
    <footer><span role="status">{notice}</span><button className="secondary compact" disabled={!image}
      onClick={() => void invoke('copy_floating_screenshot').then(() => setNotice('已复制')).catch(() => setNotice('复制失败'))}>
      <Copy size={14}/>复制图片</button></footer>
  </section>;
}
