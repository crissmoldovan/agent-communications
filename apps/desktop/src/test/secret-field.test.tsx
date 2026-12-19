import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SecretField } from '../components/SecretField.tsx';
import { heldByReact } from './react-held.ts';

/*
 * The field a Slack app's client secret or a Resend key is typed into (0.37.0, DA18): the secret is handed on once, after
 * the input is emptied, and nothing of it stays on the page or in React's state (the security review of phase 7a, LOW-2).
 * A made-up secret only.
 */

const SECRET = 'fake-secret-123';

describe('SecretField', () => {
  it('hands the secret on once, empties the input first, and keeps nothing of it on the page or in React', () => {
    const handed: string[] = [];
    const onSecret = vi.fn((secret: string) => {
      // By the time the caller has it, the input no longer does.
      expect((screen.getByLabelText('Client secret') as HTMLInputElement).value).toBe('');
      handed.push(secret);
    });
    const { container } = render(<SecretField name="slack-client-secret" label="Client secret" onSecret={onSecret} />);
    const input = screen.getByLabelText('Client secret') as HTMLInputElement;
    expect(input.type).toBe('password');
    fireEvent.change(input, { target: { value: `  ${SECRET}  ` } });
    // As Enter submits it: the key, then the form's submit.
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    fireEvent.submit(input.form as HTMLFormElement);
    expect(handed).toEqual([SECRET]);
    expect(input.value).toBe('');
    expect(container.textContent).not.toContain(SECRET);
    expect(input.getAttribute('value') ?? '').not.toContain(SECRET);
    const held = heldByReact(container);
    expect(held.length).toBeGreaterThan(0);
    expect(held.filter((text) => text.includes(SECRET))).toEqual([]);
    // An empty input hands nothing on.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSecret).toHaveBeenCalledTimes(1);
  });
});
