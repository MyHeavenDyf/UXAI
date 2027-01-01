export const baseline = {
  previous: "3d7ea3d90da5fe3187c75064719e58cd5655b4bc",
  // Product-code commit this harness targets (DSH 0.4.0-rc.2 upgrade). The actual
  // HEAD of every run is recorded separately and must descend from this commit.
  candidate: "a9352939cc74061b6e7fea14abbba94c622e0b98",
  // The run is per machine (V1.1 §1): derive the platform from the host instead
  // of pinning another machine's, so a shared checkout can be verified on the
  // machine that actually builds and installs the package.
  platform: process.platform + "-" + process.arch,
  dsh: "0.4.0-rc.2",
  node: "24.23.0",
  bun: "1.3.13",
  model: "test-model",
}

// Local candidate only. H17 is H07-C/D. Each token is an independently reported variant.
const plan = {
  H01: "edit-and-test",
  H02: "switch-stream late-reply",
  H03: "allow deny stop-pending late-approval",
  H04: "make-first insight-first reversed-children",
  H05: "partial-failure stop-while-waiting",
  H06: "before-first after-prefix missing-finish",
  H07: "A B-query B-unknown C D E",
  H08: "truncated missing-required wrong-type valid-empty",
  H09: "embedded-429 unauthorized forbidden overload cancel",
  H10: "pause restart continue disarmed make-timeout insight-timeout clear",
  H11: "upload next-empty interleaved invalid cancel queued goal-resume",
  H12: "compact first middle last failed cancel rollback-confirm rollback-cancel",
  H13: "late-A direct-B checked-B double-click same-name directory profile reject reopen",
  H14: "mcp-reconnect disable reload ptc cancel",
  H15: "initial restart-second cleanup",
  H16: "manual auto image small-context",
  H18: "dsh-running dsh-before-ack service-running service-before-ack",
  H19: "double-click resubmit independent-identical",
  H20: "switch close restart late-approval",
  H21: "quota readonly partial",
  U01: "signed-in signed-out reload untrusted-origin",
  U02: "background foreground guide cancel reject switch-directory make-control",
  U03: "cross-page end-only tail-boundary out-of-window same-name reconnect",
  U04: "single long identical over-100k reconnect",
  U05: "partial-failure retry",
  U06: "preview refresh restart",
  U07: "large-tree hidden cancel denied granted regrant exhausted transient",
  U08: "stop resend refresh reopen",
  U09: "upgrade restore",
  U10: "review revise reject confirm",
  U11: "expired renew switch",
  U12: "wake network proxy",
  U13: "reading writing committed",
}
const replay = ["H02", "H04", "H06", "H11", "H13", "H20", "U02", "U03", "U04", "U08"]
const browser = ["H01", "H02", "H03", "H04", "H06", "H07", "H10", "H11", "H12", "H13", "H19", "H20"]
const desktop = ["H01", "H03", "H07", "H18", "U02", "U06", "U08"]
const packaged = ["U01", "U07", "U09", "U11", "U12", "U13"]
export const manifest = Object.entries(plan).flatMap(([id, names]) => {
  const layers = [
    id.startsWith("H") ? "H2" : packaged.includes(id) ? "U2" : "U1",
    ...(replay.includes(id) ? ["H1"] : []),
    ...(browser.includes(id) ? ["U1"] : []),
    ...(desktop.includes(id) ? ["U2"] : []),
  ]
  return layers.flatMap((layer) => {
    const variants = id === "H18" && layer === "U2" ? names + " desktop-running desktop-before-ack" : names
    return variants
      .split(" ")
      .map((variant) => ({ id, variant, layer, platform: baseline.platform, dsh: baseline.dsh }))
  })
})

export const expected = ["A", "B"].map((worker) => ({
  ...manifest.find((row) => row.id === "H01" && row.layer === "U1")!,
  worker,
}))
export function verify(
  rows: ((typeof expected)[number] & { writes: number; project: string; model: string; node: string })[],
) {
  if (rows.length !== expected.length) throw new Error("missing or extra variant")
  if (new Set(rows.map((row) => row.project)).size !== rows.length) throw new Error("workspace collision")
  for (const item of expected) {
    const row = rows.find((row) => row.worker === item.worker)
    if (
      !row ||
      row.id !== item.id ||
      row.variant !== item.variant ||
      row.layer !== item.layer ||
      row.platform !== item.platform
    )
      throw new Error("missing variant " + item.worker)
    if (row.dsh !== baseline.dsh || row.node !== baseline.node || row.model !== baseline.model)
      throw new Error("runtime mismatch")
    if (row.writes !== 1) throw new Error("unexpected write count")
  }
}
