export const mode = process.env.VOICE_MODE ?? "v2-clean";
if (!["v1", "v2", "v2-words", "v2-clean"].includes(mode)) throw Error("Invalid VOICE_MODE");
export const v2 = mode !== "v1";
