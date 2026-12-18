import { UntrustedText } from '../UntrustedText.tsx';

/** What went wrong with a row's or a dialog's last action, as the CLI or the app said it. */
export function SetupProblem({ problem }: { problem: { message: string; hint: string | null } | null }) {
  if (problem === null) return null;
  return (
    <div role="alert" className="flex flex-col gap-(--cue-space-1)">
      <p className="text-danger">
        <UntrustedText text={problem.message} />
      </p>
      {problem.hint === null ? null : (
        <p className="text-fg-muted">
          <UntrustedText text={problem.hint} />
        </p>
      )}
    </div>
  );
}
