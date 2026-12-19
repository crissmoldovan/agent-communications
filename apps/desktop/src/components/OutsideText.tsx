import type { ReactNode } from 'react';
import { COPY } from '../copy.ts';
import { splitEnvelopes } from '../envelope.ts';

/**
 * What a sender wrote, inside a line of the app's own words — a subject, a name, a file — as `UntrustedText` shows it,
 * but in the run of the line rather than as a block of its own: each untrusted-content envelope becomes a boxed span,
 * marked From outside for a screen reader and on hover, its content one text node. Text with no envelope (an address
 * core left bare) is one text node too. Nothing here is ever read as markup.
 *
 * The line it sits in carries the visible From outside mark (the Activity screen's timeline), once for all its boxes.
 */
/** A sender's words as one line of at most `max` characters: every run of white space one space, the rest cut with …. */
function oneLineOf(text: string, max: number): string {
  const points = Array.from(text.replace(/\s+/gu, ' ').trim());
  return points.length > max ? `${points.slice(0, max).join('').trimEnd()}…` : points.join('');
}

export function OutsideText({ text, oneLine }: { text: string; oneLine?: number | undefined }) {
  // In a line of the app's own words, a sender's can never break it or read on as the app's (security review of phase
  // 8, LOW-2): one line, cut, boxed.
  const shown = (words: string) => (oneLine === undefined ? words : oneLineOf(words, oneLine));
  return (
    <>
      {splitEnvelopes(text).map((part, index) =>
        part.kind === 'outside' ? (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts come in the text's order and never move.
            key={index}
            data-slot="from-outside"
            title={COPY.fromOutside}
            className="rounded-control border border-border-strong bg-sunken px-(--cue-space-1) box-decoration-clone"
          >
            <span className="sr-only">{`${COPY.fromOutside}: `}</span>
            <span className={oneLine === undefined ? 'whitespace-pre-wrap break-words' : 'break-words'}>
              {shown(part.text)}
            </span>
          </span>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts come in the text's order and never move.
          <span key={index} className={oneLine === undefined ? 'whitespace-pre-wrap break-words' : 'break-words'}>
            {shown(part.text)}
          </span>
        ),
      )}
    </>
  );
}

/**
 * A name someone outside chose — a subscriber's, a target's — inside a line of the app's own words, boxed as
 * `OutsideText` boxes an envelope, whether it came enveloped or bare (the security review of phase 7b, L9): the
 * envelope's content, or the text itself, one text node, marked From outside for a screen reader and on hover.
 */
export function OutsideName({ text }: { text: string }) {
  return (
    <span
      data-slot="from-outside"
      title={COPY.fromOutside}
      className="rounded-control border border-border-strong bg-sunken px-(--cue-space-1) box-decoration-clone"
    >
      <span className="sr-only">{`${COPY.fromOutside}: `}</span>
      <span className="whitespace-pre-wrap break-words">
        {splitEnvelopes(text)
          .map((part) => part.text)
          .join('')}
      </span>
    </span>
  );
}

/** Where a name goes in a line's words, for `withName`: a character no line of the app's holds. */
const NAME_MARK = '\u0000';

/**
 * A line of the app's own words around a name an outsider chose (`words(name)`), the name boxed (`OutsideName`) and the
 * rest the app's text. Each of `words`' strings takes its name once.
 */
export function withName(words: (name: string) => string, name: string): ReactNode {
  const [before = '', after = ''] = words(NAME_MARK).split(NAME_MARK);
  return (
    <>
      {before}
      <OutsideName text={name} />
      {after}
    </>
  );
}

/**
 * A sender's words standing on their own — a message's name, subject or text in its card or its story — rather than in
 * a line of the app's own words: plain text, with no box around it (the owner, 2026-11-13: boxed, every wrapped line
 * and blank line of a message drew as a pill of its own). The block it stands in is the sender's, so it is marked From
 * outside once, for a screen reader and on hover; an envelope's tags never show, and nothing is read as markup.
 */
export function SenderWords({ text }: { text: string }) {
  return (
    <span data-slot="sender-words" title={COPY.fromOutside}>
      <span className="sr-only">{`${COPY.fromOutside}: `}</span>
      <span className="whitespace-pre-wrap break-words">
        {splitEnvelopes(text)
          .map((part) => part.text)
          .join('')}
      </span>
    </span>
  );
}
