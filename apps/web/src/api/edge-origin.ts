// Only the public build may send tokens to a shared CloudFront distribution.
export function edgeOriginAllowed(origin: unknown, config: { publicSite?: boolean; apiOrigin?: string; conversationOrigin?: string } = {
  publicSite: import.meta.env.VITE_PUBLIC_SITE === "true",
  apiOrigin: import.meta.env.VITE_API_ORIGIN,
  conversationOrigin: import.meta.env.VITE_CONVERSATION_ORIGIN,
}) {
  return config.publicSite === true && typeof origin === "string" &&
    /^https:\/\/d[a-z0-9]+\.cloudfront\.net$/.test(origin) &&
    config.apiOrigin === origin && config.conversationOrigin === origin;
}
