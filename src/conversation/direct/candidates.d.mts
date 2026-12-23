export type Span = { id: string; sentence: string; start: number; end: number; text: string };
export function dictionary(): Promise<unknown>;
export function candidates(text: string): Promise<{
  sentences: { id: string; span: string; text: string }[];
  words: Span[];
}>;
