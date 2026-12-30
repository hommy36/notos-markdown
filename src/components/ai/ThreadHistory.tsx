import { useState } from 'react';
import { History, Trash2 } from 'lucide-react';
import { CLI_LABEL } from '../../types/ai';
import { useAiStore } from '../../stores/aiStore';
import { IconButton } from '../common/Button';
import { Popover } from '../common/Popover';
import { AgentIcon } from './AgentIcon';

function formatTime(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = pad(date.getHours()) + ':' + pad(date.getMinutes());
  if (date.toDateString() === now.toDateString()) return time;
  return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + time;
}

export function ThreadHistory() {
  const [open, setOpen] = useState(false);
  const threads = useAiStore((s) => s.threads);
  const activeThreadId = useAiStore((s) => s.activeThreadId);
  const selectThread = useAiStore((s) => s.selectThread);
  const deleteThread = useAiStore((s) => s.deleteThread);
  const sorted = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);

  return (
    <div className="notos-popover-anchor">
      <IconButton
        label="历史会话"
        className={open ? 'is-active' : ''}
        onClick={() => setOpen((v) => !v)}
      >
        <History size={15} />
      </IconButton>
      <Popover open={open} onClose={() => setOpen(false)} align="right">
        <div className="notos-ai-history">
          <div className="notos-ai-history-title">历史会话</div>
          {sorted.length === 0 ? (
            <div className="notos-ai-history-empty">还没有会话记录</div>
          ) : (
            <div className="notos-ai-history-list">
              {sorted.map((thread) => (
                <div
                  key={thread.id}
                  className={
                    'notos-ai-history-item' + (thread.id === activeThreadId ? ' is-active' : '')
                  }
                >
                  <button
                    type="button"
                    className="notos-ai-history-main"
                    title={thread.title}
                    onClick={() => {
                      selectThread(thread.id);
                      setOpen(false);
                    }}
                  >
                    <AgentIcon cli={thread.cli} size={13} className="notos-ai-history-icon" />
                    <span className="notos-ai-history-text">
                      <span className="notos-ai-history-name">{thread.title || '新会话'}</span>
                      <span className="notos-ai-history-meta">
                        {CLI_LABEL[thread.cli]} · {formatTime(thread.updatedAt)}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="notos-ai-history-del"
                    title="删除会话"
                    aria-label="删除会话"
                    onClick={(event) => {
                      event.stopPropagation();
                      deleteThread(thread.id);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Popover>
    </div>
  );
}
