/**
 * R-154 (defence in depth): whether the page is hosted on `opencode.ai`.
 *
 * `entry.tsx` used `hostname.includes("opencode.ai")`, which an attacker-owned
 * `opencode.ai.<attacker>` host also satisfies — that host would then be told
 * to talk to `http://localhost:4096`. Only the apex and its subdomains count.
 */
export function isOpencodeHostedHostname(hostname: string) {
  return hostname === "opencode.ai" || hostname.endsWith(".opencode.ai")
}
