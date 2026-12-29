import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Provider } from "@/provider/provider"
import { ProviderID } from "@/provider/schema"
import { AppRuntime } from "@/effect/app-runtime"
import { selectRefineModel } from "@/studio/studio-text-model"
import { provideTestInstance, tmpdir } from "../fixture/fixture"

test("rank text-only before vision, then small before regular, within enabled candidates", async () => {
  const ids = ["regular-vision", "claude-haiku-4-5-vision", "regular-text", "gpt-5-nano-text", "alternate-text"]
  await using dir = await tmpdir({
    config: {
      provider: {
        localtest: {
          name: "Local",
          npm: "@ai-sdk/openai-compatible",
          options: { apiKey: "test", baseURL: "http://127.0.0.1:1" },
          models: Object.fromEntries(
            ids.map((id) => [
              id,
              {
                name: id,
                modalities: { input: id.endsWith("vision") ? ["text", "image"] : ["text"], output: ["text"] },
                limit: { context: 10000, output: 1000 },
              },
            ]),
          ),
        },
      },
    },
  })
  await provideTestInstance({
    directory: dir.path,
    fn: async () => {
      const providerID = "localtest"
      const select = (list: string[], current = ids[1], configured?: string, disabled: string[] = []) =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            return yield* selectRefineModel(
              yield* Provider.Service,
              new Set(disabled),
              list.map((modelID) => ({ providerID, modelID })),
              { providerID, id: current },
              configured,
            )
          }),
        )
      for (const count of [4, 3, 2, 1]) {
        const result = await select(ids.slice(0, count))
        expect(String(result.model.id)).toBe(ids[count - 1])
        expect(result.tier).toBe(5 - count)
      }
      expect(String((await select(ids.slice(0, 3), ids[1], "localtest/" + ids[1])).model.id)).toBe(ids[2])
      expect(String((await select([ids[2], ids[4]], ids[4])).model.id)).toBe(ids[4])
      for (const configured of ["localtest/" + ids[1], "localtest/missing", "disabled/test"]) {
        const result = await select(ids, ids[2], configured, ["disabled"])
        expect(String(result.model.id)).toBe(ids[3])
        expect(result.tier).toBe(1)
      }
      expect(String((await select(ids, ids[3], "localtest/" + ids[4])).model.id)).toBe(ids[4])
      expect((await select([ids[2], ids[2]])).count).toBe(1)
      await expect(select([])).rejects.toThrow("no_eligible_model")
      await expect(select(ids, ids[0], undefined, [providerID])).rejects.toThrow()
      const first = await AppRuntime.runPromise(
        Effect.gen(function* () {
          const provider = yield* Provider.Service
          return yield* provider.getSmallModel(ProviderID.make(providerID))
        }),
      )
      expect(String(first?.id)).toBe(ids[1])
    },
  })
}, 30000)
