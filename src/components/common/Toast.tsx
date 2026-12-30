import { useToastStore } from '../../stores/toastStore';

export function ToastHost() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);
  if (toasts.length === 0) return null;
  return (
    <div className="notos-toasts">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={`notos-toast is-${toast.kind}`}
          onClick={() => dismiss(toast.id)}
          role="status"
        >
          {toast.message}
        </div>
      ))}
    </div>
  );
}
