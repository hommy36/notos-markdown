import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Minus, Square, Copy, X } from 'lucide-react';

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = getCurrentWindow();
    let alive = true;
    const sync = async () => {
      try {
        const value = await win.isMaximized();
        if (alive) setMaximized(value);
      } catch {
        /* ignore */
      }
    };
    void sync();
    const unlisten = win.onResized(() => void sync());
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, []);

  const win = getCurrentWindow();
  return (
    <div className="notos-wincontrols">
      <button type="button" className="notos-winbtn" aria-label="最小化" onClick={() => void win.minimize()}>
        <Minus size={14} />
      </button>
      <button
        type="button"
        className="notos-winbtn"
        aria-label={maximized ? '还原' : '最大化'}
        onClick={() => void win.toggleMaximize()}
      >
        {maximized ? <Copy size={12} /> : <Square size={12} />}
      </button>
      <button type="button" className="notos-winbtn is-close" aria-label="关闭" onClick={() => void win.close()}>
        <X size={14} />
      </button>
    </div>
  );
}
