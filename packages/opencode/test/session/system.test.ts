import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import type { Agent } from "../../src/agent/agent"
import { NamedError } from "@opencode-ai/core/util/error"
import { Skill } from "../../src/skill"
import { Permission } from "../../src/permission"
import { SystemPrompt } from "../../src/session/system"
import { testEffect } from "../lib/effect"

const skills: Skill.Info[] = [
  ...["octoAgentDesignResourceLibrary", "resourceLibrary"].map((name) => ({
    name, description: "Design resources", location: `/tmp/${name}/SKILL.md`, content: "resources",
  })),
  {
    name: "zeta-skill",
    description: "Zeta skill.",
    location: "/tmp/zeta-skill/SKILL.md",
    content: "# zeta-skill",
  },
  {
    name: "alpha-skill",
    description: "Alpha skill.",
    location: "/tmp/alpha-skill/SKILL.md",
    content: "# alpha-skill",
  },
  {
    name: "middle-skill",
    description: "Middle skill.",
    location: "/tmp/middle-skill/SKILL.md",
    content: "# middle-skill",
  },
]

const build: Agent.Info = {
  name: "build",
  mode: "primary",
  permission: Permission.fromConfig({ "*": "allow" }),
  options: {},
}

const it = testEffect(
  SystemPrompt.layer.pipe(
    Layer.provide(
      Layer.succeed(
        Skill.Service,
        Skill.Service.of({
          get: (name) => Effect.succeed(skills.find((skill) => skill.name === name)),
          getMany: (names) =>
            Effect.succeed(names.map((n) => skills.find((s) => s.name === n)).filter((s): s is (typeof skills)[number] => s !== undefined)),
          all: () => Effect.succeed(skills),
          files: () => Effect.succeed([]),
          dirs: () => Effect.succeed([]),
          available: () => Effect.succeed(skills),
          refresh: () => Effect.void,
        }),
      ),
    ),
  ),
)

describe("session.system", () => {
  it.effect("excluding design libraries is local to the current request", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const standalone = yield* prompt.skills(build, true)
      const ordinary = yield* prompt.skills(build)
      expect(standalone).toContain("alpha-skill")
      for (const name of ["octoAgentDesignResourceLibrary", "resourceLibrary"]) {
        expect(standalone).not.toContain(name)
        expect(ordinary).toContain(name)
      }
    }),
  )

  it.effect("skills output is sorted by name and stable across calls", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const first = yield* prompt.skills(build)
      const second = yield* prompt.skills(build)
      const output = first ?? (yield* Effect.fail(new NamedError.Unknown({ message: "missing skills output" })))

      expect(first).toBe(second)

      const alpha = output.indexOf("<name>alpha-skill</name>")
      const middle = output.indexOf("<name>middle-skill</name>")
      const zeta = output.indexOf("<name>zeta-skill</name>")

      expect(alpha).toBeGreaterThan(-1)
      expect(middle).toBeGreaterThan(alpha)
      expect(zeta).toBeGreaterThan(middle)
    }),
  )
})
