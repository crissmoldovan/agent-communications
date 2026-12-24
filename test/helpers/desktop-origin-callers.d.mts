export interface OriginCaller {
  readonly file: string;
  readonly within: string;
  readonly check: string;
  readonly what: string;
  readonly agentComms: 'yes' | 'as its caller says';
  readonly sessionBoard: 'yes' | 'no' | 'as its caller says';
  readonly runs: readonly (readonly string[])[];
  readonly uses?: number;
  readonly leavesOut?: true;
}
export const ORIGIN_CALLERS: readonly OriginCaller[];
export function callersIn(folder: string): readonly OriginCaller[];
