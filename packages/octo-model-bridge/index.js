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

/**
 * @param {string} base
 * @param {string} token
 * @param {any} catalog resolved catalog, or null when it still has to be fetched
 * @param {import('@deepseek-ai/cordis').Context} [ctx] plugin context (attachment service)
 */
function createAdapter(base, token, catalog, ctx) {
  const attachmentStore = () => ctx?.get?.('attachments')
  /** The catalog is fetched once and cached; a failure is retried on the next call. */
  let resolved = catalog ?? null
  let inflight = null
  const ensureCatalog = () => {
    if (resolved) return Promise.resolve(resolved)
    inflight ??= bridgeRequest(base, token, 'GET', '/runtime/model/catalog')
      .then((response) => response.json())
      .then((value) => {
        resolved = value
        return value
      })
      .finally(() => {
        inflight = null
      })
    return inflight
  }
  const providerNames = () => new Map((resolved?.providers ?? []).map((provider) => [provider.id, provider.name]))
  const modelsByProvider = () => new Map((resolved?.providers ?? []).map((provider) => [provider.id, provider.models ?? []]))

  /**
   * M9-12: images are attachment references on the DSH side. Unless this
   * composition can resolve them into bytes, the adapter must not advertise
   * image input — DSH then refuses the prompt explicitly instead of handing the
   * bridge a reference that would be dropped in silence.
   */
  const canInlineImages = () => typeof attachmentStore()?.readImageRequest === 'function'
  const modalities = (list) => {
    const declared = Array.isArray(list) && list.length > 0 ? list : ['text']
    return canInlineImages() ? declared : declared.filter((modality) => modality !== 'image')
  }

  /** Explicit text standing in for an image the model will not receive. */
  const placeholder = (attachment, reason) => {
    const name = attachment?.name ?? attachment?.attachmentId ?? 'image'
    const mediaType = attachment?.mediaType ? `, ${attachment.mediaType}` : ''
    const bytes = typeof attachment?.bytes === 'number' ? `, ${attachment.bytes} bytes` : ''
    return { type: 'text', text: `[image not sent to the model: ${name}${mediaType}${bytes} — ${reason}]` }
  }

  /**
   * Replace every durable image reference with inline bytes (M9-12). A
   * reference that cannot be resolved becomes explicit text: an image is never
   * dropped without a trace.
   */
  const inlineImages = async (messages, provider, model, signal) => {
    const store = attachmentStore()
    const out = []
    for (const message of messages ?? []) {
      const content = Array.isArray(message?.content) ? message.content : undefined
      if (!content) {
        out.push(message)
        continue
      }
      const blocks = []
      for (const block of content) {
        if (block?.type !== 'image' || !block.attachment) {
          blocks.push(block)
          continue
        }
        if (typeof block.attachment.dataUrl === 'string' || typeof block.attachment.url === 'string') {
          blocks.push(block)
          continue
        }
        if (block.offloaded === true) {
          blocks.push(placeholder(block.attachment, 'offloaded by the harness'))
          continue
        }
        if (typeof store?.readImageRequest !== 'function') {
          blocks.push(placeholder(block.attachment, 'this composition mounts no attachment store'))
          continue
        }
        try {
          const version = await store.readImageRequest(block.attachment, adapter.imageRequestTarget(provider, model, block.attachment), signal)
          const mediaType = version?.mediaType ?? block.attachment.mediaType
          blocks.push({
            type: 'image',
            attachment: { ...block.attachment, dataUrl: `data:${mediaType};base64,${Buffer.from(version.data).toString('base64')}` },
          })
        } catch (error) {
          log('image inlining failed:', String(error?.message ?? error))
          blocks.push(placeholder(block.attachment, String(error?.message ?? error)))
        }
      }
      out.push({ ...message, content: blocks })
    }
    return out
  }

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: providerNames().get(provider) ?? provider }
    },
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_provider, _model, image) => ({
      width: image.width,
      height: image.height,
      // 0.2 reads `maxBytes`; 0.3 renamed it to `maxImageBytes` and added the preferred
      // encoded budget `imageTargetBytes` (M10-B-2 #4). Both shapes are emitted so one
      // adapter serves both runtimes.
      maxBytes: image.bytes,
      maxImageBytes: image.bytes,
      imageTargetBytes: image.bytes,
    }),
    /** Warm the catalog so DSH's model directory is not empty right after registration. */
    prefetchCatalog() {
      return ensureCatalog().catch((error) => log('catalog fetch failed:', String(error?.message ?? error)))
    },
    async listModels(provider) {
      // M9-11: production always sets OCTO_MODEL_BRIDGE_PROVIDERS, so this is
      // the branch that runs; an empty list makes DSH answer `model-unavailable`
      // for every `session/select-model`.
      await ensureCatalog()
      const models = modelsByProvider().get(provider) ?? []
      return models.map((model) => ({
        provider,
        id: model.id,
        name: model.name ?? model.id,
        inputModalities: modalities(model.inputModalities),
        context: model.contextWindow ? { contextWindow: model.contextWindow } : undefined,
      }))
    },
    async resolveModel(provider, model) {
      const response = await bridgeRequest(base, token, 'GET', `/runtime/model/resolve?provider=${encodeURIComponent(provider)}&model=${encodeURIComponent(model)}`)
      const info = await response.json()
      // M10-0-3: the efforts DSH may select are the host's own variant ids, so
      // a selection maps onto real provider options instead of being dropped.
      // The legacy `default` effort is kept for a reasoning model whose host
      // advertises no variants: it means "the provider's own default".
      const efforts = Array.isArray(info.reasoningEfforts) && info.reasoningEfforts.length > 0
        ? info.reasoningEfforts
        : info.reasoning ? [{ id: 'default', name: 'Default' }] : undefined
      return {
        provider,
        id: info.id ?? model,
        name: info.name ?? model,
        inputModalities: modalities(info.inputModalities),
        ...(info.contextWindow ? { context: { contextWindow: info.contextWindow } } : {}),
        // DSH validates every adapter effort: a non-empty `id` AND `name`, no
        // duplicates. An effort carrying only `id` makes `resolveModel` throw
        // `INVALID_MODEL_REASONING`, which surfaces as HTTP 500 on
        // `POST /session/:id/message` for every reasoning-capable model.
        ...(efforts ? { reasoning: { efforts } } : {}),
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
      // DSH's summarization request (`purpose: 'compaction'`) is one auxiliary
      // call: no tools and no system prompt of its own. The host bridge answers
      // it with the in-tree compaction prompt, model and summary validation, so
      // the adapter only marks the request and drops what the in-tree engine
      // never sent.
      const compaction = options.purpose === 'compaction'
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
            messages: await inlineImages(options.messages ?? [], options.provider, options.model, controller.signal),
            tools: compaction
              ? []
              : (options.tools ?? []).map((definition) => ({
                  name: definition.name,
                  description: definition.description,
                  parameters: definition.parameters,
                })),
            ...(compaction || options.system === undefined ? {} : { system: options.system }),
            ...(compaction ? { purpose: 'compaction' } : {}),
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
  log('attachment store:', typeof ctx.get?.('attachments')?.readImageRequest === 'function' ? 'available' : 'missing')

  const explicit = (process.env.OCTO_MODEL_BRIDGE_PROVIDERS ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  if (explicit.length > 0) {
    // The providers are registered synchronously so DSH has an adapter at once,
    // but the catalog is still fetched from the host bridge: with `null` every
    // `listModels()` returned [] and DSH answered `model-unavailable` for every
    // `session/select-model` (M9-11).
    const adapter = createAdapter(base, token, null, ctx)
    ctx.llm.registerAdapter(explicit, adapter)
    log('registered providers (explicit):', explicit.join(','))
    void adapter.prefetchCatalog()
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
      ctx.llm.registerAdapter(providers, createAdapter(base, token, catalog, ctx))
      log('registered providers (catalog):', providers.join(','))
    } catch (error) {
      log('catalog fetch failed:', String(error?.message ?? error))
    }
  })()
}
