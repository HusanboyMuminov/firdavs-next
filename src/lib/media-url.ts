import type { ImageLoader } from "next/image";

/**
 * Where an uploaded file is shown. The database holds either a Cloudinary https URL
 * (permanent storage) or the name of a file on this server (older uploads, development).
 */
export const isCloudUrl = (ref: string) => ref.startsWith("https://");

export const mediaUrl = (ref: string) => (isCloudUrl(ref) ? ref : `/api/gallery/file/${ref}`);

/** A photo an admin uploaded (not one built into the site). */
export const isUploadedMedia = (src?: string | null) =>
  Boolean(src && (src.startsWith("/api/gallery/file/") || src.startsWith("https://res.cloudinary.com/")));

const CLOUD_IMAGE = /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//;

/** A smaller copy of a Cloudinary photo, made and cached by Cloudinary's CDN (never larger than the original). */
export const cloudResized = (url: string, width: number, quality?: number) =>
  url.replace("/image/upload/", `/image/upload/c_limit,w_${width},q_${quality ?? "auto"},f_auto/`);

const cloudLoader: ImageLoader = ({ src, width, quality }) => cloudResized(src, width, quality);

/** next/image loader for a Cloudinary photo (resized by the CDN, not by this server); undefined for any other image. */
export const imageLoader = (src: string) => (CLOUD_IMAGE.test(src) ? cloudLoader : undefined);
