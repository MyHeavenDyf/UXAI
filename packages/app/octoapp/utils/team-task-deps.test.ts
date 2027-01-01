import { describe, expect, test } from "bun:test"
import { dependencyCycle, parseDependencyInput } from "./team-task-deps"

const tasks = [
  { id: "a", blockedBy: [] },
  { id: "b", blockedBy: ["a"] },
  { id: "c", blockedBy: ["b"] },
]

describe("C10 team task dependencies", () => {
  test("a self dependency is a cycle", () => {
    expect(dependencyCycle(tasks, "a", ["a"])).toBe(true)
  })

  test("a dependency that transitively reaches the task is a cycle", () => {
    // a → c would make a depend on c, which depends on b, which depends on a.
    expect(dependencyCycle(tasks, "a", ["c"])).toBe(true)
    expect(dependencyCycle(tasks, "b", ["c"])).toBe(true)
  })

  test("an acyclic dependency set is accepted", () => {
    expect(dependencyCycle(tasks, "c", ["a"])).toBe(false)
    expect(dependencyCycle(tasks, "a", [])).toBe(false)
    expect(dependencyCycle(tasks, "a", ["unknown-task"])).toBe(false)
  })

  test("the operator's input is parsed into unique ids", () => {
    expect(parseDependencyInput("a, b  a\nc，d")).toEqual(["a", "b", "c", "d"])
    expect(parseDependencyInput("   ")).toEqual([])
  })
})
