import type { KeyboardEvent } from 'react';

// Only move focus. Enter/Space activate the button, including when an editor
// has a pending save or a record requires another password check.
export function listNavigation(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > button:enabled'));
  const index = buttons.findIndex((button) => button.contains(event.target as Node));
  if (index < 0) return;
  event.preventDefault();
  const last = buttons.length - 1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : index + (event.key === 'ArrowDown' ? 1 : -1);
  buttons[Math.max(0, Math.min(last, next))].focus();
}
