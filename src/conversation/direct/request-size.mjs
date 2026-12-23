// Share serialization with the actual provider, including the escaped JSON input.
export function decisionBody(input, questions) {
  return JSON.stringify({ model: "gpt-6-luna", input: JSON.stringify(input), questions });
}

// Decisions allows 255 choices per question. The byte cap is local to this trial.
export const directLimits = { choices: 255, bytes: 128 * 1024 };

export function measureBatch(event, input, questions) {
  const request = {
    bytes: Buffer.byteLength(decisionBody(input, questions)),
    questions: questions.length,
    maxChoices: Math.max(...questions.map(q => q.choices.length)),
  };
  event.requests.push(request);
  if (request.maxChoices > directLimits.choices) request.blocked = "choiceLimit";
  else if (request.bytes > directLimits.bytes) request.blocked = "bodyLimit";
  if (request.blocked) throw new RangeError(request.blocked);
}
