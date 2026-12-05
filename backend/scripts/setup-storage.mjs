/**
 * One-time setup for Admin image uploads: creates the public Supabase Storage bucket `site-images`
 * (50 MB per file, image types only). Safe to run again — an existing bucket is left as it is.
 *   npm run storage:setup        (needs SUPABASE_SECRET_KEY in backend/.env)
 * Public = anyone can view a file by its URL (the storefront shows them). Only the API writes to it,
 * with the secret key; no Storage policies are added.
 */
import { createClient } from '@supabase/supabase-js'
import { loadConfig } from '../src/config.js'
import { MAX_UPLOAD_BYTES, UPLOAD_BUCKET } from '../src/services/uploadService.js'

const { supabase } = loadConfig()
if (!supabase.secretKey) {
  console.error('SUPABASE_SECRET_KEY is not set in backend/.env.')
  process.exit(1)
}
const db = createClient(supabase.url, supabase.secretKey, { auth: { persistSession: false, autoRefreshToken: false } })
const existing = await db.storage.getBucket(UPLOAD_BUCKET)
if (existing.data) {
  console.log(`Bucket "${UPLOAD_BUCKET}" already exists (public: ${existing.data.public}). Nothing changed.`)
  process.exit(0)
}
const { error } = await db.storage.createBucket(UPLOAD_BUCKET, {
  public: true,
  fileSizeLimit: MAX_UPLOAD_BYTES,
  allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'],
})
if (error) {
  console.error(`Could not create the bucket: ${error.message}`)
  process.exit(1)
}
console.log(`Created public bucket "${UPLOAD_BUCKET}" (50 MB per file, JPG/PNG/WebP/GIF/AVIF).`)
