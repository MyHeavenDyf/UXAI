/**
 * Test-only fake LLM adapter for DeepSeek Harness.
 *
 * Registers provider `octo-fake` through `ctx.llm.registerAdapter` and streams a
 * scripted response, so runtime contract tests can exercise complete turns
 * without provider credentials (TEST_PLAN §1 requires a fake/replay adapter).
 *
 * Script (env `OCTO_FAKE_SCRIPT`, JSON):
 *   { mode: "text", text, chunkSize, delayMs }   — streamed text
 *   { mode: "tool", tool, arguments }            — one tool call
 * Writes to stderr only: the sdk profile reserves stdout for protocol frames.
 */

export const name = 'octo-fake-llm'
export const inject = ['llm']

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function readScript() {
  try {
    return JSON.parse(process.env.OCTO_FAKE_SCRIPT ?? '{"mode":"text"}')
  } catch {
    return { mode: 'text' }
  }
}

export function apply(ctx) {
  const script = readScript()

  const adapter = {
    providerInfo: (provider) => ({ id: provider, name: 'Octo Fake' }),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_provider, _model, image) => ({ width: image.width, height: image.height, maxBytes: image.bytes }),
    listModels: async (provider) => [{ provider, id: 'fake-1', name: 'Fake 1', inputModalities: ['text', 'image'] }],
    resolveModel: async (provider, id) => ({
      provider,
      id,
      name: id,
      inputModalities: ['text', 'image'],
      context: { contextWindow: 100_000 },
    }),
    prepareCall: async (provider, id) => ({
      model: await adapter.resolveModel(provider, id),
      stream: (options) => adapter.stream(options),
    }),
    async *stream(options) {
      if (script.mode === 'tool') {
        const id = script.callId ?? 'call_fake_1'
        const name = script.tool ?? 'working_directory'
        const args = script.arguments ?? '{}'
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }

      const text = script.text ?? 'OK'
      const chunkSize = script.chunkSize ?? 4
      const delayMs = script.delayMs ?? 0
      yield { type: 'block-start', index: 0, blockType: 'text' }
      for (let i = 0; i < text.length; i += chunkSize) {
        if (options.signal?.aborted === true) {
          yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'aborted by signal', code: 'ABORTED' } } }
          return
        }
        if (delayMs > 0) await sleep(delayMs)
        yield { type: 'text-delta', index: 0, text: text.slice(i, i + chunkSize) }
      }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length, totalTokens: 10 + text.length } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  ctx.llm.registerAdapter(['octo-fake'], adapter)
}
