import { useEffect, useRef, useState } from 'react';
import { useDialogStore } from '../../stores/dialogStore';
import { Button } from './Button';

export function ModalHost() {
  const current = useDialogStore((s) => s.current);
  const answer = useDialogStore((s) => s.answer);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!current) return;
    if (current.input) {
      setValue(current.input.defaultValue ?? '');
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') answer('cancel');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, answer]);

  if (!current) return null;
  return (
    <div className="notos-modal-backdrop" onMouseDown={() => answer('cancel')}>
      <div className="notos-modal" role="dialog" aria-modal="true" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="notos-modal-title">{current.title}</h2>
        {current.message ? <p className="notos-modal-message">{current.message}</p> : null}
        {current.input ? (
          <input
            ref={inputRef}
            className="notos-input notos-modal-input"
            value={value}
            placeholder={current.input.placeholder}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                answer('confirm', value);
              }
            }}
          />
        ) : null}
        <div className="notos-modal-actions">
          {current.actions.map((action) => (
            <Button
              key={action.id}
              variant={action.kind === 'primary' ? 'primary' : action.kind === 'danger' ? 'danger' : 'default'}
              onClick={() => answer(action.id, current.input ? value : undefined)}
            >
              {action.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
