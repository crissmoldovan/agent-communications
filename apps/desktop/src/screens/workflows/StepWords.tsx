/**
 * A step in plain words (0.37 round 3 §1.9), as every place that names one shows it: the canvas's boxes, the properties,
 * the test cases, Describe it's questions and its "Talking about" chip. The words are `stepSentence`'s — `describeStep`'s
 * — in their parts: this app's own words as they are, a value (an id, a judge's name, an account, shown by its alias)
 * emphasised, and what an author or a model wrote (a notice's text, a judge's question, a folder) as outside text. A
 * draft Describe it brings back is a model's words, so nothing in a step's sentence is ever read as markup.
 */
import type { AccountNames } from '../../account-aliases.ts';
import { aliasOf } from '../../account-aliases.ts';
import { OutsideText } from '../../components/OutsideText.tsx';
import { UntrustedText } from '../../components/UntrustedText.tsx';
import type { RulePart } from '../../events-rules.ts';
import { PersonOr } from '../../people-names.tsx';

export function StepWords({ parts, names }: { parts: readonly RulePart[]; names: AccountNames }) {
  return (
    <span data-slot="step-sentence">
      {parts.map((part, index) => {
        // The parts come in the sentence's order and never move: their place is what tells two equal ones apart.
        const key = `${index}-${part.kind}`;
        // A Slack user's id is said as their name, where the People list knows it (owner feedback 2026-10-30).
        if (part.kind === 'untrusted')
          return (
            <span key={key} data-part="untrusted">
              <PersonOr text={part.text} fallback={<OutsideText text={part.text} />} />
            </span>
          );
        if (part.kind === 'value')
          return (
            <strong key={key} data-part="value" className="font-medium">
              <PersonOr text={part.text} fallback={<UntrustedText text={aliasOf(names, part.text)} />} />
            </strong>
          );
        return <UntrustedText key={key} text={part.text} />;
      })}
    </span>
  );
}
