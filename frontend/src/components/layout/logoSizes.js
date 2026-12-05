/**
 * Display widths (3 × --logo-h, styles/layout.css and admin.css). The page loader says 200px although it
 * is 216px wide, so it picks the same file as the header and the logo isn't downloaded twice.
 */
export const LOGO_SIZES = {
  header: '(max-width: 480px) 144px, (max-width: 1080px) 168px, 186px',
  footer: '204px',
  menu: '156px',
  loader: '200px',
  admin: '150px',
  adminLogin: '216px',
}
