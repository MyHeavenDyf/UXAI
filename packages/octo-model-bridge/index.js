/**
 * OctoAgent model bridge for DeepSeek Harness.
 *
 * Registers an `LlmAdapter` whose model calls are executed by OctoAgent's own
 * provider layer (AI SDK v6) through the loopback model bridge exposed by
 * `packages/opencode/src/runtime/model-bridge.ts`. The DSH process cannot load
 * OctoAgent's provider stack (Bun, SQLite, instance config), so the plugin only
 * adapts the transport and maps the NDJSON response into `StreamChunk`s.
 *
 * Environment:
 * - `OCTO_MODEL_BRIDGE_URL` / `OCTO_MODEL_BRIDGE_TOKEN` — bridge endpoint
 * - `OCTO_MODEL_BRIDGE_PROVIDERS` — comma-separated provider ids to register
 *   synchronously (otherwise the catalog is fetched and registered asynchronously)
 *
 * stdout belongs to the SDK transport: this plugin writes to stderr only.
 *
 * @module @octo-agent-ai/dsh-model-bridge-plugin
 */

export const name = 'octo-model-bridge'
export const inject = ['llm']

const USER_AGENT = 'octo-agent/0.0.0 (+https://github.com/MyHeavenDyf/UXAI)'

function log(...parts) {
  process.stderr.write('[octo-model-bridge] ' + parts.join(' ') + '\n')
}

async function bridgeRequest(base, token, method, route, body, signal) {
  const response = await fetch(base + route, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`model bridge ${method} ${route} failed (${response.status}): ${text.slice(0, 400)}`)
  }
  return response
}

function createAdapter(base, token, catalog) {
  const providerNames = new Map((catalog?.providers ?? []).map((provider) => [provider.id, provider.name]))
  const modelsByProvider = new Map((catalog?.providers ?? []).map((provider) => [provider.id, provider.models ?? []]))

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: providerNames.get(provider) ?? provider }
    },
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_provider, _model, image) => ({ width: image.width, height: image.height, maxBytes: image.bytes }),
    async listModels(provider) {
      const models = modelsByProvider.get(provider) ?? []
      return models.map((model) => ({
        provider,
        id: model.id,
        name: model.name ?? model.id,
        inputModalities: model.inputModalities ?? ['text'],
        context: model.contextWindow ? { contextWindow: model.contextWindow } : undefined,
      }))
    },
    async resolveModel(provider, model) {
      const response = await bridgeRequest(base, token, 'GET', `/runtime/model/resolve?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`)
      const info = await response.json()
      return {
        provider,
        id: info.id ?? model,
        name: info.name ?? model,
        inputModalities: info.inputModalities ?? ['text'],
        ...(info.contextWindow ? { context: { contextWindow: info.contextWindow } } : {}),
        // DSH validates every adapter effort: a non-empty `id` AND `name`, no
        // duplicates. An effort carrying only `id` makes `resolveModel` throw
        // `INVALID_MODEL_REASONING`, which surfaces as HTTP 500 on
        // `POST /session/:id/message` for every reasoning-capable model.
        ...(info.reasoning ? { reasoning: { efforts: [{ id: 'default', name: 'Default' }] } } : {}),
      }
    },
    async prepareCall(provider, model) {
      return {
        model: await adapter.resolveModel(provider, model),
        stream: (options) => adapter.stream(options),
      }
    },
    async *stream(options) {
      const controller = new AbortController()
      const signal = options.signal
      const onAbort = () => controller.abort()
      if (signal) {
        if (signal.aborted) controller.abort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      try {
        const response = await bridgeRequest(
          base,
          token,
          'POST',
          '/runtime/model/stream',
          {
            provider: options.provider,
            model: options.model,
            // The loop stamps the owning session; the bridge uses it to inject
            // the product session's OctoAgent agent persona (fifth/sixth review
            // P0-03). Without it every call looked session-less.
            sessionId: options.sessionId,
            messages: options.messages ?? [],
            tools: (options.tools ?? []).map((definition) => ({
              name: definition.name,
              description: definition.description,
              parameters: definition.parameters,
            })),
            system: options.system,
            temperature: options.temperature,
            maxTokens: options.maxTokens,
            reasoningEffort: options.reasoningEffort,
            // DSH requires attribution headers on every provider request.
            attribution: { 'user-agent': USER_AGENT },
          },
          controller.signal,
        )
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let index = buffer.indexOf('\n')
          while (index >= 0) {
            const line = buffer.slice(0, index).trim()
            buffer = buffer.slice(index + 1)
            index = buffer.indexOf('\n')
            if (!line) continue
            yield JSON.parse(line)
          }
        }
        const tail = buffer.trim()
        if (tail) yield JSON.parse(tail)
      } catch (error) {
        if (controller.signal.aborted) {
          yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'aborted by signal', code: 'ABORTED' } } }
          return
        }
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { message: error instanceof Error ? error.message : String(error), code: 'MODEL_BRIDGE' } },
        }
      } finally {
        if (signal) signal.removeEventListener('abort', onAbort)
      }
    },
  }
  return adapter
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  const base = process.env.OCTO_MODEL_BRIDGE_URL
  const token = process.env.OCTO_MODEL_BRIDGE_TOKEN
  if (!base || !token) {
    log('OCTO_MODEL_BRIDGE_URL / OCTO_MODEL_BRIDGE_TOKEN not set; model bridge disabled')
    return
  }

  const explicit = (process.env.OCTO_MODEL_BRIDGE_PROVIDERS ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  if (explicit.length > 0) {
    ctx.llm.registerAdapter(explicit, createAdapter(base, token, null))
    log('registered providers (explicit):', explicit.join(','))
    return
  }

  void (async () => {
    try {
      const response = await bridgeRequest(base, token, 'GET', '/runtime/model/catalog')
      const catalog = await response.json()
      const providers = (catalog.providers ?? []).map((provider) => provider.id)
      if (providers.length === 0) {
        log('catalog is empty; no adapter registered')
        return
      }
      ctx.llm.registerAdapter(providers, createAdapter(base, token, catalog))
      log('registered providers (catalog):', providers.join(','))
    } catch (error) {
      log('catalog fetch failed:', String(error?.message ?? error))
    }
  })()
}
