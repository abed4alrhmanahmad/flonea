/**
 * One-time setup for the homepage hero video (Admin → Content → Hero → Video Hero): creates the public
 * Supabase Storage bucket `site-videos` (50 MB per file, MP4 and WebM only). Safe to run again — an
 * existing bucket is left exactly as it is. The existing buckets (site-images, customization-previews)
 * are never touched.
 *
 *   npm run storage:setup-videos -- --project <project-ref>
 *
 * `--project` must name the Supabase project that backend/.env points at; if it doesn't, nothing is done.
 * This keeps the bucket from ever being created in a project you didn't mean.
 *
 * Access: public = anyone can view a file by its URL (the homepage plays it). No Storage policies are
 * added, so nobody can list or write files with the public key; only this API writes, with the
 * server-side secret key, and only for a signed-in Admin (POST /api/admin/uploads/video).
 */
import { createClient } from '@supabase/supabase-js'
import { loadConfig } from '../src/config.js'
import { MAX_VIDEO_BYTES, VIDEO_BUCKET, VIDEO_TYPES } from '../src/services/uploadService.js'

const { supabase } = loadConfig()
const configuredRef = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/.exec(supabase.url ?? '')?.[1] ?? ''
const at = process.argv.indexOf('--project')
const requestedRef = at > 0 ? process.argv[at + 1] ?? '' : ''
const dryRun = process.argv.includes('--dry-run')

const plan = { project: configuredRef || '(not a supabase.co URL)', bucket: VIDEO_BUCKET, public: true, fileSizeLimit: `${MAX_VIDEO_BYTES} bytes (50 MB)`, allowedMimeTypes: VIDEO_TYPES, policies: 'none added (writes only via the API secret key)' }
console.log('Target and configuration:')
console.log(JSON.stringify(plan, null, 2))

if (!configuredRef) {
  console.error('SUPABASE_URL in backend/.env is not a https://<ref>.supabase.co address. Nothing changed.')
  process.exit(1)
}
if (requestedRef !== configuredRef) {
  console.error(`Refusing: pass --project ${configuredRef} to confirm this is the intended project (got "${requestedRef}"). Nothing changed.`)
  process.exit(1)
}
if (!supabase.secretKey) {
  console.error('SUPABASE_SECRET_KEY is not set in backend/.env. Nothing changed.')
  process.exit(1)
}
// Ends by returning (not process.exit) so pending network handles close cleanly on Windows.
async function main() {
  const db = createClient(supabase.url, supabase.secretKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const existing = await db.storage.getBucket(VIDEO_BUCKET)
  if (existing.data) {
    const b = existing.data
    console.log(`Bucket "${VIDEO_BUCKET}" already exists (public: ${b.public}, limit: ${b.file_size_limit}, types: ${JSON.stringify(b.allowed_mime_types)}). Nothing changed.`)
    return
  }
  if (dryRun) {
    console.log('Dry run: the bucket does not exist yet and would be created as above. Nothing changed.')
    return
  }
  const { error } = await db.storage.createBucket(VIDEO_BUCKET, { public: true, fileSizeLimit: MAX_VIDEO_BYTES, allowedMimeTypes: VIDEO_TYPES })
  if (error) {
    console.error(`Could not create the bucket: ${error.message}`)
    return void (process.exitCode = 1)
  }
  const check = await db.storage.getBucket(VIDEO_BUCKET)
  console.log(`Created public bucket "${VIDEO_BUCKET}" in project ${configuredRef}: public ${check.data?.public}, limit ${check.data?.file_size_limit}, types ${JSON.stringify(check.data?.allowed_mime_types)}.`)
}
await main()
