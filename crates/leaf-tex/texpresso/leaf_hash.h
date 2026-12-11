/* Page keys cover the actual capture dimensions (big endian) and RGB rows. */
static void leaf_page_key(fz_context *ctx, const fz_pixmap *pix, char *key, size_t size)
{
  unsigned char dimensions[8];
  for (unsigned i = 0; i < 4; i++) {
    dimensions[i] = (unsigned char)((uint32_t)pix->w >> (24 - 8 * i));
    dimensions[i + 4] = (unsigned char)((uint32_t)pix->h >> (24 - 8 * i));
  }
  XXH3_state_t *state = XXH3_createState();
  if (!state) fz_throw(ctx, FZ_ERROR_GENERIC, "allocating page hash");
  XXH3_128bits_reset(state);
  XXH3_128bits_update(state, dimensions, sizeof dimensions);
  if (pix->stride == pix->w * 3)
    XXH3_128bits_update(state, pix->samples, (size_t)pix->stride * pix->h);
  else
    for (int y = 0; y < pix->h; y++)
      XXH3_128bits_update(state, pix->samples + y * pix->stride, (size_t)pix->w * 3);
  XXH128_hash_t hash = XXH3_128bits_digest(state);
  XXH3_freeState(state);
  snprintf(key, size, "%dx%d-%016llx%016llx", pix->w, pix->h,
           (unsigned long long)hash.high64, (unsigned long long)hash.low64);
}
