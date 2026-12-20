// Diagnostics for the sidebar read-path contract: non-execution requests must
// never call InstanceStore.load or run instance bootstrap. Tests reset this
// monitor immediately before issuing the request under test.
let loads = 0
let bootstraps = 0

export function recordLoad() {
  loads++
}

export function recordBootstrap() {
  bootstraps++
}

export function snapshot() {
  return { loads, bootstraps }
}

export function reset() {
  loads = 0
  bootstraps = 0
}

export * as InstanceLoadMonitor from "./instance-load-monitor"
