/**
 * A secret the person types in the app (0.37.0, screens rework §8, DA18): a Slack app's client secret or a Resend key,
 * as AI accounts takes a provider's key. A bare password input, outside Base UI's Field, whose validation would keep the
 * value in React state on Enter (the security review of phase 7a, LOW-2): the secret never sits in the window's state, is
 * read from the input only as it is handed on, and the input is emptied first. Whoever uses it hands the secret to Rust,
 * which gives it to the channel on stdin (`provider_key_set`'s pattern; the channel's `--key-stdin` or `--secret-stdin`,
 * read only from the app itself) — never argv, a log or a setting.
 */
import { Button } from '@cueplusplus/ui';
import { type FormEvent, useId, useRef } from 'react';

export const SECRET_FIELD_COPY = {
  save: 'Save',
} as const;

export function SecretField({
  name,
  label,
  placeholder,
  saveLabel = SECRET_FIELD_COPY.save,
  busy = false,
  onSecret,
}: {
  /** The input's name: `slack-client-secret`, `resend-key`. */
  name: string;
  label: string;
  placeholder?: string | undefined;
  saveLabel?: string | undefined;
  busy?: boolean | undefined;
  /** Called with the secret once, after the input is emptied; the caller hands it on and keeps no copy. */
  onSecret: (secret: string) => void;
}) {
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const hand = (event: FormEvent) => {
    event.preventDefault();
    const secret = field.current?.value.trim() ?? '';
    if (field.current !== null) field.current.value = '';
    if (secret !== '') onSecret(secret);
  };
  return (
    <form className="flex flex-wrap items-end gap-(--cue-space-2)" onSubmit={hand} data-slot="secret-field">
      <div className="flex min-w-64 flex-1 flex-col gap-(--cue-space-1)">
        <label htmlFor={id} className="text-(length:--cue-text-ui) text-fg-subtle">
          {label}
        </label>
        <input
          id={id}
          ref={field}
          name={name}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          className="h-8 rounded-control border border-border bg-bg px-(--cue-space-2) text-(length:--cue-text-body) text-fg outline-none focus-visible:border-accent"
        />
      </div>
      <Button type="submit" size="sm" loading={busy} disabled={busy}>
        {saveLabel}
      </Button>
    </form>
  );
}
