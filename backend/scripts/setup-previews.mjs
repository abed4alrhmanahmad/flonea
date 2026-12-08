/**
 * One-time setup for AI customization previews: creates the PRIVATE Supabase
 * Storage bucket `customization-previews`. Safe to run again - an existing
 * bucket is left exactly as it is.
 *   npm run previews:setup        (needs SUPABASE_SECRET_KEY in backend/.env)
 *
 * Private = there is no public URL for any object in it. Approved previews are
 * shown only through short-lived signed URLs minted by the API after it has
 * checked that the caller owns the design (or is an admin). The original
 * product images live in the separate public `site-images` bucket and are never
 * written here.
 */
import { createClient } from '@supabase/supabase-js'
import { loadConfig } from '../src/config.js'
import { PREVIEW_BUCKET, PREVIEW_MIME_TYPES, MAX_PREVIEW_BYTES } from '../src/lib/previewStorage.js'

const { supabase } = loadConfig()
if (!supabase.secretKey) {
  console.error('SUPABASE_SECRET_KEY is not set in backend/.env.')
  process.exit(1)
}
const db = createClient(supabase.url, supabase.secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const existing = await db.storage.getBucket(PREVIEW_BUCKET)
if (existing.data) {
  if (existing.data.public) {
    console.error(
      `Bucket "${PREVIEW_BUCKET}" exists but is PUBLIC. Previews must not be publicly readable.\n` +
      'Set it to private in the Supabase dashboard (Storage -> bucket -> Settings) before using it.',
    )
    process.exit(1)
  }
  console.log(`Bucket "${PREVIEW_BUCKET}" already exists and is private. Nothing changed.`)
  process.exit(0)
}

const { error } = await db.storage.createBucket(PREVIEW_BUCKET, {
  public: false,
  fileSizeLimit: MAX_PREVIEW_BYTES,
  allowedMimeTypes: [...PREVIEW_MIME_TYPES],
})
if (error) {
  console.error(`Could not create the bucket: ${error.message}`)
  process.exit(1)
}
console.log(
  `Created PRIVATE bucket "${PREVIEW_BUCKET}" ` +
  `(${Math.round(MAX_PREVIEW_BYTES / 1024 / 1024)} MB per file, ${PREVIEW_MIME_TYPES.join('/')}).`,
)
