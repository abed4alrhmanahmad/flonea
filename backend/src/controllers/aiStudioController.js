/**
 * AI Studio endpoints (provider spike). Admin-only: these evaluate image providers, they are not a
 * customer-facing surface yet. The generated preview is returned inline (base64) to the caller and
 * is never written to Storage, so it cannot be reached publicly or replace a product photo.
 */
export function createAiStudioController({ aiStudio }) {
  return {
    status: (_req, res) => {
      res.set('Cache-Control', 'no-store').json(aiStudio.status())
    },

    customize: async (req, res) => {
      const result = await aiStudio.customize(req.body)
      res.set('Cache-Control', 'no-store').json({
        provider: result.provider,
        model: result.model,
        ms: result.ms,
        usage: result.usage,
        instruction: result.instruction,
        product: result.product,
        generations: result.generations,
        ...(result.reference ? { reference: result.reference } : {}),
        text: result.text || undefined,
        preview: {
          mimeType: result.image.mimeType,
          dataBase64: result.image.dataBase64,
          bytes: Math.floor((result.image.dataBase64.length * 3) / 4),
        },
      })
    },
  }
}
