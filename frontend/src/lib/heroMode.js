/**
 * Homepage hero display mode (Admin → Content → Hero).
 *
 *   'slideshow'  the image slides, with arrows and dots (the default, and what any older or unreadable
 *                setting means)
 *   'video'      one looping film behind the first shown slide's words and buttons; no other slides,
 *                no arrows or dots. The first slide's image is the poster and the fallback.
 *
 * Switching mode never changes the slides or the saved video: each mode keeps its own content.
 * The video must be one uploaded in the Admin (the site-videos Storage bucket) — the API checks the
 * same rule, so an address typed in elsewhere is never played.
 */
export const HERO_MODES = ['slideshow', 'video']
export const DEFAULT_HERO_VIDEO = { src: '', name: '', type: '', bytes: 0, sha256: '', uploadedAt: '' }

/** Video types and size the API accepts (it re-checks the real type from the file's bytes). */
export const VIDEO_UPLOAD_TYPES = ['video/mp4', 'video/webm']
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024

const VIDEO_URL = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\/storage\/v1\/object\/public\/site-videos\/uploads\/\d{4}\/\d{2}\/[0-9a-f-]{36}\/video\.(mp4|webm)$/i

/** True for the public address of a hero video uploaded through the Admin. */
export const isHeroVideoUrl = (value) => typeof value === 'string' && VIDEO_URL.test(value)

/** The mode customers actually see: Video Hero only when it is chosen and a usable video is saved. */
export function heroDisplayMode(hero) {
  return hero?.mode === 'video' && isHeroVideoUrl(hero?.video?.src) ? 'video' : 'slideshow'
}
