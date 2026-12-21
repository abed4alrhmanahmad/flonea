import { badRequest } from '../lib/errors.js'

/** Admin endpoints. `req.admin` is set by requireAdmin; every service call acts as that admin. */
export function createAdminController({ admin, uploads }) {
  return {
    uploadImage: async (req, res) => res.status(201).json({ image: await uploads.uploadFromRequest(req.admin, req) }),
    uploadVideo: async (req, res) => res.status(201).json({ video: await uploads.uploadVideoFromRequest(req.admin, req) }),
    deleteUpload: async (req, res) => res.json(await uploads.removeImage(req.admin, req.body.url)),
    store: async (req, res) => res.json(await admin.loadStore(req.admin)),
    orders: async (req, res) => res.json({ orders: await admin.listOrders(req.admin) }),
    activity: async (req, res) => res.json({ activity: await admin.listActivity(req.admin) }),

    createProduct: async (req, res) => res.status(201).json(await admin.createProduct(req.admin, req.body)),
    updateProduct: async (req, res) => res.json(await admin.updateProduct(req.admin, req.params.id, req.body)),
    patchProduct: async (req, res) => res.json(await admin.patchProduct(req.admin, req.params.id, req.body)),
    deleteProduct: async (req, res) => res.json(await admin.deleteProduct(req.admin, req.params.id, req.body ?? {})),
    setVariant: async (req, res) => res.json(await admin.setVariant(req.admin, req.params.id, req.body)),

    createAttribute: async (req, res) => res.status(201).json(await admin.createAttribute(req.admin, req.params.kind, req.body)),
    updateAttribute: async (req, res) => res.json(await admin.updateAttribute(req.admin, req.params.kind, req.params.id, req.body)),
    deleteAttribute: async (req, res) => res.json(await admin.deleteAttribute(req.admin, req.params.kind, req.params.id, req.body ?? {})),
    reorderAttributes: async (req, res) => res.json(await admin.reorderAttributes(req.admin, req.params.kind, req.body)),

    createCollection: async (req, res) => res.status(201).json(await admin.createCollection(req.admin, req.body)),
    updateCollection: async (req, res) => res.json(await admin.updateCollection(req.admin, req.params.id, req.body)),
    deleteCollection: async (req, res) => res.json(await admin.deleteCollection(req.admin, req.params.id, req.body ?? {})),

    updateContent: async (req, res) => {
      // The hero may only play a video uploaded through the Admin (our own site-videos bucket).
      const src = req.params.section === 'home' ? req.body.value?.hero?.video?.src : ''
      if (src && !uploads.isVideoUrl(src)) throw badRequest('invalid_hero_video', 'The hero video must be one uploaded here in the Admin. Please upload it again.')
      res.json(await admin.updateContent(req.admin, req.params.section, req.body))
    },
    updateAiStudioProduct: async (req, res) => res.json(await admin.updateAiStudioProduct(req.admin, req.params.id, req.body)),
    updateSettings: async (req, res) => res.json(await admin.updateSettings(req.admin, req.body)),
    updateSetBuilder: async (req, res) => res.json(await admin.updateSetBuilder(req.admin, req.body)),

    setOrderStatus: async (req, res) => res.json(await admin.setOrderStatus(req.admin, req.params.id, req.body)),
    deleteOrder: async (req, res) => res.json(await admin.deleteOrder(req.admin, req.params.id)),
    clearActivity: async (req, res) => res.json(await admin.clearActivity(req.admin)),
  }
}
