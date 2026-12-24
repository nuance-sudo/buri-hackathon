export const question: { type: string; name: string; instructions: string; choices: {value:string; description:string}[] };
export function gate(text: string, risk: string | undefined, history: readonly unknown[]): string | undefined;
