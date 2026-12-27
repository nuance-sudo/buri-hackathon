// OpenWiki's ChatGPT transport uses global fetch. Count requests before sending.
const { appendFileSync, readFileSync } = require('node:fs');
const log = process.env.WIKI_ATTEMPTS;
const request = globalThis.fetch;
let count = readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
const stop = (reason) => {
  console.error('OpenWiki stopped:', reason);
  process.exit(1);
};
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input.url ?? input);
  if (url.hostname !== 'chatgpt.com' && url.hostname !== 'auth.openai.com') {
    return request(input, options);
  }
  if (count >= 100) stop('request limit');
  appendFileSync(log, new Date().toISOString() + ' ' + ++count + '\n');
  const signals = [AbortSignal.timeout(180000), options.signal ?? input.signal].filter(Boolean);
  const response = await request(input, { ...options, signal: AbortSignal.any(signals) })
    .catch(() => stop('network error'));
  if (response.status >= 400) stop(response.status);
  return response;
};
