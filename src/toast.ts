type Listener = (msg: { text: string; error: boolean }) => void;
const listeners = new Set<Listener>();

export function toast(text: string) {
  for (const fn of listeners) fn({ text, error: false });
}
export function toastError(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  for (const fn of listeners) fn({ text, error: true });
}
export function subscribeToast(fn: Listener) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
