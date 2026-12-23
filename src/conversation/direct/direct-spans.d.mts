import type { Span } from "./candidates.mjs";

type Question = { type: string; name: string; instructions: string; choices: { value: string; description: string }[] };
type Pick = { field: string; op: string; meaning?: string; span: string };
type Choice = { choice: string; confidence: number | null };

export class InvalidDirectAnswer extends Error {}
export function extractDirect(input: object, event: { first: Record<string, Choice>; candidates: string[] },
  options: {
    sentences: { id: string; span: string; text: string }[];
    words: Span[];
    purpose: Question;
    decide: (input: unknown, questions: Question[]) => Promise<unknown>;
  }): Promise<{ ask: true } | { purpose: string; picks: Pick[] }>;
