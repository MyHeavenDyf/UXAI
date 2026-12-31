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

/**
 * Image request economics.
 *
 * An image reaches the provider as an inline base64 data URL
 * (`toModelMessages` in `packages/opencode/src/runtime/model-bridge.ts`). A
 * text-only route therefore pays for the *encoded characters*, not for pixels:
 * the observed Volcengine DeepSeek route billed 0.62-0.70 tokens per base64
 * character (516 KB -> ~480k tokens, 293 KB -> ~271k, 223 KB -> ~184k), while
 * DSH's token meter priced the same occurrence as the JSON attachment
 * reference (~tens of tokens). That gap is what let a session reach a
 * 1,048,568-token request while the meter still reported "below threshold".
 *
 * Three knobs keep the two sides honest:
 * - `imageRequestPricing` prices an occurrence the way the route is billed, so
 *   step-boundary pressure compaction sees the real cost;
 * - `imageRequestTarget` caps the encoded size of one occurrence;
 * - the request budget in `stream()` refuses to send a request whose retained
 *   images exceed the budget, and answers `IMAGE_OFFLOAD_REQUIRED` so DSH
 *   durably offloads the oldest occurrences and retries.
 *
 * Every limit is env-tunable; `0` disables that limit.
 */
const DATA_URL_PREFIX_CHARS = 32

/** Base64 length of raw image bytes, including padding (DSH counts the same). */
export function base64Length(bytes) {
  return Math.ceil(bytes / 3) * 4
}

function numberEnv(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

/** `0` means "no limit" for every budget knob. */
function limitEnv(name, fallback) {
  const value = numberEnv(name, fallback)
  return value <= 0 ? Number.POSITIVE_INFINITY : value
}

/** Encoded bytes one inlined image may occupy; DSH shrinks resolution to fit. */
const imageTargetBytes = () => numberEnv('OCTO_MODEL_BRIDGE_IMAGE_TARGET_BYTES', 150_000) || Number.POSITIVE_INFINITY

/** Longest edge (px) one inlined image may keep. */
const imageMaxLongEdge = () => numberEnv('OCTO_MODEL_BRIDGE_IMAGE_MAX_LONG_EDGE', 1024) || Number.POSITIVE_INFINITY

/** Tokens one base64 character of an inlined data URL costs on a text-billed route. */
const imageTokensPerBase64Char = () => numberEnv('OCTO_MODEL_BRIDGE_IMAGE_TOKENS_PER_BASE64_CHAR', 0.7)

/** Per-request budget over retained (non-offloaded) image occurrences. */
const imageBudget = () => ({
  maxImages: limitEnv('OCTO_MODEL_BRIDGE_IMAGE_BUDGET_MAX_IMAGES', 2),
  maxBytes: limitEnv('OCTO_MODEL_BRIDGE_IMAGE_BUDGET_MAX_BASE64_BYTES', 400_000),
})

/**
 * Tokens one inlined occurrence costs.
 * @param {number} bytes encoded bytes the request will carry for this occurrence.
 * @param {number} [tokensPerBase64Char]
 */
export function inlineImageTokens(bytes, tokensPerBase64Char = imageTokensPerBase64Char()) {
  return Math.ceil((base64Length(bytes) + DATA_URL_PREFIX_CHARS) * tokensPerBase64Char)
}

/**
 * Encoded bytes one occurrence is expected to occupy: the attachment's own
 * size, capped by the target this adapter asks DSH to encode to.
 */
function pricedImageBytes(attachment) {
  const declared = typeof attachment?.bytes === 'number' && attachment.bytes > 0 ? attachment.bytes : undefined
  const target = imageTargetBytes()
  if (declared === undefined) return Number.isFinite(target) ? target : 0
  return Math.min(declared, target)
}

/**
 * How many of the oldest retained occurrences a route must offload before the
 * request fits its budget. Mirrors DSH's `offloadedImagePrefixCount`
 * (`dsh-llm/src/request-images.ts`): whole occurrences, oldest first, until
 * both the count and the byte excess are covered.
 * @param {readonly number[]} lengths represented bytes of every retained occurrence, oldest first.
 * @param {{ maxImages: number; maxBytes: number }} budget
 */
export function requiredImageOffload(lengths, budget) {
  const total = lengths.reduce((sum, bytes) => sum + bytes, 0)
  const excessCount = Math.max(0, lengths.length - budget.maxImages)
  const excessBytes = Math.max(0, total - budget.maxBytes)
  if (excessCount === 0 && excessBytes === 0) return 0
  let count = 0
  let removed = 0
  for (const bytes of lengths) {
    if (count >= excessCount && removed >= excessBytes) break
    removed += bytes
    count += 1
  }
  return count
}

/**
 * Request target for one image occurrence: cap the longest edge and the encoded
 * size, so a single screenshot cannot cost hundreds of thousands of tokens.
 * DSH's attachment store shrinks resolution until the hard byte limit holds.
 * @param {{ width?: number; height?: number; bytes?: number }} image
 */
export function imageRequestTargetFor(image) {
  const target = imageTargetBytes()
  const longEdge = imageMaxLongEdge()
  const declaredBytes = typeof image?.bytes === 'number' && image.bytes > 0 ? image.bytes : undefined
  const maxImageBytes = Number.isFinite(target) ? Math.min(declaredBytes ?? target, target) : (declaredBytes ?? 5_000_000)
  const width = typeof image?.width === 'number' && image.width > 0 ? image.width : undefined
  const height = typeof image?.height === 'number' && image.height > 0 ? image.height : undefined
  const longest = Math.max(width ?? 0, height ?? 0)
  const scale = longest > longEdge ? longEdge / longest : 1
  return {
    width: width === undefined ? (Number.isFinite(longEdge) ? longEdge : 8192) : Math.max(1, Math.round(width * scale)),
    height: height === undefined ? (Number.isFinite(longEdge) ? longEdge : 8192) : Math.max(1, Math.round(height * scale)),
    // 0.2 reads `maxBytes`; 0.3 renamed it to `maxImageBytes` and added the preferred
    // encoded budget `imageTargetBytes` (M10-B-2 #4). Both shapes are emitted so one
    // adapter serves both runtimes.
    maxBytes: maxImageBytes,
    maxImageBytes,
    imageTargetBytes: Math.min(maxImageBytes, Number.isFinite(target) ? target : maxImageBytes),
  }
}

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

  /**
   * Whether the host catalog declares image input for one route. An unknown
   * route keeps the historical behavior (inline); only an explicit text-only
   * declaration stops the base64 payload from being sent at all.
   */
  const declaresImageInput = (provider, model) => {
    const entry = (modelsByProvider().get(provider) ?? []).find((candidate) => candidate.id === model)
    if (entry === undefined) return true
    const declared = Array.isArray(entry.inputModalities) && entry.inputModalities.length > 0 ? entry.inputModalities : ['text']
    return declared.includes('image')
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
   * @returns the projected messages and the represented base64 length of every
   *   occurrence that was actually inlined, in wire order.
   */
  const inlineImages = async (messages, provider, model, signal) => {
    const store = attachmentStore()
    const acceptsImages = declaresImageInput(provider, model)
    /** Represented base64 bytes per inlined occurrence, oldest first. */
    const retained = []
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
          // Already encoded by an earlier hop: it still travels in this request.
          const inline = typeof block.attachment.dataUrl === 'string' ? block.attachment.dataUrl : block.attachment.url
          retained.push(inline.length)
          blocks.push(block)
          continue
        }
        if (block.offloaded === true) {
          blocks.push(placeholder(block.attachment, 'offloaded by the harness'))
          continue
        }
        if (!acceptsImages) {
          blocks.push(placeholder(block.attachment, 'this model does not accept image input'))
          continue
        }
        if (typeof store?.readImageRequest !== 'function') {
          blocks.push(placeholder(block.attachment, 'this composition mounts no attachment store'))
          continue
        }
        try {
          const version = await store.readImageRequest(block.attachment, adapter.imageRequestTarget(provider, model, block.attachment), signal)
          const mediaType = version?.mediaType ?? block.attachment.mediaType
          retained.push(base64Length(version?.data?.byteLength ?? version?.bytes ?? block.attachment.bytes ?? 0))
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
    return { messages: out, retained }
  }

  /**
   * Price one image occurrence for DSH's token meter. An occurrence that is
   * not sent as bytes costs nothing but its placeholder text, so the meter
   * prices exactly what the request carries.
   */
  const priceImage = (image, provider, model) => {
    const attachment = image?.attachment
    if (image?.offloaded === true) return { visualTokens: 0, text: placeholder(attachment, 'offloaded by the harness').text }
    if (!declaresImageInput(provider, model)) {
      return { visualTokens: 0, text: placeholder(attachment, 'this model does not accept image input').text }
    }
    if (!canInlineImages()) return { visualTokens: 0, text: placeholder(attachment, 'this composition mounts no attachment store').text }
    if (typeof attachment?.dataUrl === 'string') {
      return { visualTokens: Math.ceil(attachment.dataUrl.length * imageTokensPerBase64Char()), text: '' }
    }
    return { visualTokens: inlineImageTokens(pricedImageBytes(attachment)), text: '' }
  }

  const adapter = {
    providerInfo(provider) {
      return { id: provider, name: providerNames().get(provider) ?? provider }
    },
    providerRetryPolicy: () => undefined,
    /**
     * Route image pricing for `ctx.tokenMeter`. Without it the meter falls back
     * to pricing the JSON attachment reference, which under-reports an inlined
     * image by three orders of magnitude and silently disables pressure
     * compaction for image-heavy sessions.
     */
    imageRequestPricing(provider, model) {
      return { priceImages: (images) => (images ?? []).map((image) => priceImage(image, provider, model)) }
    },
    imageRequestTarget: (_provider, _model, image) => ({
      ...imageRequestTargetFor(image),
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
      try {
        // The catalog decides whether this route accepts image input at all;
        // an unresolved catalog keeps the historical inline behavior.
        await ensureCatalog().catch(() => undefined)
        const prepared = await inlineImages(options.messages ?? [], options.provider, options.model, controller.signal)
        // Admission gate: an image-heavy step must not reach the provider as an
        // oversized request. DSH records the offload durably and retries.
        const offload = requiredImageOffload(prepared.retained, imageBudget())
        if (offload > 0) {
          const total = prepared.retained.reduce((sum, bytes) => sum + bytes, 0)
          yield {
            type: 'finish',
            reason: {
              kind: 'error',
              failure: {
                code: 'IMAGE_OFFLOAD_REQUIRED',
                message: `image budget exceeded: ${prepared.retained.length} retained occurrence(s), ${total} base64 bytes; ${offload} more oldest occurrence(s) must be offloaded.`,
                offloadImages: offload,
              },
            },
          }
          return
        }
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
            messages: prepared.messages,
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
