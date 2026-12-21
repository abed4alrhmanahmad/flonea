/**
 * Admin image uploads to Supabase Storage (bucket `site-images`, public read; written only here, with the
 * server-side secret key — no Storage policies, nothing is written from the browser).
 *
 * The request body (the raw image, up to 50 MB) is streamed to a temporary file — never held in memory —
 * while its size is counted. The real type is read from the file's first bytes (never from its name or
 * Content-Type). Then, under a new unique folder:
 *   original.<ext>    the file exactly as uploaded (kept for later reprocessing)
 *   <width>w.webp     optimized copies at the site's image widths (360, 540, 700, 1100, 1600 px), never
 *                     wider than the original; orientation applied, camera metadata (e.g. GPS) removed
 * The saved reference is the public URL of the largest copy; the storefront derives the smaller ones from
 * it for `srcset` (frontend/src/data/images.js). Animated GIFs are kept as uploaded. Files are never
 * overwritten: replacing an image saves a new URL, so a failed upload can't affect the image in use.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import sharp from 'sharp'
import { HttpError, badRequest, unavailable } from '../lib/errors.js'

export const UPLOAD_BUCKET = 'site-images'
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024
/** Same widths as the site's own photos (frontend/src/data/images.js). */
export const VARIANT_WIDTHS = [360, 540, 700, 1100, 1600]
const WEBP = { quality: 82, effort: 4, smartSubsample: true, alphaQuality: 100 }

sharp.cache(false) // large one-off images: don't keep decoded pixels around

const TOO_LARGE = () => new HttpError(413, 'upload_too_large', 'This image is larger than 50 MB. Please choose a smaller image.')

/** Image types browsers can show, recognised by their signature bytes. */
const SIGNATURES = [
  { type: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { type: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { type: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { type: 'image/gif', ext: 'gif', test: (b) => ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1')) },
  { type: 'image/avif', ext: 'avif', test: (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' && ['avif', 'avis'].includes(b.subarray(8, 12).toString('latin1')) },
]
const HEIC = (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(b.subarray(8, 12).toString('latin1'))

/** { type, ext } for a supported image (from its first bytes), otherwise throws with a message for the Admin. */
export function detectImage(head, size = head?.length ?? 0) {
  if (!Buffer.isBuffer(head) || head.length === 0 || size === 0) throw new HttpError(400, 'empty_upload', 'No image was received. Please choose the file again.')
  if (size > MAX_UPLOAD_BYTES) throw TOO_LARGE()
  const found = SIGNATURES.find((s) => s.test(head))
  if (found) return found
  if (HEIC(head)) throw new HttpError(415, 'unsupported_image', 'HEIC photos can’t be shown by all browsers. Please choose a JPG, PNG or WebP image (on iPhone: Settings → Camera → Formats → Most Compatible).')
  throw new HttpError(415, 'unsupported_image', 'This file isn’t a supported image. Please choose a JPG, PNG, WebP, GIF or AVIF image.')
}

/** Widths to generate for an image `width` px wide: the standard ones below it, plus the image's own (≤ 1600). */
export function variantWidths(width) {
  const top = Math.min(width, VARIANT_WIDTHS.at(-1))
  return [...new Set([...VARIANT_WIDTHS.filter((w) => w < top), top])]
}

/** Streams a request body to a temp file, stopping as soon as it exceeds the limit. */
export async function receiveToFile(req, limit = MAX_UPLOAD_BYTES, tooLarge = TOO_LARGE) {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) {
    req.resume() // drain; the connection is answered below
    throw tooLarge()
  }
  const dir = await mkdtemp(path.join(tmpdir(), 'flonea-upload-'))
  const file = path.join(dir, 'upload')
  let size = 0
  const counter = new Transform({
    transform(chunk, _enc, done) {
      size += chunk.length
      done(size > limit ? tooLarge() : null, chunk)
    },
  })
  try {
    await pipeline(req, counter, createWriteStream(file))
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'upload_interrupted', 'The upload was interrupted. Please try again.')
  }
  const handle = await open(file, 'r')
  const head = Buffer.alloc(16)
  try {
    await handle.read(head, 0, 16, 0)
  } finally {
    await handle.close()
  }
  return { dir, file, size, head }
}

const UPLOAD_PATH = /^uploads\/\d{4}\/\d{2}\/[0-9a-f-]{36}$/

// ─── Hero video (Admin → Content → Hero → Video Hero) ───────────────────────────────────────────────
/**
 * Videos go to their own public bucket, `site-videos` (created by `npm run storage:setup-videos`), so the
 * image bucket keeps accepting images only. Same rules as images: the body is streamed to a temp file
 * with a size cap, the real type comes from the file's first bytes, files are never overwritten (each
 * upload gets a new folder) and a failed upload leaves nothing behind. Videos are stored as uploaded —
 * no transcoding. The SHA-256 of the file is returned so the Admin can recognise the same file again.
 */
export const VIDEO_BUCKET = 'site-videos'
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
export const VIDEO_TYPES = ['video/mp4', 'video/webm']
const VIDEO_TOO_LARGE = () => new HttpError(413, 'upload_too_large', 'This video is larger than 50 MB. Please export a shorter or smaller version (a few MB is ideal for a homepage).')
/** ISO base-media brands browsers play as MP4 (H.264/AVC, H.265, AV1 in MP4). QuickTime (.mov) and image brands are not videos for the web. */
const MP4_BRANDS = /^(isom|iso2|iso3|iso4|iso5|iso6|iso8|iso9|mp41|mp42|mp71|avc1|av01|M4V |M4VH|M4VP|dash|MSNV|f4v |hvc1|hev1|cmfc|cmf2|mmp4)$/
const VIDEO_PATH = /^uploads\/\d{4}\/\d{2}\/[0-9a-f-]{36}\/video\.(mp4|webm)$/

/** { type, ext } for a supported video (from its first bytes), otherwise throws with a message for the Admin. */
export function detectVideo(head, size = head?.length ?? 0) {
  if (!Buffer.isBuffer(head) || head.length === 0 || size === 0) throw new HttpError(400, 'empty_upload', 'No video was received. Please choose the file again.')
  if (size > MAX_VIDEO_BYTES) throw VIDEO_TOO_LARGE()
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return { type: 'video/webm', ext: 'webm' }
  if (head.length >= 12 && head.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = head.subarray(8, 12).toString('latin1')
    if (MP4_BRANDS.test(brand)) return { type: 'video/mp4', ext: 'mp4' }
    if (brand === 'qt  ') throw new HttpError(415, 'unsupported_video', 'QuickTime (.mov) videos don’t play in every browser. Please export the video as MP4 (H.264) and try again.')
  }
  throw new HttpError(415, 'unsupported_video', 'This file isn’t a supported video. Please choose an MP4 (or WebM) video.')
}

async function sha256Of(file) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

export function createUploadService({ gateway, logger, now = () => new Date() }) {
  const bucket = () => gateway.service.storage.from(UPLOAD_BUCKET)
  const publicUrl = (p) => bucket().getPublicUrl(p).data.publicUrl

  async function put(p, body, contentType) {
    const { error } = await bucket().upload(p, body, { contentType, cacheControl: '31536000', upsert: false, ...(typeof body?.pipe === 'function' ? { duplex: 'half' } : {}) })
    if (!error) return
    logger?.warn?.('image upload failed', { path: p, status: error.statusCode ?? error.status, message: String(error.message).slice(0, 200) })
    if (/bucket not found/i.test(error.message ?? '')) throw unavailable('uploads_not_configured', 'Image uploads are not set up yet. You can still use an image URL.')
    if (/maximum allowed size|exceeded|too large/i.test(error.message ?? '')) throw TOO_LARGE()
    throw new HttpError(502, 'upload_failed', 'The image could not be saved. Please try again — the current image has not been changed.')
  }

  async function removeFolder(folder) {
    const { data } = await bucket().list(folder, { limit: 100 })
    const files = (data ?? []).map((f) => `${folder}/${f.name}`)
    if (files.length) await bucket().remove(files)
    return files.length
  }

  return {
    /** Stores the image in `received` ({ file, size, head } from receiveToFile) and its optimized copies. */
    async storeImage(admin, received) {
      const { type, ext } = detectImage(received.head, received.size)
      if (!gateway.service) throw unavailable('uploads_unavailable', 'Image uploads are not available right now. You can still use an image URL.')
      const d = now()
      const folder = `uploads/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}`
      const started = Date.now()
      try {
        await put(`${folder}/original.${ext}`, createReadStream(received.file), type)
        // Animated GIFs (and anything that can't be decoded as a still image) stay as uploaded.
        if (type === 'image/gif') return { url: publicUrl(`${folder}/original.${ext}`), path: folder, type, bytes: received.size, variants: [] }
        let meta
        try {
          meta = await sharp(received.file, { limitInputPixels: 268402689 }).metadata()
        } catch {
          throw new HttpError(415, 'unreadable_image', 'This image file is damaged or can’t be read. Please export it again and retry.')
        }
        const width = (meta.orientation ?? 1) >= 5 ? meta.height : meta.width
        const widths = variantWidths(width)
        let bytesOut = 0
        for (const w of [...widths].reverse()) {
          const out = await sharp(received.file, { limitInputPixels: 268402689 }).rotate().resize({ width: w, withoutEnlargement: true }).webp(WEBP).toBuffer()
          bytesOut += out.length
          await put(`${folder}/${w}w.webp`, out, 'image/webp')
        }
        const top = widths.at(-1)
        logger?.info?.('image uploaded', { admin: admin.id, path: folder, type, bytes: received.size, variants: widths.join(','), webpBytes: bytesOut, ms: Date.now() - started })
        return { url: publicUrl(`${folder}/${top}w.webp`), path: folder, type, bytes: received.size, width, height: (meta.orientation ?? 1) >= 5 ? meta.width : meta.height, variants: widths }
      } catch (error) {
        // Nothing half-finished is left behind.
        await removeFolder(folder).catch(() => {})
        throw error
      }
    },

    /** Upload straight from the HTTP request (streamed to a temp file first). */
    async uploadFromRequest(admin, req) {
      const received = await receiveToFile(req)
      try {
        return await this.storeImage(admin, received)
      } finally {
        await rm(received.dir, { recursive: true, force: true })
      }
    },

    /** Deletes an uploaded image (original + copies) by its saved URL. Only files under uploads/ can be removed. */
    async removeImage(admin, url) {
      if (!gateway.service) throw unavailable('uploads_unavailable', 'Image uploads are not available right now.')
      const marker = `/storage/v1/object/public/${UPLOAD_BUCKET}/`
      const at = typeof url === 'string' ? url.indexOf(marker) : -1
      const folder = at >= 0 ? path.posix.dirname(url.slice(at + marker.length).split('?')[0]) : ''
      if (!UPLOAD_PATH.test(folder)) throw badRequest('not_an_upload', 'Only images uploaded through the Admin can be deleted here.')
      const removed = await removeFolder(folder)
      logger?.info?.('uploaded image deleted', { admin: admin.id, path: folder, files: removed })
      return { removed }
    },

    /** True for the public address of a video uploaded here (the only video the homepage may play). */
    isVideoUrl(url) {
      if (typeof url !== 'string' || !gateway.service) return false
      const base = gateway.service.storage.from(VIDEO_BUCKET).getPublicUrl('').data.publicUrl.replace(/\/+$/, '')
      return url.startsWith(`${base}/`) && VIDEO_PATH.test(url.slice(base.length + 1))
    },

    /** Stores a hero video straight from the HTTP request (streamed to a temp file first). */
    async uploadVideoFromRequest(admin, req) {
      const received = await receiveToFile(req, MAX_VIDEO_BYTES, VIDEO_TOO_LARGE)
      try {
        const { type, ext } = detectVideo(received.head, received.size)
        if (!gateway.service) throw unavailable('uploads_unavailable', 'Video uploads are not available right now.')
        const videos = gateway.service.storage.from(VIDEO_BUCKET)
        const d = now()
        const filePath = `uploads/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}/video.${ext}`
        const started = Date.now()
        const sha256 = await sha256Of(received.file)
        const { error } = await videos.upload(filePath, createReadStream(received.file), { contentType: type, cacheControl: '31536000', upsert: false, duplex: 'half' })
        if (error) {
          logger?.warn?.('video upload failed', { path: filePath, status: error.statusCode ?? error.status, message: String(error.message).slice(0, 200) })
          await videos.remove([filePath]).catch(() => {})
          if (/bucket not found/i.test(error.message ?? '')) throw unavailable('video_uploads_not_configured', 'Video uploads are not set up yet (the site-videos storage bucket is missing).')
          if (/maximum allowed size|exceeded|too large/i.test(error.message ?? '')) throw VIDEO_TOO_LARGE()
          if (/mime|type/i.test(error.message ?? '')) throw new HttpError(415, 'unsupported_video', 'This video type isn’t accepted. Please choose an MP4 (or WebM) video.')
          throw new HttpError(502, 'upload_failed', 'The video could not be saved. Please try again — the current video has not been changed.')
        }
        logger?.info?.('video uploaded', { admin: admin.id, path: filePath, type, bytes: received.size, ms: Date.now() - started })
        return { url: videos.getPublicUrl(filePath).data.publicUrl, path: filePath, type, bytes: received.size, sha256 }
      } finally {
        await rm(received.dir, { recursive: true, force: true })
      }
    },
  }
}

