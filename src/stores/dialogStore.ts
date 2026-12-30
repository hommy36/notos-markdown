import { create } from 'zustand';

export interface DialogAction {
  id: string;
  label: string;
  kind?: 'primary' | 'danger' | 'default';
}

export interface DialogInputOptions {
  defaultValue?: string;
  placeholder?: string;
}

export interface DialogRequest {
  title: string;
  message: string;
  actions: DialogAction[];
  input?: DialogInputOptions;
  resolve: (actionId: string, value?: string) => void;
}

interface DialogState {
  current: DialogRequest | null;
  ask(request: Omit<DialogRequest, 'resolve'>): Promise<string>;
  prompt(title: string, message: string, options?: DialogInputOptions): Promise<string | null>;
  answer(actionId: string, value?: string): void;
}

export const useDialogStore = create<DialogState>()((set, get) => ({
  current: null,
  ask(request) {
    return new Promise<string>((resolve) => {
      const previous = get().current;
      if (previous) previous.resolve('cancel');
      set({ current: { ...request, resolve: (actionId) => resolve(actionId) } });
    });
  },
  prompt(title, message, options) {
    return new Promise<string | null>((resolve) => {
      const previous = get().current;
      if (previous) previous.resolve('cancel');
      set({
        current: {
          title,
          message,
          input: options ?? {},
          actions: [
            { id: 'cancel', label: '取消' },
            { id: 'confirm', label: '确定', kind: 'primary' },
          ],
          resolve: (actionId, value) => {
            if (actionId === 'confirm') resolve(value ?? '');
            else resolve(null);
          },
        },
      });
    });
  },
  answer(actionId, value) {
    const current = get().current;
    if (!current) return;
    set({ current: null });
    current.resolve(actionId, value);
  },
}));

export function askDialog(
  title: string,
  message: string,
  actions: DialogAction[],
): Promise<string> {
  return useDialogStore.getState().ask({ title, message, actions });
}

export function promptDialog(
  title: string,
  message: string,
  defaultValue = '',
  placeholder = '',
): Promise<string | null> {
  return useDialogStore.getState().prompt(title, message, { defaultValue, placeholder });
}
